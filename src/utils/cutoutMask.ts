export const TRANSFORMERS_CDN_URL =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.3.3';
export const TRANSFORMERS_WASM_PATHS =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.3.3/dist/';
export const TRANSFORMERS_MODEL_ID = 'briaai/RMBG-1.4';

export const IMGLY_CDN_URL = 'https://esm.sh/@imgly/background-removal@1.5.5';
export const IMGLY_PUBLIC_PATH =
  'https://staticimgly.com/@imgly/background-removal-data/1.5.5/dist/';
export const IMGLY_MODEL_ID = 'isnet_fp16' as const;
export const IMGLY_DEVICE = 'cpu' as const;

export interface CutoutWorkerConfig {
  readonly allowLocalModels: false;
  readonly useBrowserCache: true;
  readonly wasmPaths: string;
  readonly numThreads: number;
  readonly device: 'webgpu' | 'wasm';
  readonly dtype?: 'q8';
}

export function resolveCutoutWorkerConfig(opts: {
  readonly crossOriginIsolated: boolean;
  readonly hardwareConcurrency?: number;
  readonly isPhone: boolean;
  readonly webGpuVerified: boolean;
}): CutoutWorkerConfig {
  const threads = opts.crossOriginIsolated
    ? Math.max(1, Math.floor(opts.hardwareConcurrency || 4))
    : 1;

  return {
    allowLocalModels: false,
    useBrowserCache: true,
    wasmPaths: TRANSFORMERS_WASM_PATHS,
    numThreads: threads,
    device: opts.webGpuVerified ? 'webgpu' : 'wasm',
    ...(opts.isPhone ? { dtype: 'q8' as const } : {}),
  };
}

export function detectIsPhoneClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const mobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const narrowScreen =
    typeof window !== 'undefined' && typeof window.innerWidth === 'number'
      ? window.innerWidth < 768
      : false;
  return mobileUa || narrowScreen;
}

/**
 * Smoothly upscales (or resizes) a single-channel 0..255 alpha mask
 * from (srcW, srcH) to exact target resolution (dstW, dstH) via bilinear sampling.
 */
export function upscaleAlphaMaskBilinear(
  alpha: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
    throw new Error('Mask dimensions must be positive');
  }
  if (alpha.length < srcW * srcH) {
    throw new Error('Source alpha buffer is smaller than srcW * srcH');
  }

  if (srcW === dstW && srcH === dstH) {
    return new Uint8Array(alpha.subarray(0, dstW * dstH));
  }

  const out = new Uint8Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.max(0, Math.min(srcH - 1, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = y * dstW;

    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.max(0, Math.min(srcW - 1, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;

      const v00 = alpha[row0 + x0];
      const v10 = alpha[row0 + x1];
      const v01 = alpha[row1 + x0];
      const v11 = alpha[row1 + x1];

      const top = v00 + (v10 - v00) * fx;
      const bottom = v01 + (v11 - v01) * fx;
      out[dstRow + x] = Math.max(0, Math.min(255, Math.round(top + (bottom - top) * fy)));
    }
  }

  return out;
}

/**
 * Applies a full-resolution 0..255 alpha mask onto an original RGBA buffer
 * without altering RGB pixel values or mirroring coordinates.
 */
export function applyAlphaMaskToRgba(
  origRgba: Uint8ClampedArray,
  alphaMask: Uint8Array,
): Uint8ClampedArray {
  const pixelCount = alphaMask.length;
  if (origRgba.length < pixelCount * 4) {
    throw new Error('RGBA buffer length does not match alpha mask length');
  }

  const out = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    out[offset] = origRgba[offset];
    out[offset + 1] = origRgba[offset + 1];
    out[offset + 2] = origRgba[offset + 2];
    const origAlpha = origRgba[offset + 3];
    out[offset + 3] = origAlpha === 255 ? alphaMask[i] : Math.round((origAlpha * alphaMask[i]) / 255);
  }
  return out;
}

/**
 * Extracts single-channel 0..255 alpha values from a 1-, 3-, or 4-channel output buffer.
 */
