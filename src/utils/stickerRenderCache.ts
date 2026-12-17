import type { InboxRecord, StickerRecord } from '../db/models';
import type { ContourMaskInput } from './contourPacker';
import type { Point2D } from './sheetGeometry';
import {
  buildCompactContourGrid,
  computeBorderMapping,
  renderWhiteBorderRgba,
} from './stickerContour';

export const DEFAULT_CUTOUT_WHITE_BORDER_MM = 0;

const maskCache = new WeakMap<Blob, Promise<ContourMaskInput>>();
const maskResolvedCache = new WeakMap<Blob, ContourMaskInput>();
const borderedCanvasCache = new Map<string, { blob: Blob; canvas: HTMLCanvasElement }>();
const contourPolyCache = new Map<string, readonly (readonly Point2D[])[]>();

export function resolveStickerSourceBlob(
  inbox: InboxRecord | undefined,
  sticker: StickerRecord | undefined,
): Blob | null {
  if (sticker?.cutoutBlob) return sticker.cutoutBlob;
  if (inbox?.orientedBlob) return inbox.orientedBlob;
  if (inbox?.thumbnailBlob) return inbox.thumbnailBlob;
  if (inbox?.originalBlob) return inbox.originalBlob;
  return null;
}

export function resolveStickerPixelDims(
  inbox: InboxRecord | undefined,
  sticker: StickerRecord | undefined,
): { readonly width: number; readonly height: number } {
  if (sticker?.pixelWidth && sticker.pixelWidth > 0 && sticker?.pixelHeight && sticker.pixelHeight > 0) {
    return { width: sticker.pixelWidth, height: sticker.pixelHeight };
  }
  return {
    width: inbox?.width || 100,
    height: inbox?.height || 100,
  };
}

export function resolveDefaultWhiteBorderMm(
  inbox: InboxRecord | undefined,
  sticker: StickerRecord | undefined,
): number {
  if (sticker?.whiteBorderMm !== undefined) return sticker.whiteBorderMm;
  if (inbox?.whiteBorderMm !== undefined) return inbox.whiteBorderMm;
  if (sticker?.cutoutBlob || inbox?.state === 'cutout_done') {
    return DEFAULT_CUTOUT_WHITE_BORDER_MM;
  }
  return 0;
}

export function getCachedContourMaskSync(blob: Blob | null | undefined): ContourMaskInput | undefined {
  if (!blob) return undefined;
  return maskResolvedCache.get(blob);
}

export async function extractContourMaskFromBlob(
  blob: Blob,
  maxEdge: number = 140,
): Promise<ContourMaskInput> {
  const cachedSync = maskResolvedCache.get(blob);
  if (cachedSync) return cachedSync;

  const existing = maskCache.get(blob);
  if (existing) return existing;

  const promise = (async (): Promise<ContourMaskInput> => {
    if (typeof createImageBitmap === 'undefined') {
      return { width: 1, height: 1, alpha: new Uint8Array([255]), isTransparent: false };
    }
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    try {
      const scale = Math.min(1, maxEdge / Math.max(1, bitmap.width, bitmap.height));
      const w = Math.max(8, Math.round(bitmap.width * scale));
      const h = Math.max(8, Math.round(bitmap.height * scale));

      let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
      if (typeof OffscreenCanvas !== 'undefined') {
        const oc = new OffscreenCanvas(w, h);
        ctx = oc.getContext('2d');
      } else if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        ctx = canvas.getContext('2d');
      }
      if (!ctx) {
        return { width: 1, height: 1, alpha: new Uint8Array([255]), isTransparent: false };
      }

      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const rgba = imageData.data;
      const alpha = new Uint8Array(w * h);
      let opaqueCount = 0;
      for (let i = 0; i < w * h; i += 1) {
        const a = rgba[i * 4 + 3];
        alpha[i] = a;
        if (a >= 96) opaqueCount += 1;
      }
      const result: ContourMaskInput = {
        width: w,
        height: h,
        alpha,
        isTransparent: opaqueCount < w * h * 0.94,
      };
      maskResolvedCache.set(blob, result);
      return result;
    } finally {
      bitmap.close();
    }
  })();

  maskCache.set(blob, promise);
  return promise;
}

/**
 * Returns normalized [0..1] outer contour polygons for scissor-friendly cut guides,
 * accounting for whiteBorderMm padding around the artwork.
 */
