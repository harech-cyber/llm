import type { SheetStickerPlacement } from '../db/models';
import {
  CALIBRATION_RULER_MM,
  CALIBRATION_TEST_SQUARES,
  buildStickerRenderSpecKey,
} from '../utils/printExport';
import type { Point2D } from '../utils/sheetGeometry';
import { computeBorderMapping, renderWhiteBorderRgba } from '../utils/stickerContour';

export type ExportWorkerRequest =
  | {
      readonly type: 'render-sticker-png';
      readonly requestId: string;
      readonly blob: Blob;
      readonly targetWidthPx: number;
      readonly targetHeightPx: number;
      readonly widthMm?: number;
      readonly heightMm?: number;
      readonly whiteBorderMm?: number;
    }
  | {
      readonly type: 'render-page-png';
      readonly requestId: string;
      readonly pageWidthMm: number;
      readonly pageHeightMm: number;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly cutGuides?: boolean;
      readonly transparentBackground?: boolean;
      readonly placements: readonly SheetStickerPlacement[];
      readonly sourceBlobs: readonly { readonly inboxId: string; readonly blob: Blob }[];
      readonly defaultWhiteBorderByInboxId?: Readonly<Record<string, number>>;
      readonly cutPolygonsByPlacementId?: Readonly<
        Record<string, readonly (readonly Point2D[])[]>
      >;
    }
  | {
      readonly type: 'render-calibration-png';
      readonly requestId: string;
      readonly pageWidthMm: number;
      readonly pageHeightMm: number;
      readonly marginMm: number;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly titleText: string;
      readonly subtitleText: string;
    };

export type ExportWorkerResponse =
  | {
      readonly type: 'sticker-png-done';
      readonly requestId: string;
      readonly pngBytes: ArrayBuffer;
    }
  | {
      readonly type: 'blob-done';
      readonly requestId: string;
      readonly blob: Blob;
    }
  | {
      readonly type: 'error';
      readonly requestId: string;
      readonly message: string;
    };

function renderBorderedOffscreenCanvas(
  bitmap: ImageBitmap,
  targetWidthPx: number,
  targetHeightPx: number,
  widthMm: number,
  heightMm: number,
  whiteBorderMm: number,
): OffscreenCanvas {
  const outCanvas = new OffscreenCanvas(targetWidthPx, targetHeightPx);
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('Could not initialize 2D context for sticker export');
  }
  outCtx.clearRect(0, 0, targetWidthPx, targetHeightPx);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  if (whiteBorderMm <= 0.05) {
    outCtx.drawImage(bitmap, 0, 0, targetWidthPx, targetHeightPx);
    return outCanvas;
  }

  // Cap EDT pass to <= 512px for instant export even at 1200 DPI,
  // then overlay full-res bitmap crisp inside the padded box
  const maxEdtEdge = 512;
  const edtScale = Math.min(1, maxEdtEdge / Math.max(1, targetWidthPx, targetHeightPx));
  const srcW = Math.max(16, Math.round(targetWidthPx * edtScale));
  const srcH = Math.max(16, Math.round(targetHeightPx * edtScale));

  const tmpCanvas = new OffscreenCanvas(srcW, srcH);
  const tmpCtx = tmpCanvas.getContext('2d');
  if (!tmpCtx) {
    outCtx.drawImage(bitmap, 0, 0, targetWidthPx, targetHeightPx);
    return outCanvas;
  }
  tmpCtx.clearRect(0, 0, srcW, srcH);
  tmpCtx.imageSmoothingEnabled = true;
  tmpCtx.imageSmoothingQuality = 'high';
  tmpCtx.drawImage(bitmap, 0, 0, srcW, srcH);
  const srcData = tmpCtx.getImageData(0, 0, srcW, srcH);

  const mapping = computeBorderMapping(widthMm, heightMm, whiteBorderMm, srcW, srcH);
  const bordered = renderWhiteBorderRgba(srcData.data, srcW, srcH, mapping.borderPx);

  const edtCanvas = new OffscreenCanvas(bordered.width, bordered.height);
  const edtCtx = edtCanvas.getContext('2d');
  if (!edtCtx) {
    outCtx.drawImage(bitmap, 0, 0, targetWidthPx, targetHeightPx);
    return outCanvas;
  }
  edtCtx.putImageData(
    new ImageData(new Uint8ClampedArray(bordered.rgba), bordered.width, bordered.height),
    0,
    0,
  );

  // Draw smooth white border + artwork stretched into exact output dimensions
  outCtx.drawImage(edtCanvas, 0, 0, targetWidthPx, targetHeightPx);

  // If output is higher-res than EDT buffer, draw full-resolution bitmap sharply inside inset
  if (edtScale < 0.99) {
    const insetX = (bordered.padX / bordered.width) * targetWidthPx;
    const insetY = (bordered.padY / bordered.height) * targetHeightPx;
    const insetW = (srcW / bordered.width) * targetWidthPx;
    const insetH = (srcH / bordered.height) * targetHeightPx;
    outCtx.drawImage(bitmap, insetX, insetY, insetW, insetH);
  }

  return outCanvas;
}