export function extractAlphaFromModelData(
  data: Float32Array | Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  channels: number,
): Uint8Array {
  const totalPixels = width * height;
  if (totalPixels <= 0 || channels <= 0 || data.length < totalPixels * channels) {
    throw new Error('Invalid model output buffer shape');
  }

  const isFloat = data instanceof Float32Array;
  const out = new Uint8Array(totalPixels);

  let minVal = Infinity;
  let maxVal = -Infinity;
  const channelIndex = channels >= 4 ? 3 : 0;

  if (isFloat) {
    for (let i = 0; i < totalPixels; i += 1) {
      const v = data[i * channels + channelIndex];
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }

  const needsSigmoid = isFloat && (minVal < -0.15 || maxVal > 1.15);
  const needsMinMax = isFloat && !needsSigmoid && (minVal < -0.01 || maxVal > 1.01);
  const span = Math.max(1e-6, maxVal - minVal);

  for (let i = 0; i < totalPixels; i += 1) {
    const raw = data[i * channels + channelIndex];
    if (isFloat) {
      let norm: number;
      if (needsSigmoid) {
        norm = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, raw))));
      } else if (needsMinMax) {
        norm = (raw - minVal) / span;
      } else {
        norm = raw;
      }
      out[i] = Math.max(0, Math.min(255, Math.round(norm * 255)));
    } else {
      out[i] = Math.max(0, Math.min(255, Math.round(raw)));
    }
  }

  return out;
}

/**
 * Checks whether an RGBA image already carries meaningful transparency
 * (e.g. an already-cutout PNG sticker).
 */
export function detectHasTransparency(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  const total = width * height;
  if (total <= 0 || rgba.length < total * 4) return false;
  const step = Math.max(1, Math.floor(total / 8000));
  let sampled = 0;
  let transparent = 0;
  let edgeSampled = 0;
  let edgeTransparent = 0;

  for (let i = 0; i < total; i += step) {
    const a = rgba[i * 4 + 3];
    sampled += 1;
    if (a < 32) transparent += 1;
  }

  for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 80))) {
    edgeSampled += 2;
    if (rgba[x * 4 + 3] < 32) edgeTransparent += 1;
    if (rgba[((height - 1) * width + x) * 4 + 3] < 32) edgeTransparent += 1;
  }

  const transparentRatio = transparent / Math.max(1, sampled);
  const edgeRatio = edgeTransparent / Math.max(1, edgeSampled);
  return transparentRatio >= 0.04 && edgeRatio >= 0.25;
}

/**
 * Post-processes an AI cutout alpha mask for crisp sticker printing:
 * 1) Suppresses faint cloudy background haze (<= 18 -> 0) and solidifies interior (>= 240 -> 255)
 *    while preserving natural anti-aliasing and original RGB sharpness
 * 2) Removes disconnected dust speckles and weak border/corner artifacts down to alpha >= 20
 * 3) Gently decontaminates only the outer translucent fringe (4 < a < 180) without blurring detail
 */
