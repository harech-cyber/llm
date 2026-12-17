import type { Point2D } from './sheetGeometry';

export interface StickerContourData {
  readonly width: number;
  readonly height: number;
  readonly alpha: Uint8Array;
  readonly isTransparent: boolean;
}

export interface BorderedRgbaResult {
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly padX: number;
  readonly padY: number;
}

const INF_DIST = 1e12;

/**
 * 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher 2012).
 * Runs in O(n) time.
 */
function edt1d(
  f: Float32Array,
  n: number,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;

  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) {
      k += 1;
    }
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
}

/**
 * Exact 2D Euclidean Distance Transform in O(width * height).
 * Returns Euclidean distance in pixels from every cell to the nearest cell where `mask[i] > 0`.
 * Foreground cells (`mask[i] > 0`) have distance 0.
 */
export function computeEuclideanDistanceField(
  mask: Uint8Array,
  width: number,
  height: number,
): Float32Array {
  const total = width * height;
  if (width <= 0 || height <= 0 || mask.length < total) {
    throw new Error('Invalid dimensions for distance transform');
  }

  const grid = new Float32Array(total);
  let hasForeground = false;
  for (let i = 0; i < total; i += 1) {
    if (mask[i] > 0) {
      grid[i] = 0;
      hasForeground = true;
    } else {
      grid[i] = INF_DIST;
    }
  }

  if (!hasForeground) {
    grid.fill(INF_DIST);
    return grid;
  }

  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  // Column pass
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      f[y] = grid[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y += 1) {
      grid[y * width + x] = d[y];
    }
  }

  // Row pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      f[x] = grid[rowOff + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x += 1) {
      grid[rowOff + x] = Math.sqrt(Math.max(0, d[x]));
    }
  }

  return grid;
}

/**
 * Pads an RGBA image evenly on all 4 sides and renders a smooth distance-transform
 * white sticker border of `borderPx` radius around opaque/semi-opaque artwork.
 */
export function renderWhiteBorderRgba(
  origRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  borderPx: number,
  alphaThreshold: number = 96,
): BorderedRgbaResult {
  if (srcW <= 0 || srcH <= 0 || origRgba.length < srcW * srcH * 4) {
    throw new Error('Invalid source RGBA buffer for white border');
  }

  if (borderPx <= 0.05) {
    return {
      rgba: new Uint8ClampedArray(origRgba.subarray(0, srcW * srcH * 4)),
      width: srcW,
      height: srcH,
      padX: 0,
      padY: 0,
    };
  }

  const pad = Math.max(1, Math.ceil(borderPx + 2));
  const dstW = srcW + pad * 2;
  const dstH = srcH + pad * 2;
  const padded = new Uint8ClampedArray(dstW * dstH * 4);
  const fgMask = new Uint8Array(dstW * dstH);

  for (let y = 0; y < srcH; y += 1) {
    const srcRow = y * srcW * 4;
    const dstRow = (y + pad) * dstW * 4;
    const maskRow = (y + pad) * dstW;
    for (let x = 0; x < srcW; x += 1) {
      const si = srcRow + x * 4;
      const di = dstRow + (x + pad) * 4;
      const a = origRgba[si + 3];
      padded[di] = origRgba[si];
      padded[di + 1] = origRgba[si + 1];
      padded[di + 2] = origRgba[si + 2];
      padded[di + 3] = a;
      if (a >= alphaThreshold) {
        fgMask[maskRow + x + pad] = 1;
      }
    }
  }

  const dist = computeEuclideanDistanceField(fgMask, dstW, dstH);
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  for (let i = 0; i < dstW * dstH; i += 1) {
    const offset = i * 4;
    const d = dist[i];
    // Smooth 1.2px anti-aliased falloff at outer white border edge
    const borderAlpha = Math.max(0, Math.min(1, borderPx + 0.6 - d));
    const srcA = padded[offset + 3] / 255;

    if (borderAlpha <= 0 && srcA <= 0) {
      continue;
    }

    const outA = srcA + borderAlpha * (1 - srcA);
    if (outA <= 1e-4) {
      continue;
    }

    const invOutA = 1 / outA;
    const srcR = padded[offset];
    const srcG = padded[offset + 1];
    const srcB = padded[offset + 2];

    const whiteTerm = 255 * borderAlpha * (1 - srcA);
    out[offset] = Math.max(0, Math.min(255, Math.round((srcR * srcA + whiteTerm) * invOutA)));
    out[offset + 1] = Math.max(0, Math.min(255, Math.round((srcG * srcA + whiteTerm) * invOutA)));
    out[offset + 2] = Math.max(0, Math.min(255, Math.round((srcB * srcA + whiteTerm) * invOutA)));
    out[offset + 3] = Math.max(0, Math.min(255, Math.round(outA * 255)));
  }

  return {
    rgba: out,
    width: dstW,
    height: dstH,
    padX: pad,
    padY: pad,
  };
}