async function handleRenderStickerPng(
  req: Extract<ExportWorkerRequest, { type: 'render-sticker-png' }>,
): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(req.blob, { imageOrientation: 'from-image' });
  try {
    const canvas = renderBorderedOffscreenCanvas(
      bitmap,
      req.targetWidthPx,
      req.targetHeightPx,
      req.widthMm ?? Math.max(10, req.targetWidthPx / 12),
      req.heightMm ?? Math.max(10, req.targetHeightPx / 12),
      req.whiteBorderMm ?? 0,
    );
    const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
    return await pngBlob.arrayBuffer();
  } finally {
    bitmap.close();
  }
}

async function handleRenderPagePng(
  req: Extract<ExportWorkerRequest, { type: 'render-page-png' }>,
): Promise<Blob> {
  const bitmaps = new Map<string, ImageBitmap>();
  const borderedCache = new Map<string, OffscreenCanvas>();
  try {
    for (const entry of req.sourceBlobs) {
      const bmp = await createImageBitmap(entry.blob, { imageOrientation: 'from-image' });
      bitmaps.set(entry.inboxId, bmp);
    }

    const canvas = new OffscreenCanvas(req.widthPx, req.heightPx);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D context for page export');
    }

    if (req.transparentBackground) {
      ctx.clearRect(0, 0, req.widthPx, req.heightPx);
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, req.widthPx, req.heightPx);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const pxPerMmX = req.widthPx / req.pageWidthMm;
    const pxPerMmY = req.heightPx / req.pageHeightMm;
    const pxPerMm = (pxPerMmX + pxPerMmY) * 0.5;
    const showCutGuides = req.cutGuides !== false;

    for (const p of req.placements) {
      const bmp = bitmaps.get(p.inboxId);
      if (!bmp) continue;

      const cx = (p.xMm + p.widthMm / 2) * pxPerMmX;
      const cy = (p.yMm + p.heightMm / 2) * pxPerMmY;
      const wPx = Math.max(1, Math.round(p.widthMm * pxPerMmX));
      const hPx = Math.max(1, Math.round(p.heightMm * pxPerMmY));
      const rad = (p.rotationDeg * Math.PI) / 180;
      const whiteBorderMm =
        p.whiteBorderMm ?? req.defaultWhiteBorderByInboxId?.[p.inboxId] ?? 0;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rad);

      if (whiteBorderMm > 0.05) {
        const cacheKey = `${buildStickerRenderSpecKey(p.inboxId, whiteBorderMm)}:${wPx}x${hPx}`;
        let cached = borderedCache.get(cacheKey);
        if (!cached) {
          cached = renderBorderedOffscreenCanvas(
            bmp,
            wPx,
            hPx,
            p.widthMm,
            p.heightMm,
            whiteBorderMm,
          );
          borderedCache.set(cacheKey, cached);
        }
        ctx.drawImage(cached, -wPx / 2, -hPx / 2, wPx, hPx);
      } else {
        ctx.drawImage(bmp, -wPx / 2, -hPx / 2, wPx, hPx);
      }

      if (showCutGuides) {
        const polygons = req.cutPolygonsByPlacementId?.[p.id];
        ctx.save();
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.78)';
        ctx.lineWidth = Math.max(1, 0.2 * pxPerMm);
        ctx.setLineDash([Math.max(3, 1.4 * pxPerMm), Math.max(2, 1.1 * pxPerMm)]);
        if (polygons && polygons.length > 0) {
          for (const poly of polygons) {
            if (poly.length < 3) continue;
            ctx.beginPath();
            for (let i = 0; i < poly.length; i += 1) {
              const px = (poly[i].x - 0.5) * wPx;
              const py = (poly[i].y - 0.5) * hPx;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.stroke();
          }
        } else {
          ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
        }
        ctx.restore();
      }

      ctx.restore();
    }

    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    for (const bmp of bitmaps.values()) {
      bmp.close();
    }
  }
}