export function polishStickerAlphaMask(
  alpha: Uint8Array,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: { readonly preserveCrispEdges?: boolean },
): { readonly alpha: Uint8Array; readonly rgba: Uint8ClampedArray } {
  const total = width * height;
  if (total <= 0 || alpha.length < total || rgba.length < total * 4) {
    return { alpha, rgba };
  }

  const preserveCrispEdges = Boolean(options?.preserveCrispEdges);
  const cleaned = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const a = alpha[i];
    if (a <= 18) {
      cleaned[i] = 0;
    } else if (preserveCrispEdges) {
      cleaned[i] = a;
    } else if (a >= 240) {
      cleaned[i] = 255;
    } else {
      cleaned[i] = Math.round(((a - 18) / (240 - 18)) * 255);
    }
  }

  // Connected-component despeckle down to alpha >= 20 so faint haze clouds cannot block tight cropping
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const components: Array<{
    pixels: Int32Array;
    size: number;
    maxAlpha: number;
    touchesEdge: boolean;
  }> = [];
  let maxCompSize = 0;

  for (let i = 0; i < total; i += 1) {
    if (visited[i] || cleaned[i] < 20) continue;
    let head = 0;
    let tail = 0;
    let compMaxAlpha = cleaned[i];
    let touchesEdge = false;
    queue[tail++] = i;
    visited[i] = 1;

    while (head < tail) {
      const idx = queue[head++];
      if (cleaned[idx] > compMaxAlpha) {
        compMaxAlpha = cleaned[idx];
      }
      const x = idx % width;
      const y = (idx - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        touchesEdge = true;
      }

      if (x > 0) {
        const n = idx - 1;
        if (!visited[n] && cleaned[n] >= 20) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (x + 1 < width) {
        const n = idx + 1;
        if (!visited[n] && cleaned[n] >= 20) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - width;
        if (!visited[n] && cleaned[n] >= 20) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y + 1 < height) {
        const n = idx + width;
        if (!visited[n] && cleaned[n] >= 20) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    if (tail > maxCompSize) maxCompSize = tail;
    components.push({
      pixels: queue.slice(0, tail),
      size: tail,
      maxAlpha: compMaxAlpha,
      touchesEdge,
    });
  }

  const minKeepSize = Math.max(16, Math.min(maxCompSize * 0.015, total * 0.0012));
  for (const comp of components) {
    const isGhostHaze = comp.maxAlpha < 120;
    const isTinySpeckle = comp.size < minKeepSize && comp.size < maxCompSize * 0.15;
    const isDetachedEdgeFragment =
      comp.touchesEdge &&
      maxCompSize > comp.size * 8 &&
      (comp.maxAlpha < 210 || comp.size < maxCompSize * 0.05);

    if (isGhostHaze || isTinySpeckle || isDetachedEdgeFragment) {
      for (let k = 0; k < comp.size; k += 1) {
        cleaned[comp.pixels[k]] = 0;
      }
    }
  }

  // Apply cleaned alpha; for already-crisp PNG cutouts preserve RGB 100% untouched
  const outRgba = applyAlphaMaskToRgba(rgba, cleaned);
  if (preserveCrispEdges) {
    return { alpha: cleaned, rgba: outRgba };
  }

  // Light 3x3 edge decontamination strictly on outer translucent fringe pixels (4 < a < 180)
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = rowOff + x;
      const a = outRgba[idx * 4 + 3];
      if (a <= 4 || a >= 180) continue;

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let wSum = 0;
      const y0 = Math.max(0, y - 1);
      const y1 = Math.min(height - 1, y + 1);
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);

      for (let ky = y0; ky <= y1; ky += 1) {
        const kRow = ky * width;
        for (let kx = x0; kx <= x1; kx += 1) {
          const kIdx = kRow + kx;
          if (cleaned[kIdx] < 220) continue;
          const p4 = kIdx * 4;
          const w = 1 / Math.max(1, Math.hypot(kx - x, ky - y));
          sumR += rgba[p4] * w;
          sumG += rgba[p4 + 1] * w;
          sumB += rgba[p4 + 2] * w;
          wSum += w;
        }
      }

      if (wSum > 0) {
        const p4 = idx * 4;
        const blend = 0.35;
        outRgba[p4] = Math.round(outRgba[p4] * (1 - blend) + (sumR / wSum) * blend);
        outRgba[p4 + 1] = Math.round(outRgba[p4 + 1] * (1 - blend) + (sumG / wSum) * blend);
        outRgba[p4 + 2] = Math.round(outRgba[p4 + 2] * (1 - blend) + (sumB / wSum) * blend);
      }
    }
  }

  return { alpha: cleaned, rgba: outRgba };
}

/**
 * Computes median RGB color in a rectangular pixel region (ignoring already-transparent pixels).
 */
function sampleRegionMedianRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): readonly [number, number, number] | null {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const sx0 = Math.max(0, Math.floor(x0));
  const sy0 = Math.max(0, Math.floor(y0));
  const sx1 = Math.min(width - 1, Math.floor(x1));
  const sy1 = Math.min(height - 1, Math.floor(y1));
  const stepX = Math.max(1, Math.floor((sx1 - sx0 + 1) / 10));
  const stepY = Math.max(1, Math.floor((sy1 - sy0 + 1) / 10));

  for (let y = sy0; y <= sy1; y += stepY) {
    for (let x = sx0; x <= sx1; x += stepX) {
      const p4 = (y * width + x) * 4;
      if (rgba[p4 + 3] < 200) continue;
      rs.push(rgba[p4]);
      gs.push(rgba[p4 + 1]);
      bs.push(rgba[p4 + 2]);
    }
  }
  if (rs.length === 0) return null;
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  return [rs[mid], gs[mid], bs[mid]];
}