export function getContourPolygonsCached(
  keyId: string,
  contourMask: ContourMaskInput | undefined,
  widthMm: number,
  heightMm: number,
  whiteBorderMm: number,
): readonly (readonly Point2D[])[] {
  const key = `${keyId}:${widthMm.toFixed(1)}x${heightMm.toFixed(1)}:b${whiteBorderMm.toFixed(1)}:${contourMask?.width ?? 0}x${contourMask?.height ?? 0}:${contourMask?.isTransparent ? 1 : 0}`;
  const cached = contourPolyCache.get(key);
  if (cached) return cached;

  if (!contourMask || contourMask.isTransparent === false) {
    const rectPoly: readonly Point2D[] = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const res = [rectPoly];
    contourPolyCache.set(key, res);
    return res;
  }

  const targetW = Math.min(96, Math.max(24, Math.round(widthMm * 1.5)));
  const targetH = Math.min(96, Math.max(24, Math.round(heightMm * 1.5)));
  const mapping = computeBorderMapping(widthMm, heightMm, whiteBorderMm, targetW, targetH);
  const gridBorderPx =
    mapping.whiteBorderMm > 0.05
      ? (mapping.whiteBorderMm / Math.max(1, widthMm)) * targetW
      : 0;

  const built = buildCompactContourGrid(
    contourMask.alpha,
    contourMask.width,
    contourMask.height,
    targetW,
    targetH,
    gridBorderPx,
  );

  if (contourPolyCache.size > 300) {
    contourPolyCache.clear();
  }
  contourPolyCache.set(key, built.polygons);
  return built.polygons;
}

/**
 * Builds & caches an HTMLCanvasElement with smooth distance-transform white border
 * for fast main-thread SheetCanvas & Cutout preview drawing.
 */
export function getBorderedStickerCanvas(
  cacheKey: string,
  blob: Blob,
  img: HTMLImageElement,
  widthMm: number,
  heightMm: number,
  whiteBorderMm: number,
  maxOutEdgePx: number = 1400,
): HTMLCanvasElement | null {
  if (whiteBorderMm <= 0.05 || typeof document === 'undefined') {
    return null;
  }
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return null;
  }

  const outCap = Math.max(360, Math.round(maxOutEdgePx));
  const fullKey = `${cacheKey}:b${whiteBorderMm.toFixed(1)}:${widthMm.toFixed(0)}x${heightMm.toFixed(0)}:e${outCap}`;
  const existing = borderedCanvasCache.get(fullKey);
  if (existing && existing.blob === blob) {
    return existing.canvas;
  }

  const outScale = Math.min(1, outCap / Math.max(img.naturalWidth, img.naturalHeight));
  const targetW = Math.max(8, Math.round(img.naturalWidth * outScale));
  const targetH = Math.max(8, Math.round(img.naturalHeight * outScale));

  // Compute distance-transform border silhouette at up to 480px for speed,
  // then overlay full-res crisp artwork inside the inset
  const maxEdtEdge = 480;
  const edtScale = Math.min(1, maxEdtEdge / Math.max(targetW, targetH));
  const edtW = Math.max(8, Math.round(targetW * edtScale));
  const edtH = Math.max(8, Math.round(targetH * edtScale));

  const tmp = document.createElement('canvas');
  tmp.width = edtW;
  tmp.height = edtH;
  const tmpCtx = tmp.getContext('2d');
  if (!tmpCtx) return null;
  tmpCtx.clearRect(0, 0, edtW, edtH);
  tmpCtx.imageSmoothingEnabled = true;
  tmpCtx.imageSmoothingQuality = 'high';
  tmpCtx.drawImage(img, 0, 0, edtW, edtH);
  const srcData = tmpCtx.getImageData(0, 0, edtW, edtH);

  const mapping = computeBorderMapping(widthMm, heightMm, whiteBorderMm, edtW, edtH);
  const bordered = renderWhiteBorderRgba(srcData.data, edtW, edtH, mapping.borderPx);

  const edtCanvas = document.createElement('canvas');
  edtCanvas.width = bordered.width;
  edtCanvas.height = bordered.height;
  const edtCtx = edtCanvas.getContext('2d');
  if (!edtCtx) return null;
  edtCtx.putImageData(
    new ImageData(new Uint8ClampedArray(bordered.rgba), bordered.width, bordered.height),
    0,
    0,
  );

  let finalCanvas = edtCanvas;
  if (edtScale < 0.99) {
    const outW = Math.max(targetW, Math.round((bordered.width / edtW) * targetW));
    const outH = Math.max(targetH, Math.round((bordered.height / edtH) * targetH));
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = outW;
    fullCanvas.height = outH;
    const fullCtx = fullCanvas.getContext('2d');
    if (fullCtx) {
      fullCtx.clearRect(0, 0, outW, outH);
      fullCtx.imageSmoothingEnabled = true;
      fullCtx.imageSmoothingQuality = 'high';
      fullCtx.drawImage(edtCanvas, 0, 0, outW, outH);

      const insetX = (bordered.padX / bordered.width) * outW;
      const insetY = (bordered.padY / bordered.height) * outH;
      const insetW = (edtW / bordered.width) * outW;
      const insetH = (edtH / bordered.height) * outH;
      fullCtx.drawImage(img, insetX, insetY, insetW, insetH);
      finalCanvas = fullCanvas;
    }
  }

  if (borderedCanvasCache.size > 120) {
    borderedCanvasCache.clear();
  }
  borderedCanvasCache.set(fullKey, { blob, canvas: finalCanvas });
  return finalCanvas;
}

export function invalidateStickerRenderCaches(): void {
  borderedCanvasCache.clear();
  contourPolyCache.clear();
}

