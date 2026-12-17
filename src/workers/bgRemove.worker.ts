import type { CutoutCropRect } from '../db/models';
import {
  IMGLY_CDN_URL,
  IMGLY_DEVICE,
  IMGLY_MODEL_ID,
  IMGLY_PUBLIC_PATH,
  TRANSFORMERS_CDN_URL,
  TRANSFORMERS_MODEL_ID,
  aggregateFileDownloadProgress,
  detectHasTransparency,
  extractAlphaFromModelData,
  extractForegroundSalientFast,
  polishStickerAlphaMask,
  removeUniformBackgroundFast,
  resolveCutoutWorkerConfig,
  stripOuterPaperBorderFromCutout,
  trimTransparentRgbaBorders,
  upscaleAlphaMaskBilinear,
  type FileProgressEntry,
} from '../utils/cutoutMask';

export type CutoutEngineId = 'transformers-rmbg-1.4' | 'imgly-isnet-fp16';
export type CutoutRemovalMode = 'auto' | 'ai' | 'solid';

export type BgRemoveWorkerRequest =
  | {
      readonly kind?: 'remove';
      readonly requestId: string;
      readonly blob: Blob;
      readonly isPhone: boolean;
      readonly mode?: CutoutRemovalMode;
    }
  | {
      readonly kind: 'warm';
      readonly requestId: string;
      readonly isPhone: boolean;
    };

export type BgRemoveWorkerResponse =
  | {
      readonly type: 'progress';
      readonly requestId: string;
      readonly stage: 'downloading' | 'processing';
      readonly engine: CutoutEngineId;
      readonly progress: number | null;
      readonly file?: string;
    }
  | {
      readonly type: 'success';
      readonly requestId: string;
      readonly engine: CutoutEngineId;
      readonly cutoutBlob: Blob;
      readonly thumbnailBlob: Blob;
      readonly width: number;
      readonly height: number;
      readonly cropRect?: CutoutCropRect;
    }
  | {
      readonly type: 'warmed';
      readonly requestId: string;
    }
  | {
      readonly type: 'error';
      readonly requestId: string;
      readonly message: string;
    };

// Runtime-only importer (keeps AI libraries out of Vite bundle and package.json)
const importModule = new Function('url', 'return import(url)') as (
  url: string,
) => Promise<Record<string, unknown>>;

interface DecodedImageRgba {
  readonly rgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly inferenceBlob: Blob;
}

interface RawImageLike {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly data: Uint8Array | Uint8ClampedArray | Float32Array;
}