/**
 * Shadow-tolerant chroma + luminance distance:
 * Shadows on white/neutral paper or solid desks shift RGB brightness uniformly without changing hue,
 * whereas actual foreground stickers differ in chroma (R-G, G-B, B-R).
 */
function shadowTolerantColorDist(
  r: number,
  g: number,
  b: number,
  bgR: number,
  bgG: number,
  bgB: number,
): number {
  const dr = r - bgR;
  const dg = g - bgG;
  const db = b - bgB;
  const avgDiff = (dr + dg + db) / 3;
  // Pure luminance/shadow shift has (dr - avgDiff) ≈ 0 while hue/chroma shift has high residual
  const cr = dr - avgDiff;
  const cg = dg - avgDiff;
  const cb = db - avgDiff;
  const chromaDist = Math.hypot(cr, cg, cb);
  const lumaDist = Math.abs(avgDiff);
  // Tolerate moderate shadows (~0.52 luma weight) while strictly guarding colored sticker edges (1.35 chroma weight)
  return Math.hypot(chromaDist * 1.35, lumaDist * 0.62);
}

/**
 * Fast border-connected solid & softly-lit gradient background remover (< 60ms) for drawings, logos,
 * phone photos on paper/white, and studio shots with corner shadows or lighting falloff.
 * When `requireCleanBorder` is true, returns null if the image border has busy textured scenery.
 */