function perpendicularDistance(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) {
    return Math.hypot(pt.x - a.x, pt.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(pt.x - projX, pt.y - projY);
}

function simplifyClosedPolygon(pts: readonly Point2D[], epsilon: number): Point2D[] {
  if (pts.length <= 4) return [...pts];

  // Find farthest point from first point to split closed loop into 2 open chains
  let splitIdx = 1;
  let maxDist = -1;
  for (let i = 1; i < pts.length; i += 1) {
    const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }

  const rdp = (chain: readonly Point2D[]): Point2D[] => {
    if (chain.length <= 2) return [...chain];
    const start = chain[0];
    const end = chain[chain.length - 1];
    let bestIdx = -1;
    let bestDist = 0;
    for (let i = 1; i < chain.length - 1; i += 1) {
      const d = perpendicularDistance(chain[i], start, end);
      if (d > bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestDist > epsilon && bestIdx > 0) {
      const left = rdp(chain.slice(0, bestIdx + 1));
      const right = rdp(chain.slice(bestIdx));
      return [...left.slice(0, -1), ...right];
    }
    return [start, end];
  };

  const firstHalf = rdp(pts.slice(0, splitIdx + 1));
  const secondHalf = rdp([...pts.slice(splitIdx), pts[0]]);
  return [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)];
}

/**
 * Marching-Squares outer contour extraction on an alpha mask.
 * Returns closed polygons with coordinates normalized to [0..1] in mask space.
 */
export function extractOuterContourPolygons(
  alphaMask: Uint8Array,
  width: number,
  height: number,
  alphaThreshold: number = 96,
): readonly (readonly Point2D[])[] {
  if (width <= 0 || height <= 0 || alphaMask.length < width * height) {
    return [];
  }

  // Pad by 1 pixel of 0s around edges so edge-touching shapes form closed loops
  const pw = width + 2;
  const ph = height + 2;
  const grid = new Uint8Array(pw * ph);
  let fgCount = 0;

  for (let y = 0; y < height; y += 1) {
    const srcRow = y * width;
    const dstRow = (y + 1) * pw + 1;
    for (let x = 0; x < width; x += 1) {
      if (alphaMask[srcRow + x] >= alphaThreshold) {
        grid[dstRow + x] = 1;
        fgCount += 1;
      }
    }
  }

  if (fgCount === 0) return [];

  // Quantize half-integer vertices to integer keys (2*x, 2*y) for exact segment chaining
  type EdgeSeg = { ax: number; ay: number; bx: number; by: number };
  const segmentsByStart = new Map<string, EdgeSeg[]>();

  const addSeg = (ax: number, ay: number, bx: number, by: number) => {
    const key = `${ax},${ay}`;
    const list = segmentsByStart.get(key);
    const seg = { ax, ay, bx, by };
    if (list) list.push(seg);
    else segmentsByStart.set(key, [seg]);
  };

  // Edge midpoints in doubled coordinates around cell (x, y):
  // Top: (2x+1, 2y), Right: (2x+2, 2y+1), Bottom: (2x+1, 2y+2), Left: (2x, 2y+1)
  for (let y = 0; y < ph - 1; y += 1) {
    for (let x = 0; x < pw - 1; x += 1) {
      const tl = grid[y * pw + x];
      const tr = grid[y * pw + x + 1];
      const br = grid[(y + 1) * pw + x + 1];
      const bl = grid[(y + 1) * pw + x];
      const state = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (state === 0 || state === 15) continue;

      const tx = 2 * x + 1;
      const ty = 2 * y;
      const rx = 2 * x + 2;
      const ry = 2 * y + 1;
      const bx = 2 * x + 1;
      const by = 2 * y + 2;
      const lx = 2 * x;
      const ly = 2 * y + 1;

      switch (state) {
        case 1:
          addSeg(lx, ly, bx, by);
          break;
        case 2:
          addSeg(bx, by, rx, ry);
          break;
        case 3:
          addSeg(lx, ly, rx, ry);
          break;
        case 4:
          addSeg(rx, ry, tx, ty);
          break;
        case 5:
          addSeg(lx, ly, tx, ty);
          addSeg(rx, ry, bx, by);
          break;
        case 6:
          addSeg(bx, by, tx, ty);
          break;
        case 7:
          addSeg(lx, ly, tx, ty);
          break;
        case 8:
          addSeg(tx, ty, lx, ly);
          break;
        case 9:
          addSeg(tx, ty, bx, by);
          break;
        case 10:
          addSeg(tx, ty, rx, ry);
          addSeg(bx, by, lx, ly);
          break;
        case 11:
          addSeg(tx, ty, rx, ry);
          break;
        case 12:
          addSeg(rx, ry, lx, ly);
          break;
        case 13:
          addSeg(rx, ry, bx, by);
          break;
        case 14:
          addSeg(bx, by, lx, ly);
          break;
      }
    }
  }

  const rawLoops: Point2D[][] = [];
  for (const [startKey, list] of segmentsByStart.entries()) {
    while (list.length > 0) {
      const first = list.pop()!;
      const loop: Point2D[] = [
        { x: first.ax / 2 - 0.5, y: first.ay / 2 - 0.5 },
      ];
      let curX = first.bx;
      let curY = first.by;
      let guard = pw * ph * 4;

      while (`${curX},${curY}` !== startKey && guard > 0) {
        guard -= 1;
        loop.push({ x: curX / 2 - 0.5, y: curY / 2 - 0.5 });
        const nextList = segmentsByStart.get(`${curX},${curY}`);
        if (!nextList || nextList.length === 0) break;
        const nextSeg = nextList.pop()!;
        curX = nextSeg.bx;
        curY = nextSeg.by;
      }

      if (loop.length >= 6) {
        rawLoops.push(loop);
      }
    }
  }

  // Compute signed shoelace area so we keep only outer contours (positive area)
  // and filter tiny isolated noise loops (< 1.5% of image perimeter/area)
  const minAreaPx2 = Math.max(9, width * height * 0.002);
  const scored: { poly: Point2D[]; absArea: number }[] = [];

  for (const loop of rawLoops) {
    let area2 = 0;
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    const absArea = Math.abs(area2) / 2;
    if (absArea < minAreaPx2) continue;

    const simplified = simplifyClosedPolygon(loop, 0.75);
    if (simplified.length < 3) continue;

    const normalized = simplified.map((pt) => ({
      x: Math.max(0, Math.min(1, pt.x / width)),
      y: Math.max(0, Math.min(1, pt.y / height)),
    }));
    scored.push({ poly: normalized, absArea });
  }

  scored.sort((a, b) => b.absArea - a.absArea);
  return scored.map((s) => s.poly);
}

/**
 * Downsamples or resamples an alpha mask into a compact grid and applies optional
 * distance-transform dilation (`borderRatio` relative to width/height) to match
 * white-border expansion for contour nesting and cut-guide generation.
 */
export function buildCompactContourGrid(
  alpha: Uint8Array,
  srcW: number,
  srcH: number,
  targetGridW: number,
  targetGridH: number,
  borderPxInTargetGrid: number = 0,
  alphaThreshold: number = 96,
): {
  readonly width: number;
  readonly height: number;
  readonly mask: Uint8Array;
  readonly polygons: readonly (readonly Point2D[])[];
  readonly isTransparent: boolean;
} {
  const w = Math.max(4, Math.min(256, Math.round(targetGridW)));
  const h = Math.max(4, Math.min(256, Math.round(targetGridH)));

  const pad = borderPxInTargetGrid > 0.05 ? Math.max(1, Math.ceil(borderPxInTargetGrid + 1)) : 0;
  const fullW = w + pad * 2;
  const fullH = h + pad * 2;
  const base = new Uint8Array(fullW * fullH);
  let opaqueCount = 0;

  for (let y = 0; y < h; y += 1) {
    const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) / h) * srcH));
    for (let x = 0; x < w; x += 1) {
      const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) / w) * srcW));
      const a = alpha[sy * srcW + sx];
      if (a >= alphaThreshold) {
        base[(y + pad) * fullW + (x + pad)] = 255;
        opaqueCount += 1;
      }
    }
  }

  const isTransparent = opaqueCount < w * h * 0.94;

  let finalMask = base;
  if (borderPxInTargetGrid > 0.05) {
    const dist = computeEuclideanDistanceField(base, fullW, fullH);
    const dilated = new Uint8Array(fullW * fullH);
    for (let i = 0; i < fullW * fullH; i += 1) {
      if (dist[i] <= borderPxInTargetGrid) {
        dilated[i] = 255;
      }
    }
    finalMask = dilated;
  }

  const polygons = isTransparent
    ? extractOuterContourPolygons(finalMask, fullW, fullH, 128)
    : [
        [
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 1, y: 1 },
          { x: 0, y: 1 },
        ],
      ];

  return {
    width: fullW,
    height: fullH,
    mask: finalMask,
    polygons,
    isTransparent,
  };
}