interface TransformersModule {
  readonly env: {
    allowLocalModels: boolean;
    useBrowserCache: boolean;
    backends?: {
      onnx?: {
        wasm?: {
          wasmPaths?: string;
          numThreads?: number;
        };
      };
    };
  };
  readonly RawImage: {
    fromBlob: (blob: Blob) => Promise<RawImageLike>;
  };
  readonly pipeline: (
    task: string,
    model: string,
    options?: Record<string, unknown>,
  ) => Promise<(input: unknown) => Promise<unknown>>;
  readonly AutoModel?: {
    from_pretrained: (
      model: string,
      options?: Record<string, unknown>,
    ) => Promise<(inputs: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  };
  readonly AutoProcessor?: {
    from_pretrained: (
      model: string,
      options?: Record<string, unknown>,
    ) => Promise<(image: unknown) => Promise<Record<string, unknown>>>;
  };
}

interface ImglyModule {
  readonly removeBackground?: (
    image: Blob,
    config?: Record<string, unknown>,
  ) => Promise<Blob>;
  readonly default?: (
    image: Blob,
    config?: Record<string, unknown>,
  ) => Promise<Blob>;
}

let cachedTransformersMod: TransformersModule | null = null;
let cachedPipelineKey: string | null = null;
let cachedPipelineFn: ((input: unknown) => Promise<unknown>) | null = null;
let cachedAutoModelKey: string | null = null;
let cachedAutoModelPair: {
  model: (inputs: Record<string, unknown>) => Promise<Record<string, unknown>>;
  processor: (image: unknown) => Promise<Record<string, unknown>>;
} | null = null;

async function verifyWebGpuInWorker(): Promise<boolean> {
  try {
    const nav = self.navigator as Navigator & {
      gpu?: { requestAdapter?: () => Promise<unknown> };
    };
    if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') {
      return false;
    }
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function decodeBlobToRgba(blob: Blob, isPhone: boolean): Promise<DecodedImageRgba> {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);

    // Downscale ultra-large camera photos strictly for AI inference using lossless PNG
    // so compression artifacts never blur edges and EXIF orientation is always applied
    const maxInferEdge = isPhone ? 1024 : 1536;
    let inferenceBlob = blob;
    const needsResize = Math.max(width, height) > maxInferEdge;
    if (needsResize || blob.type !== 'image/png') {
      const ratio = needsResize ? maxInferEdge / Math.max(width, height) : 1;
      const iw = Math.max(64, Math.round(width * ratio));
      const ih = Math.max(64, Math.round(height * ratio));
      const inferCanvas = new OffscreenCanvas(iw, ih);
      const inferCtx = inferCanvas.getContext('2d');
      if (inferCtx) {
        inferCtx.imageSmoothingEnabled = true;
        inferCtx.imageSmoothingQuality = 'high';
        inferCtx.drawImage(bitmap, 0, 0, iw, ih);
        inferenceBlob = await inferCanvas.convertToBlob({ type: 'image/png' });
      }
    }

    return {
      rgba: imgData.data,
      width,
      height,
      inferenceBlob,
    };
  } finally {
    bitmap.close();
  }
}

async function encodeRgbaToPngAndThumb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<{ cutoutBlob: Blob; thumbnailBlob: Blob }> {
  const fullCanvas = new OffscreenCanvas(width, height);
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) {
    throw new Error('Could not encode PNG output');
  }
  const safeCopy = new Uint8ClampedArray(rgba);
  const imageData = new ImageData(safeCopy, width, height);
  fullCtx.putImageData(imageData, 0, 0);
  const cutoutBlob = await fullCanvas.convertToBlob({ type: 'image/png' });

  const maxEdge = 256;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const thumbW = Math.max(1, Math.round(width * scale));
  const thumbH = Math.max(1, Math.round(height * scale));
  const thumbCanvas = new OffscreenCanvas(thumbW, thumbH);
  const thumbCtx = thumbCanvas.getContext('2d');
  if (!thumbCtx) {
    return { cutoutBlob, thumbnailBlob: cutoutBlob };
  }
  thumbCtx.imageSmoothingEnabled = true;
  thumbCtx.imageSmoothingQuality = 'high';
  thumbCtx.drawImage(fullCanvas, 0, 0, thumbW, thumbH);
  const thumbnailBlob = await thumbCanvas.convertToBlob({ type: 'image/png' });

  return { cutoutBlob, thumbnailBlob };
}

function isRawImageLike(val: unknown): val is RawImageLike {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.width === 'number' &&
    typeof obj.height === 'number' &&
    typeof obj.channels === 'number' &&
    obj.data != null
  );
}

function extractMaskFromTransformersResult(result: unknown): {
  alpha: Uint8Array;
  width: number;
  height: number;
} {
  const first = Array.isArray(result) ? result[0] : result;
  if (isRawImageLike(first)) {
    return {
      alpha: extractAlphaFromModelData(first.data, first.width, first.height, first.channels),
      width: first.width,
      height: first.height,
    };
  }
  if (first && typeof first === 'object') {
    const record = first as Record<string, unknown>;
    if (isRawImageLike(record.mask)) {
      const m = record.mask;
      return {
        alpha: extractAlphaFromModelData(m.data, m.width, m.height, m.channels),
        width: m.width,
        height: m.height,
      };
    }
    if (isRawImageLike(record.image)) {
      const img = record.image;
      return {
        alpha: extractAlphaFromModelData(img.data, img.width, img.height, img.channels),
        width: img.width,
        height: img.height,
      };
    }
  }
  throw new Error('Unexpected segmentation output format from Transformers.js');
}