export function removeUniformBackgroundFast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    readonly requireCleanBorder?: boolean;
    readonly tolerance?: number;
  },
): { readonly alpha: Uint8Array; readonly rgba: Uint8ClampedArray } | null {
  const total = width * height;
  if (total <= 4 || rgba.length < total * 4) return null;

  const cw = Math.max(2, Math.floor(width * 0.14));
  const ch = Math.max(2, Math.floor(height * 0.14));
  const tl = sampleRegionMedianRgb(rgba, width, height, 0, 0, cw - 1, ch - 1);
  const tr = sampleRegionMedianRgb(rgba, width, height, width - cw, 0, width - 1, ch - 1);
  const bl = sampleRegionMedianRgb(rgba, width, height, 0, height - ch, cw - 1, height - 1);
  const br = sampleRegionMedianRgb(rgba, width, height, width - cw, height - ch, width - 1, height - 1);

  const globalMedian = sampleRegionMedianRgb(rgba, width, height, 0, 0, width - 1, height - 1);
  const cornerValid = [tl, tr, bl, br].filter(Boolean) as Array<readonly [number, number, number]>;
  if (cornerValid.length < 2 && !globalMedian) return null;

  const fallbackColor: readonly [number, number, number] =
    cornerValid[0] ?? globalMedian ?? [255, 255, 255];
  const cTL = tl ?? fallbackColor;
  const cTR = tr ?? fallbackColor;
  const cBL = bl ?? fallbackColor;
  const cBR = br ?? fallbackColor;

  // Compute expected gradient background RGB at normalized coordinates (x, y) via corner bilinear field
  const denomX = Math.max(1, width - 1);
  const denomY = Math.max(1, height - 1);
  const expectedBgAt = (x: number, y: number): readonly [number, number, number] => {
    const u = x / denomX;
    const v = y / denomY;
    const topR = cTL[0] + (cTR[0] - cTL[0]) * u;
    const topG = cTL[1] + (cTR[1] - cTL[1]) * u;
    const topB = cTL[2] + (cTR[2] - cTL[2]) * u;
    const botR = cBL[0] + (cBR[0] - cBL[0]) * u;
    const botG = cBL[1] + (cBR[1] - cBL[1]) * u;
    const botB = cBL[2] + (cBR[2] - cBL[2]) * u;
    return [
      topR + (botR - topR) * v,
      topG + (botG - topG) * v,
      topB + (botB - topB) * v,
    ];
  };

  // Validate perimeter uniformity against the smooth gradient background field
  let borderSamples = 0;
  let matchBorder = 0;
  const stepX = Math.max(1, Math.floor(width / 48));
  const stepY = Math.max(1, Math.floor(height / 48));
  const checkBorderPx = (x: number, y: number) => {
    const p4 = (y * width + x) * 4;
    if (rgba[p4 + 3] < 200) return;
    borderSamples += 1;
    const [er, eg, eb] = expectedBgAt(x, y);
    const d = shadowTolerantColorDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2], er, eg, eb);
    if (d <= 34) matchBorder += 1;
  };
  for (let x = 0; x < width; x += stepX) {
    checkBorderPx(x, 0);
    checkBorderPx(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    checkBorderPx(0, y);
    checkBorderPx(width - 1, y);
  }

  if (borderSamples < 12) return null;
  const borderUniformity = matchBorder / borderSamples;
  if (options?.requireCleanBorder && borderUniformity < 0.86) {
    return null;
  }

  const hardTol = options?.tolerance ?? (options?.requireCleanBorder ? 34 : 48);
  const softTol = hardTol + 24;

  const alpha = new Uint8Array(total).fill(255);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx: number, x: number, y: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p4 = idx * 4;
    if (rgba[p4 + 3] < 24) {
      alpha[idx] = 0;
      queue[tail++] = idx;
      return;
    }
    const [er, eg, eb] = expectedBgAt(x, y);
    const d = shadowTolerantColorDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2], er, eg, eb);
    if (d <= hardTol) {
      alpha[idx] = 0;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x += 1) {
    trySeed(x, x, 0);
    trySeed((height - 1) * width + x, x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    trySeed(y * width, 0, y);
    trySeed(y * width + (width - 1), width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < width ? idx + 1 : -1,
      y > 0 ? idx - width : -1,
      y + 1 < height ? idx + width : -1,
    ];

    for (const n of neighbors) {
      if (n < 0 || visited[n]) continue;
      visited[n] = 1;
      const p4 = n * 4;
      if (rgba[p4 + 3] < 24) {
        alpha[n] = 0;
        queue[tail++] = n;
        continue;
      }
      const nx = n % width;
      const ny = (n - nx) / width;
      const [er, eg, eb] = expectedBgAt(nx, ny);
      const d = shadowTolerantColorDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2], er, eg, eb);
      if (d <= hardTol) {
        alpha[n] = 0;
        queue[tail++] = n;
      } else if (d < softTol) {
        const ramp = (d - hardTol) / (softTol - hardTol);
        alpha[n] = Math.max(0, Math.min(255, Math.round(ramp * ramp * 255)));
      }
    }
  }

  // Require meaningful foreground remaining (>= 0.2% and <= 99.2% opaque)
  let fgCount = 0;
  for (let i = 0; i < total; i += 1) {
    if (alpha[i] >= 128) fgCount += 1;
  }
  const fgRatio = fgCount / total;
  if (fgCount < 12 || fgRatio < 0.002 || fgRatio > 0.992) {
    return null;
  }

  return polishStickerAlphaMask(alpha, rgba, width, height);
}

/**
 * Local salient foreground extractor fallback when remote AI CDN weights cannot be fetched
 * (offline or blocked mobile networks). Uses outer-frame color clustering + center-weighted
 * foreground retention so the user still receives a clean usable cutout instead of a failure.
 */