async function handleRenderCalibrationPng(
  req: Extract<ExportWorkerRequest, { type: 'render-calibration-png' }>,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(req.widthPx, req.heightPx);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D context for calibration export');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, req.widthPx, req.heightPx);

  const pxPerMm = req.widthPx / req.pageWidthMm;
  const mm = (v: number) => v * pxPerMm;

  const startX = Math.max(12, req.marginMm + 10);
  let cursorY = Math.max(16, req.marginMm + 14);

  // Corner margin crop marks
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = Math.max(1, mm(0.25));
  const m = req.marginMm;
  if (m > 0) {
    ctx.setLineDash([mm(2), mm(2)]);
    ctx.strokeRect(mm(m), mm(m), mm(req.pageWidthMm - m * 2), mm(req.pageHeightMm - m * 2));
    ctx.setLineDash([]);
  }

  // Title & instruction text
  ctx.fillStyle = '#111827';
  ctx.textAlign = 'left';
  ctx.direction = 'ltr';
  ctx.textBaseline = 'top';
  ctx.font = `700 ${Math.round(mm(5.5))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(req.titleText, mm(startX), mm(cursorY));
  cursorY += 9;

  ctx.fillStyle = '#475569';
  ctx.font = `500 ${Math.round(mm(3.4))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(req.subtitleText, mm(startX), mm(cursorY));
  cursorY += 14;

  // 10 cm (100 mm) precision ruler
  ctx.fillStyle = '#0D9488';
  ctx.font = `700 ${Math.round(mm(3.6))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('10 cm / 100 mm Calibration Ruler', mm(startX), mm(cursorY));
  cursorY += 8;

  const rulerY = cursorY;
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = Math.max(1, mm(0.35));
  ctx.beginPath();
  ctx.moveTo(mm(startX), mm(rulerY));
  ctx.lineTo(mm(startX + CALIBRATION_RULER_MM), mm(rulerY));
  ctx.stroke();

  ctx.fillStyle = '#111827';
  ctx.font = `600 ${Math.round(mm(2.8))}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';

  for (let i = 0; i <= CALIBRATION_RULER_MM; i += 1) {
    const tickX = mm(startX + i);
    const isCm = i % 10 === 0;
    const isHalf = i % 5 === 0;
    const tickLen = isCm ? 8 : isHalf ? 5.5 : 3;
    ctx.strokeStyle = isCm ? '#0D9488' : '#111827';
    ctx.lineWidth = Math.max(1, mm(isCm ? 0.45 : 0.25));
    ctx.beginPath();
    ctx.moveTo(tickX, mm(rulerY));
    ctx.lineTo(tickX, mm(rulerY + tickLen));
    ctx.stroke();
    if (isCm) {
      ctx.fillText(`${i / 10}`, tickX, mm(rulerY + 9.5));
    }
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = '#475569';
  ctx.font = `500 ${Math.round(mm(2.8))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('cm', mm(startX + CALIBRATION_RULER_MM + 4), mm(rulerY + 9.5));

  cursorY = rulerY + 26;

  // Test squares (10mm, 20mm, 50mm)
  ctx.fillStyle = '#0D9488';
  ctx.font = `700 ${Math.round(mm(3.6))}px system-ui, -apple-system, sans-serif`;
  ctx.fillText('Exact Physical Test Squares', mm(startX), mm(cursorY));
  cursorY += 8;

  let squareX = startX;
  for (const sq of CALIBRATION_TEST_SQUARES) {
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = Math.max(1, mm(0.35));
    ctx.strokeRect(mm(squareX), mm(cursorY), mm(sq.sizeMm), mm(sq.sizeMm));

    // Center crosshair
    const cx = squareX + sq.sizeMm / 2;
    const cy = cursorY + sq.sizeMm / 2;
    ctx.strokeStyle = 'rgba(13, 148, 136, 0.7)';
    ctx.lineWidth = Math.max(1, mm(0.25));
    ctx.beginPath();
    ctx.moveTo(mm(cx - 2), mm(cy));
    ctx.lineTo(mm(cx + 2), mm(cy));
    ctx.moveTo(mm(cx), mm(cy - 2));
    ctx.lineTo(mm(cx), mm(cy + 2));
    ctx.stroke();

    ctx.fillStyle = '#111827';
    ctx.font = `600 ${Math.round(mm(3))}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(sq.label, mm(squareX), mm(cursorY + sq.sizeMm + 3));

    squareX += sq.sizeMm + 14;
  }

  return await canvas.convertToBlob({ type: 'image/png' });
}

self.addEventListener('message', async (event: MessageEvent<ExportWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'render-sticker-png') {
      const pngBytes = await handleRenderStickerPng(req);
      const res: ExportWorkerResponse = {
        type: 'sticker-png-done',
        requestId: req.requestId,
        pngBytes,
      };
      self.postMessage(res, { transfer: [pngBytes] });
      return;
    }

    if (req.type === 'render-page-png') {
      const blob = await handleRenderPagePng(req);
      const res: ExportWorkerResponse = {
        type: 'blob-done',
        requestId: req.requestId,
        blob,
      };
      self.postMessage(res);
      return;
    }

    if (req.type === 'render-calibration-png') {
      const blob = await handleRenderCalibrationPng(req);
      const res: ExportWorkerResponse = {
        type: 'blob-done',
        requestId: req.requestId,
        blob,
      };
      self.postMessage(res);
    }
  } catch (err) {
    const res: ExportWorkerResponse = {
      type: 'error',
      requestId: req.requestId,
      message: err instanceof Error ? err.message : 'Export rendering failed',
    };
    self.postMessage(res);
  }
});