function emitProgress(
  requestId: string,
  stage: 'downloading' | 'processing',
  engine: CutoutEngineId,
  progress: number | null,
  file?: string,
): void {
  const msg: BgRemoveWorkerResponse = {
    type: 'progress',
    requestId,
    stage,
    engine,
    progress,
    file,
  };
  self.postMessage(msg);
}

async function initTransformersRuntime(isPhone: boolean) {
  if (!cachedTransformersMod) {
    const loaded = (await importModule(TRANSFORMERS_CDN_URL)) as unknown as TransformersModule;
    cachedTransformersMod = loaded;
  }
  const tf = cachedTransformersMod;
  const webGpuVerified = await verifyWebGpuInWorker();
  const cfg = resolveCutoutWorkerConfig({
    crossOriginIsolated: Boolean(self.crossOriginIsolated),
    hardwareConcurrency: self.navigator?.hardwareConcurrency,
    isPhone,
    webGpuVerified,
  });

  tf.env.allowLocalModels = cfg.allowLocalModels;
  tf.env.useBrowserCache = cfg.useBrowserCache;
  if (tf.env.backends?.onnx?.wasm) {
    tf.env.backends.onnx.wasm.wasmPaths = cfg.wasmPaths;
    tf.env.backends.onnx.wasm.numThreads = cfg.numThreads;
  }
  return { tf, cfg };
}

async function ensureAutoModelLoaded(
  tf: TransformersModule,
  device: 'webgpu' | 'wasm',
  dtype: 'q8' | undefined,
  progressCallback?: (info: Record<string, unknown>) => void,
) {
  if (!tf.AutoModel || !tf.AutoProcessor) {
    throw new Error('AutoModel / AutoProcessor not exported');
  }
  const key = `${device}:${dtype ?? 'default'}`;
  if (!cachedAutoModelPair || cachedAutoModelKey !== key) {
    const modelOpts: Record<string, unknown> = {
      config: { model_type: 'custom' },
      device,
      ...(progressCallback ? { progress_callback: progressCallback } : {}),
    };
    if (dtype) {
      modelOpts.dtype = dtype;
    }
    const [model, processor] = await Promise.all([
      tf.AutoModel.from_pretrained(TRANSFORMERS_MODEL_ID, modelOpts),
      tf.AutoProcessor.from_pretrained(TRANSFORMERS_MODEL_ID, {
        config: {
          do_normalize: true,
          do_pad: false,
          do_rescale: true,
          do_resize: true,
          image_mean: [0.5, 0.5, 0.5],
          image_std: [1, 1, 1],
          resample: 2,
          rescale_factor: 0.00392156862745098,
          size: { width: 1024, height: 1024 },
        },
        ...(progressCallback ? { progress_callback: progressCallback } : {}),
      }),
    ]);
    cachedAutoModelPair = { model, processor };
    cachedAutoModelKey = key;
  }
  return cachedAutoModelPair;
}