export function extractForegroundSalientFast(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { readonly alpha: Uint8Array; readonly rgba: Uint8ClampedArray } | null {
  const total = width * height;
  if (total <= 16 || rgba.length < total * 4) return null;

  // First try relaxed gradient/solid flood
  const relaxed = removeUniformBackgroundFast(rgba, width, height, {
    requireCleanBorder: false,
    tolerance: 52,
  });
  if (relaxed) return relaxed;

  // Sample border ring swatches (8 perimeter sectors)
  const palette: Array<readonly [number, number, number]> = [];
  const rings: Array<[number, number, number, number]> = [
    [0, 0, width * 0.33, height * 0.1],
    [width * 0.33, 0, width * 0.66, height * 0.1],
    [width * 0.66, 0, width - 1, height * 0.1],
    [0, height * 0.9, width * 0.33, height - 1],
    [width * 0.33, height * 0.9, width * 0.66, height - 1],
    [width * 0.66, height * 0.9, width - 1, height - 1],
    [0, height * 0.25, width * 0.1, height * 0.75],
    [width * 0.9, height * 0.25, width - 1, height * 0.75],
  ];
  for (const [x0, y0, x1, y1] of rings) {
    const c = sampleRegionMedianRgb(rgba, width, height, x0, y0, x1, y1);
    if (c) palette.push(c);
  }
  if (palette.length === 0) return null;

  const alpha = new Uint8Array(total).fill(255);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const minPaletteDist = (r: number, g: number, b: number) => {
    let best = Infinity;
    for (let i = 0; i < palette.length; i += 1) {
      const [pr, pg, pb] = palette[i];
      const d = shadowTolerantColorDist(r, g, b, pr, pg, pb);
      if (d < best) best = d;
    }
    return best;
  };

  for (let x = 0; x < width; x += 1) {
    const topIdx = x;
    const botIdx = (height - 1) * width + x;
    for (const idx of [topIdx, botIdx]) {
      if (visited[idx]) continue;
      visited[idx] = 1;
      const p4 = idx * 4;
      if (minPaletteDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2]) <= 46) {
        alpha[idx] = 0;
        queue[tail++] = idx;
      }
    }
  }
  for (let y = 1; y < height - 1; y += 1) {
    for (const idx of [y * width, y * width + width - 1]) {
      if (visited[idx]) continue;
      visited[idx] = 1;
      const p4 = idx * 4;
      if (minPaletteDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2]) <= 46) {
        alpha[idx] = 0;
        queue[tail++] = idx;
      }
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    // Slight protection near very center (cx, cy) unless closely matching background
    const cxNorm = (x - width / 2) / Math.max(1, width * 0.5);
    const cyNorm = (y - height / 2) / Math.max(1, height * 0.5);
    const centerPenalty = Math.max(0, 1 - Math.hypot(cxNorm, cyNorm)) * 12;
    const limit = 44 - centerPenalty;

    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < width ? idx + 1 : -1,
      y > 0 ? idx - width : -1,
      y + 1 < height ? idx + width : -1,
    ];
    for (const n of neighbors) {
      if (n < 0 || visited[n]) continue;
      visited[n] = 1;
      const p4 = n * 4;
      const d = minPaletteDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2]);
      if (d <= limit) {
        alpha[n] = 0;
        queue[tail++] = n;
      }
    }
  }

  let fgCount = 0;
  for (let i = 0; i < total; i += 1) {
    if (alpha[i] >= 128) fgCount += 1;
  }
  const fgRatio = fgCount / total;
  if (fgCount < 12 || fgRatio < 0.002 || fgRatio > 0.992) {
    return null;
  }

  return polishStickerAlphaMask(alpha, rgba, width, height);
}

/**
 * Detects and strips an outer rectangular white/paper page frame left around a smaller inner
 * sticker after AI segmentation (e.g. sticker printed on a white card/sheet photographed on a desk).
 * Handles tilted pages and moderate lighting/shadow gradients across the paper surface.
 */