export interface BorderMappingSpec {
  readonly whiteBorderMm: number;
  readonly padMm: number;
  readonly innerWidthMm: number;
  readonly innerHeightMm: number;
  readonly borderPx: number;
  readonly padPx: number;
}

/**
 * Computes consistent millimeter-to-pixel border padding so white sticker borders
 * never clip at tight edges while preserving the placement's exact outer widthMm x heightMm.
 */
export function computeBorderMapping(
  widthMm: number,
  heightMm: number,
  whiteBorderMm: number,
  srcW: number,
  srcH: number,
): BorderMappingSpec {
  const safeBorder = Math.max(0, Math.min(10, whiteBorderMm));
  if (safeBorder <= 0.05 || widthMm <= 0 || heightMm <= 0 || srcW <= 0 || srcH <= 0) {
    return {
      whiteBorderMm: 0,
      padMm: 0,
      innerWidthMm: Math.max(1, widthMm),
      innerHeightMm: Math.max(1, heightMm),
      borderPx: 0,
      padPx: 0,
    };
  }

  // Clamp padding so inner artwork never shrinks below 40% of the sticker's smallest side
  const maxPadMm = Math.min(widthMm, heightMm) * 0.3;
  const padMm = Math.min(maxPadMm, safeBorder + 0.25);
  const innerWidthMm = Math.max(1, widthMm - padMm * 2);
  const innerHeightMm = Math.max(1, heightMm - padMm * 2);
  const pxPerMm = Math.min(srcW / innerWidthMm, srcH / innerHeightMm);
  const borderPx = Math.min(safeBorder, maxPadMm) * pxPerMm;
  const padPx = Math.max(1, Math.ceil(borderPx + Math.max(1, 0.25 * pxPerMm)));

  return {
    whiteBorderMm: safeBorder,
    padMm,
    innerWidthMm,
    innerHeightMm,
    borderPx,
    padPx,
  };
}

