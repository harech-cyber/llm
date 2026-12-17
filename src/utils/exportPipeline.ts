import type { InboxRecord, SheetPageRecord, StickerRecord } from '../db/models';
import type {
  ExportWorkerRequest,
  ExportWorkerResponse,
} from '../workers/exportRender.worker';
import type { ContourMaskInput } from './contourPacker';
import { detectIsPhoneClient } from './cutoutMask';
import {
  CALIBRATION_RULER_MM,
  CALIBRATION_TEST_SQUARES,
  buildStickerRenderSpecKey,
  collectDistinctStickerSpecs,
  computeJsPdfPlacementArgs,
  computeSafePageCanvasSize,
  resolveFullResPrintBlob,
  type ExportDpi,
  type ExportFormat,
} from './printExport';
import { getPageDimensionsMm, type Point2D } from './sheetGeometry';
import { computeBorderMapping, renderWhiteBorderRgba } from './stickerContour';
import {
  extractContourMaskFromBlob,
  getBorderedStickerCanvas,
  getContourPolygonsCached,
  resolveDefaultWhiteBorderMm,
} from './stickerRenderCache';

export interface ExportResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly format: ExportFormat;
}

let exportWorker: Worker | null = null;
let exportReqCounter = 0;

interface PendingWorkerTask {
  readonly resolve: (res: ExportWorkerResponse) => void;
  readonly reject: (err: Error) => void;
}

const pendingTasks = new Map<string, PendingWorkerTask>();

function getExportWorker(): Worker {
  if (!exportWorker) {
    exportWorker = new Worker(new URL('../workers/exportRender.worker.ts', import.meta.url), {
      type: 'module',
    });

    exportWorker.addEventListener('message', (event: MessageEvent<ExportWorkerResponse>) => {
      const data = event.data;
      const job = pendingTasks.get(data.requestId);
      if (!job) return;
      pendingTasks.delete(data.requestId);
      if (data.type === 'error') {
        job.reject(new Error(data.message));
      } else {
        job.resolve(data);
      }
    });

    exportWorker.addEventListener('error', (err) => {
      const msg = err.message || 'Export render worker failed';
      for (const [id, job] of pendingTasks.entries()) {
        pendingTasks.delete(id);
        job.reject(new Error(msg));
      }
      exportWorker?.terminate();
      exportWorker = null;
    });
  }
  return exportWorker;
}

function runWorkerRequest(req: ExportWorkerRequest): Promise<ExportWorkerResponse> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return Promise.reject(new Error('OffscreenCanvas worker is unavailable'));
  }
  const worker = getExportWorker();
  return new Promise<ExportWorkerResponse>((resolve, reject) => {
    pendingTasks.set(req.requestId, { resolve, reject });
    try {
      worker.postMessage(req);
    } catch (err) {
      pendingTasks.delete(req.requestId);
      reject(err instanceof Error ? err : new Error('Failed to start export task'));
    }
  });
}

function nextReqId(prefix: string): string {
  exportReqCounter += 1;
  return `${prefix}-${Date.now()}-${exportReqCounter}`;
}