export function stripOuterPaperBorderFromCutout(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { readonly alpha: Uint8Array; readonly rgba: Uint8ClampedArray } | null {
  const total = width * height;
  if (total <= 64 || rgba.length < total * 4) return null;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let opaqueCount = 0;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      if (rgba[(rowOff + x) * 4 + 3] >= 28) {
        opaqueCount += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  const boxW = maxX - minX + 1;
  const boxH = maxY - minY + 1;
  const boxArea = boxW * boxH;
  if (boxW < 16 || boxH < 16) return null;

  // A surrounding rectangular card/page fills >= 83% of its opaque bounding box (circles are ~78.5%)
  const fillRatio = opaqueCount / boxArea;
  if (fillRatio < 0.83) return null;

  const qx = Math.max(2, Math.floor(boxW * 0.16));
  const qy = Math.max(2, Math.floor(boxH * 0.16));
  const cTL = sampleRegionMedianRgb(rgba, width, height, minX, minY, minX + qx - 1, minY + qy - 1);
  const cTR = sampleRegionMedianRgb(rgba, width, height, maxX - qx + 1, minY, maxX, minY + qy - 1);
  const cBL = sampleRegionMedianRgb(rgba, width, height, minX, maxY - qy + 1, minX + qx - 1, maxY);
  const cBR = sampleRegionMedianRgb(rgba, width, height, maxX - qx + 1, maxY - qy + 1, maxX, maxY);
  const boxMed = sampleRegionMedianRgb(rgba, width, height, minX, minY, maxX, maxY);
  const validCorners = [cTL, cTR, cBL, cBR].filter(Boolean) as Array<readonly [number, number, number]>;
  if (validCorners.length < 2 && !boxMed) return null;

  const fallbackColor: readonly [number, number, number] =
    validCorners[0] ?? boxMed ?? [255, 255, 255];
  const tl = cTL ?? fallbackColor;
  const tr = cTR ?? fallbackColor;
  const bl = cBL ?? fallbackColor;
  const br = cBR ?? fallbackColor;

  // Guard: genuine paper/card pages are bright & low-saturation (never vivid/dark colored stickers)
  const isPaperColor = (rgb: readonly [number, number, number]) => {
    const luma = (rgb[0] + rgb[1] + rgb[2]) / 3;
    const chroma = Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
    return luma >= 165 && chroma <= 48;
  };
  if (![tl, tr, bl, br].every(isPaperColor)) {
    return null;
  }

  const spanX = Math.max(1, boxW - 1);
  const spanY = Math.max(1, boxH - 1);
  const expectedPaperAt = (x: number, y: number): readonly [number, number, number] => {
    const u = Math.max(0, Math.min(1, (x - minX) / spanX));
    const v = Math.max(0, Math.min(1, (y - minY) / spanY));
    const topR = tl[0] + (tr[0] - tl[0]) * u;
    const topG = tl[1] + (tr[1] - tl[1]) * u;
    const topB = tl[2] + (tr[2] - tl[2]) * u;
    const botR = bl[0] + (br[0] - bl[0]) * u;
    const botG = bl[1] + (br[1] - bl[1]) * u;
    const botB = bl[2] + (br[2] - bl[2]) * u;
    return [
      topR + (botR - topR) * v,
      topG + (botG - topG) * v,
      topB + (botB - topB) * v,
    ];
  };

  // Sample exact exterior opaque perimeter pixels (works for both straight and tilted pages)
  let rimSamples = 0;
  let rimMatch = 0;
  const testRimPx = (x: number, y: number) => {
    const p4 = (y * width + x) * 4;
    if (rgba[p4 + 3] < 160) return;
    rimSamples += 1;
    const [er, eg, eb] = expectedPaperAt(x, y);
    if (shadowTolerantColorDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2], er, eg, eb) <= 38) {
      rimMatch += 1;
    }
  };

  const stepY = Math.max(1, Math.floor(boxH / 40));
  for (let y = minY; y <= maxY; y += stepY) {
    const rowOff = y * width;
    for (let x = minX; x <= maxX; x += 1) {
      if (rgba[(rowOff + x) * 4 + 3] >= 160) {
        testRimPx(x, y);
        break;
      }
    }
    for (let x = maxX; x >= minX; x -= 1) {
      if (rgba[(rowOff + x) * 4 + 3] >= 160) {
        testRimPx(x, y);
        break;
      }
    }
  }

  const stepX = Math.max(1, Math.floor(boxW / 40));
  for (let x = minX; x <= maxX; x += stepX) {
    for (let y = minY; y <= maxY; y += 1) {
      if (rgba[(y * width + x) * 4 + 3] >= 160) {
        testRimPx(x, y);
        break;
      }
    }
    for (let y = maxY; y >= minY; y -= 1) {
      if (rgba[(y * width + x) * 4 + 3] >= 160) {
        testRimPx(x, y);
        break;
      }
    }
  }

  if (rimSamples < 16 || rimMatch / rimSamples < 0.84) {
    return null;
  }

  const hardTol = 36;
  const softTol = 54;
  const alpha = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    alpha[i] = rgba[i * 4 + 3];
  }

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx: number, x: number, y: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p4 = idx * 4;
    if (rgba[p4 + 3] < 32) {
      alpha[idx] = 0;
      queue[tail++] = idx;
      return;
    }
    const [er, eg, eb] = expectedPaperAt(x, y);
    if (shadowTolerantColorDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2], er, eg, eb) <= hardTol) {
      alpha[idx] = 0;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x += 1) {
    trySeed(x, x, 0);
    trySeed((height - 1) * width + x, x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    trySeed(y * width, 0, y);
    trySeed(y * width + (width - 1), width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < width ? idx + 1 : -1,
      y > 0 ? idx - width : -1,
      y + 1 < height ? idx + width : -1,
    ];

    for (const n of neighbors) {
      if (n < 0 || visited[n]) continue;
      visited[n] = 1;
      const p4 = n * 4;
      if (rgba[p4 + 3] < 32) {
        alpha[n] = 0;
        queue[tail++] = n;
        continue;
      }
      const nx = n % width;
      const ny = (n - nx) / width;
      const [er, eg, eb] = expectedPaperAt(nx, ny);
      const d = shadowTolerantColorDist(rgba[p4], rgba[p4 + 1], rgba[p4 + 2], er, eg, eb);
      if (d <= hardTol) {
        alpha[n] = 0;
        queue[tail++] = n;
      } else if (d < softTol) {
        const ramp = (d - hardTol) / (softTol - hardTol);
        alpha[n] = Math.min(alpha[n], Math.max(0, Math.round(ramp * ramp * 255)));
      }
    }
  }

  let remaining = 0;
  for (let i = 0; i < total; i += 1) {
    if (alpha[i] >= 128) remaining += 1;
  }

  // Only apply if it removed substantial paper margin (>= 30%) while leaving a genuine sticker (>= 0.2%)
  if (remaining < Math.max(16, boxArea * 0.002) || remaining > opaqueCount * 0.7) {
    return null;
  }

  return polishStickerAlphaMask(alpha, rgba, width, height);
}