async function runTransformersEngine(
  requestId: string,
  inferenceBlob: Blob,
  decoded: DecodedImageRgba,
  isPhone: boolean,
): Promise<{
  readonly alpha: Uint8Array;
  readonly maskWidth: number;
  readonly maskHeight: number;
}> {
  emitProgress(requestId, 'downloading', 'transformers-rmbg-1.4', 0);

  const { tf, cfg } = await initTransformersRuntime(isPhone);

  const fileEntries: Record<string, FileProgressEntry> = {};
  let maxReportedPct = 0;

  const progressCallback = (info: Record<string, unknown>) => {
    const status = typeof info.status === 'string' ? info.status : '';
    const file = typeof info.file === 'string' ? info.file : 'model';
    if (status === 'initiate' || status === 'download' || status === 'progress' || status === 'done') {
      const loaded = typeof info.loaded === 'number' ? info.loaded : 0;
      const total = typeof info.total === 'number' ? info.total : 0;
      if (total > 0) {
        fileEntries[file] = { loaded, total };
      } else if (status === 'done' && fileEntries[file]) {
        fileEntries[file] = {
          loaded: fileEntries[file].total,
          total: fileEntries[file].total,
        };
      }
      const aggPct = aggregateFileDownloadProgress(fileEntries);
      if (aggPct > maxReportedPct) {
        maxReportedPct = aggPct;
      }
      const pct =
        maxReportedPct > 0
          ? maxReportedPct
          : typeof info.progress === 'number'
            ? Math.round(info.progress)
            : null;
      emitProgress(requestId, 'downloading', 'transformers-rmbg-1.4', pct, file);
    } else if (status === 'ready') {
      emitProgress(requestId, 'processing', 'transformers-rmbg-1.4', 100);
    }
  };

  // Always prefer q8 quantized model on WASM so we never trigger a slow 176MB fp32 download on browsers
  const preferredDtype: 'q8' = 'q8';

  const runWithPipeline = async (device: 'webgpu' | 'wasm', dtype: 'q8') => {
    const key = `${device}:${dtype}`;
    if (!cachedPipelineFn || cachedPipelineKey !== key) {
      cachedPipelineFn = await tf.pipeline('background-removal', TRANSFORMERS_MODEL_ID, {
        device,
        dtype,
        progress_callback: progressCallback,
      });
      cachedPipelineKey = key;
    }
    emitProgress(requestId, 'processing', 'transformers-rmbg-1.4', null);
    const rawImage = await tf.RawImage.fromBlob(inferenceBlob);
    const output = await cachedPipelineFn(rawImage);
    return extractMaskFromTransformersResult(output);
  };

  const runWithAutoModel = async (device: 'webgpu' | 'wasm', dtype: 'q8') => {
    const pair = await ensureAutoModelLoaded(tf, device, dtype, progressCallback);
    emitProgress(requestId, 'processing', 'transformers-rmbg-1.4', null);
    const rawImage = await tf.RawImage.fromBlob(inferenceBlob);
    const processed = await pair.processor(rawImage);
    const out = await pair.model({ input: processed.pixel_values });
    const tensor = (out.output ?? Object.values(out)[0]) as {
      dims?: readonly number[];
      data?: Float32Array | Uint8Array;
    };
    const dims = tensor?.dims ?? [];
    const data = tensor?.data;
    if (!data || dims.length < 2) {
      throw new Error('Invalid tensor output from AutoModel');
    }
    const maskH = dims[dims.length - 2] || decoded.height;
    const maskW = dims[dims.length - 1] || decoded.width;
    return {
      alpha: extractAlphaFromModelData(data, maskW, maskH, 1),
      maskWidth: maskW,
      maskHeight: maskH,
    };
  };

  // Concise, fast attempt list (at most 2 q8 attempts before falling back to imgly isnet_quint8)
  const attempts: Array<{ device: 'webgpu' | 'wasm'; useAutoModel: boolean }> = [
    { device: cfg.device, useAutoModel: true },
  ];
  if (cfg.device === 'webgpu') {
    attempts.push({ device: 'wasm', useAutoModel: true });
  } else {
    attempts.push({ device: 'wasm', useAutoModel: false });
  }

  let lastErr: unknown = null;
  for (const attempt of attempts) {
    try {
      const res = attempt.useAutoModel
        ? await runWithAutoModel(attempt.device, preferredDtype)
        : await runWithPipeline(attempt.device, preferredDtype);
      return {
        alpha: res.alpha,
        maskWidth: 'maskWidth' in res ? res.maskWidth : res.width,
        maskHeight: 'maskHeight' in res ? res.maskHeight : res.height,
      };
    } catch (err) {
      lastErr = err;
      cachedPipelineFn = null;
      cachedPipelineKey = null;
      cachedAutoModelPair = null;
      cachedAutoModelKey = null;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Transformers.js RMBG-1.4 failed');
}

async function runImglyFallbackEngine(
  requestId: string,
  inferenceBlob: Blob,
  isPhone: boolean,
): Promise<{
  readonly alpha: Uint8Array;
  readonly maskWidth: number;
  readonly maskHeight: number;
}> {
  emitProgress(requestId, 'downloading', 'imgly-isnet-fp16', 0);

  const loaded = (await importModule(IMGLY_CDN_URL)) as unknown as ImglyModule;
  const removeBackground = loaded.removeBackground ?? loaded.default;
  if (typeof removeBackground !== 'function') {
    throw new Error('Fallback removeBackground export not found');
  }

  const fileEntries: Record<string, FileProgressEntry> = {};
  let maxPct = 0;

  const resultBlob = await removeBackground(inferenceBlob, {
    publicPath: IMGLY_PUBLIC_PATH,
    device: IMGLY_DEVICE,
    model: isPhone ? 'isnet_quint8' : IMGLY_MODEL_ID,
    output: {
      format: 'image/png',
      quality: 1,
    },
    progress: (key: string, current: number, total: number) => {
      if (total > 0) {
        fileEntries[key] = { loaded: current, total };
      }
      const aggPct = aggregateFileDownloadProgress(fileEntries);
      if (aggPct > maxPct) {
        maxPct = aggPct;
      }
      const stage = key.startsWith('compute') ? 'processing' : 'downloading';
      emitProgress(
        requestId,
        stage,
        'imgly-isnet-fp16',
        stage === 'downloading' ? maxPct : Math.min(100, Math.round((current / Math.max(1, total)) * 100)),
        key,
      );
    },
  });

  emitProgress(requestId, 'processing', 'imgly-isnet-fp16', 100);
  const bitmap = await createImageBitmap(resultBlob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not decode fallback result');
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return {
      alpha: extractAlphaFromModelData(data, bitmap.width, bitmap.height, 4),
      maskWidth: bitmap.width,
      maskHeight: bitmap.height,
    };
  } finally {
    bitmap.close();
  }
}

self.addEventListener('message', async (event: MessageEvent<BgRemoveWorkerRequest>) => {
  const req = event.data;
  const { requestId, isPhone } = req;

  if (req.kind === 'warm') {
    try {
      const { tf, cfg } = await initTransformersRuntime(isPhone);
      await ensureAutoModelLoaded(tf, cfg.device, 'q8');
      self.postMessage({ type: 'warmed', requestId } satisfies BgRemoveWorkerResponse);
    } catch {
      self.postMessage({ type: 'warmed', requestId } satisfies BgRemoveWorkerResponse);
    }
    return;
  }

  const { blob, mode = 'auto' } = req;

  try {
    const decoded = await decodeBlobToRgba(blob, isPhone);
    let engineUsed: CutoutEngineId = 'transformers-rmbg-1.4';
    let compositedRgba: Uint8ClampedArray | null = null;

    // 1. Instant path for already-transparent PNG stickers (preserves crisp RGB & anti-aliasing)
    if (detectHasTransparency(decoded.rgba, decoded.width, decoded.height)) {
      emitProgress(requestId, 'processing', engineUsed, 90);
      const rawAlpha = new Uint8Array(decoded.width * decoded.height);
      for (let i = 0; i < rawAlpha.length; i += 1) {
        rawAlpha[i] = decoded.rgba[i * 4 + 3];
      }
      compositedRgba = polishStickerAlphaMask(
        rawAlpha,
        decoded.rgba,
        decoded.width,
        decoded.height,
        { preserveCrispEdges: true },
      ).rgba;
    }

    // 2. Instant path (< 60ms) for clean solid/white background OR explicit solid-BG mode
    if (!compositedRgba && (mode === 'solid' || mode === 'auto')) {
      const fastRes = removeUniformBackgroundFast(decoded.rgba, decoded.width, decoded.height, {
        requireCleanBorder: mode === 'auto',
        tolerance: mode === 'solid' ? 46 : 30,
      });
      if (fastRes) {
        emitProgress(requestId, 'processing', engineUsed, 95);
        compositedRgba = fastRes.rgba;
      }
    }

    // 3. Full AI segmentation path for photo / complex backgrounds
    if (!compositedRgba) {
      const timeoutMs = isPhone ? 14000 : 22000;
      const withTimeout = <T,>(promise: Promise<T>, label: string): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
          promise.then(
            (v) => {
              clearTimeout(timer);
              resolve(v);
            },
            (err) => {
              clearTimeout(timer);
              reject(err);
            },
          );
        });

      let maskAlpha: Uint8Array | null = null;
      let maskWidth = decoded.width;
      let maskHeight = decoded.height;

      try {
        const res = await withTimeout(
          runTransformersEngine(requestId, decoded.inferenceBlob, decoded, isPhone),
          'Transformers RMBG-1.4',
        );
        maskAlpha = res.alpha;
        maskWidth = res.maskWidth;
        maskHeight = res.maskHeight;
      } catch (primaryErr) {
        console.warn('Primary background removal engine failed, switching to fallback:', primaryErr);
        engineUsed = 'imgly-isnet-fp16';
        try {
          const fallbackRes = await withTimeout(
            runImglyFallbackEngine(requestId, decoded.inferenceBlob, isPhone),
            'Imgly ISNet',
          );
          maskAlpha = fallbackRes.alpha;
          maskWidth = fallbackRes.maskWidth;
          maskHeight = fallbackRes.maskHeight;
        } catch (fallbackErr) {
          console.warn('Remote fallback failed/timed out, using local salient foreground extractor:', fallbackErr);
          const localSalient = extractForegroundSalientFast(decoded.rgba, decoded.width, decoded.height);
          if (localSalient) {
            emitProgress(requestId, 'processing', engineUsed, 96);
            compositedRgba = localSalient.rgba;
          } else {
            throw fallbackErr;
          }
        }
      }

      if (!compositedRgba && maskAlpha) {
        const upscaledAlpha = upscaleAlphaMaskBilinear(
          maskAlpha,
          maskWidth,
          maskHeight,
          decoded.width,
          decoded.height,
        );
        compositedRgba = polishStickerAlphaMask(
          upscaledAlpha,
          decoded.rgba,
          decoded.width,
          decoded.height,
        ).rgba;
      }
    }

    if (!compositedRgba) {
      throw new Error('Background removal produced an empty result');
    }

    const strippedPage = stripOuterPaperBorderFromCutout(
      compositedRgba,
      decoded.width,
      decoded.height,
    );
    if (strippedPage) {
      compositedRgba = strippedPage.rgba;
    }

    const trimmed = trimTransparentRgbaBorders(
      compositedRgba,
      decoded.width,
      decoded.height,
      2,
      28,
    );

    const { cutoutBlob, thumbnailBlob } = await encodeRgbaToPngAndThumb(
      trimmed.rgba,
      trimmed.width,
      trimmed.height,
    );

    const cropRect: CutoutCropRect = {
      x: trimmed.cropX,
      y: trimmed.cropY,
      width: trimmed.width,
      height: trimmed.height,
      sourceWidth: decoded.width,
      sourceHeight: decoded.height,
    };

    const response: BgRemoveWorkerResponse = {
      type: 'success',
      requestId,
      engine: engineUsed,
      cutoutBlob,
      thumbnailBlob,
      width: trimmed.width,
      height: trimmed.height,
      cropRect,
    };
    self.postMessage(response);
  } catch (err) {
    const msg: BgRemoveWorkerResponse = {
      type: 'error',
      requestId,
      message: err instanceof Error ? err.message : 'Background removal failed',
    };
    self.postMessage(msg);
  }
});