async function renderStickerPngOnMainFallback(
  blob: Blob,
  targetWidthPx: number,
  targetHeightPx: number,
  widthMm: number,
  heightMm: number,
  whiteBorderMm: number,
): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = targetWidthPx;
    canvas.height = targetHeightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (whiteBorderMm > 0.05) {
      const maxEdtEdge = 512;
      const edtScale = Math.min(1, maxEdtEdge / Math.max(1, targetWidthPx, targetHeightPx));
      const srcW = Math.max(16, Math.round(targetWidthPx * edtScale));
      const srcH = Math.max(16, Math.round(targetHeightPx * edtScale));
      const tmp = document.createElement('canvas');
      tmp.width = srcW;
      tmp.height = srcH;
      const tmpCtx = tmp.getContext('2d');
      if (tmpCtx) {
        tmpCtx.drawImage(bitmap, 0, 0, srcW, srcH);
        const srcData = tmpCtx.getImageData(0, 0, srcW, srcH);
        const mapping = computeBorderMapping(widthMm, heightMm, whiteBorderMm, srcW, srcH);
        const bordered = renderWhiteBorderRgba(srcData.data, srcW, srcH, mapping.borderPx);
        const edtCanvas = document.createElement('canvas');
        edtCanvas.width = bordered.width;
        edtCanvas.height = bordered.height;
        const edtCtx = edtCanvas.getContext('2d');
        if (edtCtx) {
          edtCtx.putImageData(
            new ImageData(new Uint8ClampedArray(bordered.rgba), bordered.width, bordered.height),
            0,
            0,
          );
          ctx.drawImage(edtCanvas, 0, 0, targetWidthPx, targetHeightPx);
          if (edtScale < 0.99) {
            const insetX = (bordered.padX / bordered.width) * targetWidthPx;
            const insetY = (bordered.padY / bordered.height) * targetHeightPx;
            const insetW = (srcW / bordered.width) * targetWidthPx;
            const insetH = (srcH / bordered.height) * targetHeightPx;
            ctx.drawImage(bitmap, insetX, insetY, insetW, insetH);
          }
        } else {
          ctx.drawImage(bitmap, 0, 0, targetWidthPx, targetHeightPx);
        }
      } else {
        ctx.drawImage(bitmap, 0, 0, targetWidthPx, targetHeightPx);
      }
    } else {
      ctx.drawImage(bitmap, 0, 0, targetWidthPx, targetHeightPx);
    }

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png');
    });
    return new Uint8Array(await pngBlob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

async function renderStickerPngBytes(
  blob: Blob,
  targetWidthPx: number,
  targetHeightPx: number,
  widthMm: number,
  heightMm: number,
  whiteBorderMm: number,
): Promise<Uint8Array> {
  try {
    const res = await runWorkerRequest({
      type: 'render-sticker-png',
      requestId: nextReqId('stk'),
      blob,
      targetWidthPx,
      targetHeightPx,
      widthMm,
      heightMm,
      whiteBorderMm,
    });
    if (res.type === 'sticker-png-done') {
      return new Uint8Array(res.pngBytes);
    }
  } catch {
    // Fallback cleanly to main thread canvas if OffscreenCanvas is unsupported
  }
  return renderStickerPngOnMainFallback(
    blob,
    targetWidthPx,
    targetHeightPx,
    widthMm,
    heightMm,
    whiteBorderMm,
  );
}

async function collectMasksForPrintSheets(
  sheets: readonly SheetPageRecord[],
  inboxMap: Map<string, InboxRecord>,
  stickerMap: Map<string, StickerRecord>,
): Promise<Map<string, ContourMaskInput>> {
  const uniqueIds = new Set<string>();
  for (const sheet of sheets) {
    for (const p of sheet.placements) {
      uniqueIds.add(p.inboxId);
    }
  }
  const masks = new Map<string, ContourMaskInput>();
  await Promise.all(
    Array.from(uniqueIds).map(async (id) => {
      const blob = resolveFullResPrintBlob(inboxMap.get(id), stickerMap.get(id));
      if (!blob) return;
      try {
        const mask = await extractContourMaskFromBlob(blob, 140);
        masks.set(id, mask);
      } catch {
        // Ignore mask decode failures cleanly
      }
    }),
  );
  return masks;
}

function buildDefaultBorderMap(
  sheets: readonly SheetPageRecord[],
  inboxMap: Map<string, InboxRecord>,
  stickerMap: Map<string, StickerRecord>,
): Map<string, number> {
  const defaults = new Map<string, number>();
  for (const sheet of sheets) {
    for (const p of sheet.placements) {
      if (!defaults.has(p.inboxId)) {
        defaults.set(
          p.inboxId,
          resolveDefaultWhiteBorderMm(inboxMap.get(p.inboxId), stickerMap.get(p.inboxId)),
        );
      }
    }
  }
  return defaults;
}

async function renderSheetPngBlob(params: {
  readonly sheet: SheetPageRecord;
  readonly dpi: ExportDpi;
  readonly inboxMap: Map<string, InboxRecord>;
  readonly stickerMap: Map<string, StickerRecord>;
  readonly isPhone: boolean;
  readonly transparentBackground?: boolean;
}): Promise<Blob> {
  const { sheet, dpi, inboxMap, stickerMap, isPhone, transparentBackground = false } = params;
  const pageDims = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
  const safeSize = computeSafePageCanvasSize(pageDims.widthMm, pageDims.heightMm, dpi, isPhone);

  const distinctIds = new Set(sheet.placements.map((p) => p.inboxId));
  const sourceBlobs: Array<{ inboxId: string; blob: Blob }> = [];
  for (const id of distinctIds) {
    const blob = resolveFullResPrintBlob(inboxMap.get(id), stickerMap.get(id));
    if (blob) {
      sourceBlobs.push({ inboxId: id, blob });
    }
  }

  const defaultBorders = buildDefaultBorderMap([sheet], inboxMap, stickerMap);
  const defaultWhiteBorderByInboxId: Record<string, number> = {};
  for (const [id, borderMm] of defaultBorders.entries()) {
    defaultWhiteBorderByInboxId[id] = borderMm;
  }

  const showCutGuides = sheet.cutGuides !== false;
  const cutPolygonsByPlacementId: Record<string, readonly (readonly Point2D[])[]> = {};
  if (showCutGuides && sheet.placements.length > 0) {
    const masks = await collectMasksForPrintSheets([sheet], inboxMap, stickerMap);
    for (const p of sheet.placements) {
      const borderMm = p.whiteBorderMm ?? defaultWhiteBorderByInboxId[p.inboxId] ?? 0;
      cutPolygonsByPlacementId[p.id] = getContourPolygonsCached(
        p.inboxId,
        masks.get(p.inboxId),
        p.widthMm,
        p.heightMm,
        borderMm,
      );
    }
  }

  try {
    const res = await runWorkerRequest({
      type: 'render-page-png',
      requestId: nextReqId('page'),
      pageWidthMm: pageDims.widthMm,
      pageHeightMm: pageDims.heightMm,
      widthPx: safeSize.widthPx,
      heightPx: safeSize.heightPx,
      cutGuides: showCutGuides,
      transparentBackground,
      placements: sheet.placements,
      sourceBlobs,
      defaultWhiteBorderByInboxId,
      cutPolygonsByPlacementId,
    });
    if (res.type === 'blob-done') {
      return res.blob;
    }
  } catch {
    // Main-thread fallback below
  }

  const bitmaps = new Map<string, ImageBitmap>();
  const images = new Map<string, HTMLImageElement>();
  try {
    for (const entry of sourceBlobs) {
      const bmp = await createImageBitmap(entry.blob, { imageOrientation: 'from-image' });
      bitmaps.set(entry.inboxId, bmp);
    }
    const canvas = document.createElement('canvas');
    canvas.width = safeSize.widthPx;
    canvas.height = safeSize.heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize export canvas');
    if (transparentBackground) {
      ctx.clearRect(0, 0, safeSize.widthPx, safeSize.heightPx);
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, safeSize.widthPx, safeSize.heightPx);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const pxPerMmX = safeSize.widthPx / pageDims.widthMm;
    const pxPerMmY = safeSize.heightPx / pageDims.heightMm;
    const pxPerMm = (pxPerMmX + pxPerMmY) * 0.5;

    for (const p of sheet.placements) {
      const bmp = bitmaps.get(p.inboxId);
      if (!bmp) continue;
      const cx = (p.xMm + p.widthMm / 2) * pxPerMmX;
      const cy = (p.yMm + p.heightMm / 2) * pxPerMmY;
      const wPx = p.widthMm * pxPerMmX;
      const hPx = p.heightMm * pxPerMmY;
      const rad = (p.rotationDeg * Math.PI) / 180;
      const borderMm = p.whiteBorderMm ?? defaultWhiteBorderByInboxId[p.inboxId] ?? 0;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rad);

      if (borderMm > 0.05) {
        const entry = sourceBlobs.find((e) => e.inboxId === p.inboxId);
        let img = images.get(p.inboxId);
        if (!img && entry) {
          const url = URL.createObjectURL(entry.blob);
          img = await new Promise<HTMLImageElement>((res, rej) => {
            const el = new Image();
            el.onload = () => res(el);
            el.onerror = () => rej(new Error('Image load failed'));
            el.src = url;
          });
          URL.revokeObjectURL(url);
          images.set(p.inboxId, img);
        }
        const bordered =
          img && entry
            ? getBorderedStickerCanvas(
                p.inboxId,
                entry.blob,
                img,
                p.widthMm,
                p.heightMm,
                borderMm,
              )
            : null;
        if (bordered) {
          ctx.drawImage(bordered, -wPx / 2, -hPx / 2, wPx, hPx);
        } else {
          ctx.drawImage(bmp, -wPx / 2, -hPx / 2, wPx, hPx);
        }
      } else {
        ctx.drawImage(bmp, -wPx / 2, -hPx / 2, wPx, hPx);
      }

      if (showCutGuides) {
        const polygons = cutPolygonsByPlacementId[p.id];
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

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
    });
  } finally {
    for (const bmp of bitmaps.values()) {
      bmp.close();
    }
  }
}