export interface FileProgressEntry {
  readonly loaded: number;
  readonly total: number;
}

/**
 * Aggregates multi-file model download byte counters into a smooth 0..100 percentage.
 */
export function aggregateFileDownloadProgress(
  entries: Record<string, FileProgressEntry>,
): number {
  let loadedSum = 0;
  let totalSum = 0;

  for (const key of Object.keys(entries)) {
    const entry = entries[key];
    if (!entry || entry.total <= 0) continue;
    loadedSum += Math.min(entry.loaded, entry.total);
    totalSum += entry.total;
  }

  if (totalSum <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((loadedSum / totalSum) * 100)));
}

export interface TrimmedRgbaResult {
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly wasCropped: boolean;
}

/**
 * Crops away empty transparent margins around a composited RGBA cutout so small stickers
 * extracted from large photos/pages no longer carry dead transparent bounding boxes.
 */
export function trimTransparentRgbaBorders(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  paddingPx: number = 2,
  alphaThreshold: number = 16,
): TrimmedRgbaResult {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return {
      rgba,
      width: Math.max(1, width),
      height: Math.max(1, height),
      cropX: 0,
      cropY: 0,
      wasCropped: false,
    };
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      if (rgba[(rowOff + x) * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      rgba,
      width,
      height,
      cropX: 0,
      cropY: 0,
      wasCropped: false,
    };
  }

  const pad = Math.max(0, Math.round(paddingPx));
  const cropX = Math.max(0, minX - pad);
  const cropY = Math.max(0, minY - pad);
  const endX = Math.min(width - 1, maxX + pad);
  const endY = Math.min(height - 1, maxY + pad);
  const outW = endX - cropX + 1;
  const outH = endY - cropY + 1;

  if (cropX === 0 && cropY === 0 && outW === width && outH === height) {
    return {
      rgba,
      width,
      height,
      cropX: 0,
      cropY: 0,
      wasCropped: false,
    };
  }

  const cropped = new Uint8ClampedArray(outW * outH * 4);
  for (let y = 0; y < outH; y += 1) {
    const srcStart = ((cropY + y) * width + cropX) * 4;
    const srcEnd = srcStart + outW * 4;
    cropped.set(rgba.subarray(srcStart, srcEnd), y * outW * 4);
  }

  return {
    rgba: cropped,
    width: outW,
    height: outH,
    cropX,
    cropY,
    wasCropped: true,
  };
}