export async function generateMultiPagePdfExport(params: {
  readonly sheets: readonly SheetPageRecord[];
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
  readonly dpi: ExportDpi;
  readonly onProgress?: (pct: number) => void;
}): Promise<ExportResult> {
  const { sheets, inboxItems, stickers, dpi, onProgress } = params;
  if (sheets.length === 0) {
    throw new Error('No sheets available to export');
  }

  onProgress?.(5);
  const { jsPDF } = await import('jspdf');
  onProgress?.(12);

  const inboxMap = new Map(inboxItems.map((i) => [i.id, i]));
  const stickerMap = new Map(stickers.map((s) => [s.inboxId, s]));
  const defaultBorders = buildDefaultBorderMap(sheets, inboxMap, stickerMap);
  const masks = await collectMasksForPrintSheets(sheets, inboxMap, stickerMap);
  onProgress?.(20);

  // Render each distinct (inboxId, whiteBorderMm) ONCE at the chosen DPI and reuse via jsPDF alias
  const distinctSpecs = collectDistinctStickerSpecs(sheets, dpi, defaultBorders);
  const renderedAssets = new Map<string, { pngBytes: Uint8Array; alias: string }>();

  for (let i = 0; i < distinctSpecs.length; i += 1) {
    const spec = distinctSpecs[i];
    const sourceBlob = resolveFullResPrintBlob(
      inboxMap.get(spec.inboxId),
      stickerMap.get(spec.inboxId),
    );
    if (sourceBlob) {
      const pngBytes = await renderStickerPngBytes(
        sourceBlob,
        spec.targetWidthPx,
        spec.targetHeightPx,
        spec.maxWidthMm,
        spec.maxHeightMm,
        spec.whiteBorderMm,
      );
      renderedAssets.set(spec.specKey, { pngBytes, alias: spec.alias });
    }
    const progress = 20 + Math.round(((i + 1) / Math.max(1, distinctSpecs.length)) * 60);
    onProgress?.(progress);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  const firstSheet = sheets[0];
  const firstDims = getPageDimensionsMm(firstSheet.paperSize, firstSheet.orientation);
  const doc = new jsPDF({
    orientation: firstSheet.orientation,
    unit: 'mm',
    format: [firstDims.widthMm, firstDims.heightMm],
    compress: true,
  });

  const setDash = (pattern: number[], phase: number) => {
    const pdfDoc = doc as unknown as {
      setLineDashPattern?: (dashArray: number[], dashPhase: number) => void;
    };
    if (typeof pdfDoc.setLineDashPattern === 'function') {
      pdfDoc.setLineDashPattern(pattern, phase);
    }
  };

  for (let pageIdx = 0; pageIdx < sheets.length; pageIdx += 1) {
    const sheet = sheets[pageIdx];
    const dims = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
    if (pageIdx > 0) {
      doc.addPage([dims.widthMm, dims.heightMm], sheet.orientation);
    }

    const showCutGuides = sheet.cutGuides !== false;

    for (const p of sheet.placements) {
      const borderMm = p.whiteBorderMm ?? defaultBorders.get(p.inboxId) ?? 0;
      const specKey = buildStickerRenderSpecKey(p.inboxId, borderMm);
      const asset = renderedAssets.get(specKey);
      if (!asset) continue;
      const coords = computeJsPdfPlacementArgs(p);
      doc.addImage(
        asset.pngBytes,
        'PNG',
        coords.xArgMm,
        coords.yArgMm,
        coords.widthMm,
        coords.heightMm,
        asset.alias,
        'FAST',
        coords.pdfRotationDeg,
      );

      if (showCutGuides) {
        const polygons = getContourPolygonsCached(
          p.inboxId,
          masks.get(p.inboxId),
          p.widthMm,
          p.heightMm,
          borderMm,
        );
        const cx = p.xMm + p.widthMm / 2;
        const cy = p.yMm + p.heightMm / 2;
        const rad = (p.rotationDeg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);

        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.2);
        setDash([1.4, 1.1], 0);

        for (const poly of polygons) {
          if (poly.length < 3) continue;
          const worldPts = poly.map((pt) => {
            const lx = (pt.x - 0.5) * p.widthMm;
            const ly = (pt.y - 0.5) * p.heightMm;
            return {
              x: cx + lx * cos - ly * sin,
              y: cy + lx * sin + ly * cos,
            };
          });
          for (let k = 0; k < worldPts.length; k += 1) {
            const a = worldPts[k];
            const b = worldPts[(k + 1) % worldPts.length];
            doc.line(a.x, a.y, b.x, b.y);
          }
        }
        setDash([], 0);
      }
    }
  }

  onProgress?.(95);
  const pdfBlob = doc.output('blob');
  onProgress?.(100);

  return {
    blob: pdfBlob,
    filename: `stikers-sheets-${dpi}dpi.pdf`,
    format: 'pdf',
  };
}

export async function generateSinglePagePngExport(params: {
  readonly sheet: SheetPageRecord;
  readonly pageNumber: number;
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
  readonly dpi: ExportDpi;
  readonly transparentBackground?: boolean;
  readonly onProgress?: (pct: number) => void;
}): Promise<ExportResult> {
  const {
    sheet,
    pageNumber,
    inboxItems,
    stickers,
    dpi,
    transparentBackground = false,
    onProgress,
  } = params;
  onProgress?.(15);
  const inboxMap = new Map(inboxItems.map((i) => [i.id, i]));
  const stickerMap = new Map(stickers.map((s) => [s.inboxId, s]));
  const isPhone = detectIsPhoneClient();

  const blob = await renderSheetPngBlob({
    sheet,
    dpi,
    inboxMap,
    stickerMap,
    isPhone,
    transparentBackground,
  });
  onProgress?.(100);

  return {
    blob,
    filename: `stikers-page-${pageNumber}-${transparentBackground ? 'transparent-' : ''}${dpi}dpi.png`,
    format: 'png-page',
  };
}

export async function generateZipAllPagesExport(params: {
  readonly sheets: readonly SheetPageRecord[];
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
  readonly dpi: ExportDpi;
  readonly transparentBackground?: boolean;
  readonly onProgress?: (pct: number) => void;
}): Promise<ExportResult> {
  const { sheets, inboxItems, stickers, dpi, transparentBackground = false, onProgress } = params;
  if (sheets.length === 0) {
    throw new Error('No sheets available to export');
  }

  onProgress?.(10);
  const JSZipModule = await import('jszip');
  const JSZip = JSZipModule.default;
  const zip = new JSZip();

  const inboxMap = new Map(inboxItems.map((i) => [i.id, i]));
  const stickerMap = new Map(stickers.map((s) => [s.inboxId, s]));
  const isPhone = detectIsPhoneClient();

  for (let i = 0; i < sheets.length; i += 1) {
    const sheet = sheets[i];
    const pageBlob = await renderSheetPngBlob({
      sheet,
      dpi,
      inboxMap,
      stickerMap,
      isPhone,
      transparentBackground,
    });
    zip.file(
      `sheet-${i + 1}-${transparentBackground ? 'transparent-' : ''}${dpi}dpi.png`,
      pageBlob,
    );
    onProgress?.(15 + Math.round(((i + 1) / sheets.length) * 70));
  }

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });
  onProgress?.(100);

  return {
    blob: zipBlob,
    filename: `stikers-all-pages-${transparentBackground ? 'transparent-' : ''}${dpi}dpi.zip`,
    format: 'zip-all',
  };
}

export async function generateCalibrationExport(params: {
  readonly sheet: SheetPageRecord | undefined;
  readonly format: 'calibration-pdf' | 'calibration-png';
  readonly dpi: ExportDpi;
  readonly titleText?: string;
  readonly subtitleText?: string;
}): Promise<ExportResult> {
  const paperSize = params.sheet?.paperSize ?? 'A4';
  const orientation = params.sheet?.orientation ?? 'portrait';
  const marginMm = params.sheet?.marginMm ?? 5;
  const pageDims = getPageDimensionsMm(paperSize, orientation);
  const titleText = params.titleText ?? 'stikers - Printer Scale Calibration (100% Actual Size)';
  const subtitleText =
    params.subtitleText ??
    'Print at 100% / Actual Size (disable Fit-to-Page). Verify 10 cm ruler and test squares.';

  if (params.format === 'calibration-pdf') {
    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF({
      orientation,
      unit: 'mm',
      format: [pageDims.widthMm, pageDims.heightMm],
      compress: true,
    });

    if (marginMm > 0) {
      doc.setDrawColor(148, 163, 184);
      doc.setLineWidth(0.2);
      doc.rect(
        marginMm,
        marginMm,
        pageDims.widthMm - marginMm * 2,
        pageDims.heightMm - marginMm * 2,
      );
    }

    const startX = Math.max(12, marginMm + 10);
    let cursorY = Math.max(16, marginMm + 14);

    doc.setTextColor(17, 24, 39);
    doc.setFontSize(14);
    doc.text(titleText, startX, cursorY);
    cursorY += 7;

    doc.setTextColor(71, 85, 105);
    doc.setFontSize(9.5);
    doc.text(subtitleText, startX, cursorY);
    cursorY += 13;

    // 10 cm (100 mm) vector ruler
    doc.setTextColor(13, 148, 136);
    doc.setFontSize(10.5);
    doc.text('10 cm / 100 mm Calibration Ruler', startX, cursorY);
    cursorY += 6;

    const rulerY = cursorY;
    doc.setDrawColor(17, 24, 39);
    doc.setLineWidth(0.35);
    doc.line(startX, rulerY, startX + CALIBRATION_RULER_MM, rulerY);

    doc.setTextColor(17, 24, 39);
    doc.setFontSize(8);
    for (let i = 0; i <= CALIBRATION_RULER_MM; i += 1) {
      const x = startX + i;
      const isCm = i % 10 === 0;
      const isHalf = i % 5 === 0;
      const len = isCm ? 8 : isHalf ? 5.5 : 3;
      if (isCm) {
        doc.setDrawColor(13, 148, 136);
        doc.setLineWidth(0.45);
      } else {
        doc.setDrawColor(17, 24, 39);
        doc.setLineWidth(0.2);
      }
      doc.line(x, rulerY, x, rulerY + len);
      if (isCm) {
        doc.text(`${i / 10}`, x, rulerY + 11.5, { align: 'center' });
      }
    }
    doc.setTextColor(71, 85, 105);
    doc.text('cm', startX + CALIBRATION_RULER_MM + 3.5, rulerY + 11.5);

    cursorY = rulerY + 26;

    // Exact test squares: 10mm, 20mm, 50mm
    doc.setTextColor(13, 148, 136);
    doc.setFontSize(10.5);
    doc.text('Exact Physical Test Squares', startX, cursorY);
    cursorY += 6;

    let sqX = startX;
    for (const sq of CALIBRATION_TEST_SQUARES) {
      doc.setDrawColor(17, 24, 39);
      doc.setLineWidth(0.35);
      doc.rect(sqX, cursorY, sq.sizeMm, sq.sizeMm);

      const cx = sqX + sq.sizeMm / 2;
      const cy = cursorY + sq.sizeMm / 2;
      doc.setDrawColor(13, 148, 136);
      doc.setLineWidth(0.25);
      doc.line(cx - 2, cy, cx + 2, cy);
      doc.line(cx, cy - 2, cx, cy + 2);

      doc.setTextColor(17, 24, 39);
      doc.setFontSize(8.5);
      doc.text(sq.label, sqX, cursorY + sq.sizeMm + 4.5);

      sqX += sq.sizeMm + 14;
    }

    return {
      blob: doc.output('blob'),
      filename: 'stikers-calibration-10cm.pdf',
      format: 'calibration-pdf',
    };
  }

  // Calibration PNG
  const isPhone = detectIsPhoneClient();
  const safeSize = computeSafePageCanvasSize(pageDims.widthMm, pageDims.heightMm, params.dpi, isPhone);
  try {
    const res = await runWorkerRequest({
      type: 'render-calibration-png',
      requestId: nextReqId('cal'),
      pageWidthMm: pageDims.widthMm,
      pageHeightMm: pageDims.heightMm,
      marginMm,
      widthPx: safeSize.widthPx,
      heightPx: safeSize.heightPx,
      titleText,
      subtitleText,
    });
    if (res.type === 'blob-done') {
      return {
        blob: res.blob,
        filename: `stikers-calibration-10cm-${params.dpi}dpi.png`,
        format: 'calibration-png',
      };
    }
  } catch {
    // Fallback to PDF-free simple main-thread canvas calibration
  }

  const canvas = document.createElement('canvas');
  canvas.width = safeSize.widthPx;
  canvas.height = safeSize.heightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not initialize calibration canvas');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, safeSize.widthPx, safeSize.heightPx);
  const pxPerMm = safeSize.widthPx / pageDims.widthMm;
  const startX = Math.max(12, marginMm + 10);
  const rulerY = Math.max(36, marginMm + 36);
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = Math.max(1, 0.35 * pxPerMm);
  ctx.beginPath();
  ctx.moveTo(startX * pxPerMm, rulerY * pxPerMm);
  ctx.lineTo((startX + CALIBRATION_RULER_MM) * pxPerMm, rulerY * pxPerMm);
  ctx.stroke();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Calibration PNG failed'))), 'image/png');
  });

  return {
    blob,
    filename: `stikers-calibration-10cm-${params.dpi}dpi.png`,
    format: 'calibration-png',
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function canSupportWebShare(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

export async function tryWebShareFile(
  blob: Blob,
  filename: string,
  title: string,
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return 'unsupported';
  }
  const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
  if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
    return 'unsupported';
  }
  try {
    await navigator.share({ title, files: [file] });
    return 'shared';
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return 'cancelled';
    }
    return 'unsupported';
  }
}
