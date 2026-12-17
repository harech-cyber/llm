import type { InboxRecord, SheetPageRecord, SheetStickerPlacement, StickerRecord } from '../db/models';
import { getPageDimensionsMm } from './sheetGeometry';

export type ExportDpi = 300 | 600 | 1200;
export type ExportFormat = 'pdf' | 'png-page' | 'zip-all' | 'calibration-pdf' | 'calibration-png';

export const EXPORT_DPI_OPTIONS: readonly ExportDpi[] = [300, 600, 1200];

export function mmToPrintPx(mm: number, dpi: number): number {
  return Math.round((mm / 25.4) * dpi);
}

export interface PdfPlacementCoords {
  readonly xArgMm: number;
  readonly yArgMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  /** Counter-clockwise rotation angle in PDF space (`-rotationDeg` from y-down canvas). */
  readonly pdfRotationDeg: number;
}

/**
 * Computes exact jsPDF `addImage(x, y, w, h, alias, comp, rotation)` arguments
 * so a sticker placed at `(xMm, yMm, widthMm, heightMm)` with clockwise screen
 * rotation `rotationDeg` around its center lands at exact physical millimetres.
 * Never mirrors coordinates.
 */
export function computeJsPdfPlacementArgs(
  placement: Pick<SheetStickerPlacement, 'xMm' | 'yMm' | 'widthMm' | 'heightMm' | 'rotationDeg'>,
): PdfPlacementCoords {
  const w = placement.widthMm;
  const h = placement.heightMm;
  const cx = placement.xMm + w / 2;
  const cy = placement.yMm + h / 2;

  const normDeg = ((placement.rotationDeg % 360) + 360) % 360;
  if (Math.abs(normDeg) < 1e-6) {
    return {
      xArgMm: placement.xMm,
      yArgMm: placement.yMm,
      widthMm: w,
      heightMm: h,
      pdfRotationDeg: 0,
    };
  }

  const theta = (normDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);

  // Local bottom-left corner (-w/2, +h/2) in screen y-down space rotated clockwise by theta
  const blX = cx + (-w / 2) * cos - (h / 2) * sin;
  const blY = cy + (-w / 2) * sin + (h / 2) * cos;

  // jsPDF translates to (xArgMm, yArgMm + h) then rotates CCW by pdfRotationDeg (= -normDeg)
  return {
    xArgMm: blX,
    yArgMm: blY - h,
    widthMm: w,
    heightMm: h,
    pdfRotationDeg: -normDeg,
  };
}

export interface DistinctStickerRenderSpec {
  readonly specKey: string;
  readonly inboxId: string;
  readonly whiteBorderMm: number;
  readonly alias: string;
  readonly targetWidthPx: number;
  readonly targetHeightPx: number;
  readonly maxWidthMm: number;
  readonly maxHeightMm: number;
}

export function buildStickerRenderSpecKey(inboxId: string, whiteBorderMm: number): string {
  const rounded = Math.max(0, Math.round(whiteBorderMm * 10) / 10);
  return `${inboxId}::b${rounded.toFixed(1)}`;
}

const MAX_STICKER_RENDER_EDGE_PX = 4096;
const MAX_PAGE_CANVAS_PIXELS_DESKTOP = 36_000_000;
const MAX_PAGE_CANVAS_PIXELS_MOBILE = 16_000_000;

/**
 * Collects one distinct render spec per unique `(inboxId, whiteBorderMm)` across all sheets,
 * using the largest physical print size of that sticker at the chosen DPI so
 * copies (even rotated) reuse a single embedded PDF image XObject.
 */
export function collectDistinctStickerSpecs(
  sheets: readonly SheetPageRecord[],
  dpi: ExportDpi,
  defaultWhiteBorderByInboxId?: ReadonlyMap<string, number>,
): DistinctStickerRenderSpec[] {
  const bySpec = new Map<
    string,
    { inboxId: string; whiteBorderMm: number; maxW: number; maxH: number }
  >();

  for (const sheet of sheets) {
    for (const p of sheet.placements) {
      const borderMm = Math.max(
        0,
        Math.round(
          (p.whiteBorderMm ?? defaultWhiteBorderByInboxId?.get(p.inboxId) ?? 0) * 10,
        ) / 10,
      );
      const specKey = buildStickerRenderSpecKey(p.inboxId, borderMm);
      const existing = bySpec.get(specKey);
      if (!existing) {
        bySpec.set(specKey, {
          inboxId: p.inboxId,
          whiteBorderMm: borderMm,
          maxW: p.widthMm,
          maxH: p.heightMm,
        });
      } else {
        if (p.widthMm > existing.maxW) existing.maxW = p.widthMm;
        if (p.heightMm > existing.maxH) existing.maxH = p.heightMm;
      }
    }
  }

  const specs: DistinctStickerRenderSpec[] = [];
  let idx = 0;
  for (const [specKey, entry] of bySpec.entries()) {
    idx += 1;
    let targetW = Math.max(1, mmToPrintPx(entry.maxW, dpi));
    let targetH = Math.max(1, mmToPrintPx(entry.maxH, dpi));
    const maxEdge = Math.max(targetW, targetH);
    if (maxEdge > MAX_STICKER_RENDER_EDGE_PX) {
      const scale = MAX_STICKER_RENDER_EDGE_PX / maxEdge;
      targetW = Math.max(1, Math.round(targetW * scale));
      targetH = Math.max(1, Math.round(targetH * scale));
    }
    specs.push({
      specKey,
      inboxId: entry.inboxId,
      whiteBorderMm: entry.whiteBorderMm,
      alias: `sticker_${idx}_${entry.inboxId.replace(/[^a-zA-Z0-9_-]/g, '')}_b${Math.round(entry.whiteBorderMm * 10)}`,
      targetWidthPx: targetW,
      targetHeightPx: targetH,
      maxWidthMm: entry.maxW,
      maxHeightMm: entry.maxH,
    });
  }

  return specs;
}

/**
 * Resolves the highest-resolution source image blob for print export.
 * Never uses low-resolution thumbnails or screen preview canvases.
 */
export function resolveFullResPrintBlob(
  inbox: InboxRecord | undefined,
  sticker: StickerRecord | undefined,
): Blob | null {
  if (sticker?.cutoutBlob) return sticker.cutoutBlob;
  if (inbox?.orientedBlob) return inbox.orientedBlob;
  if (inbox?.originalBlob) return inbox.originalBlob;
  return null;
}

export interface SafePageCanvasSize {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly effectiveDpi: number;
}

export function computeSafePageCanvasSize(
  pageWidthMm: number,
  pageHeightMm: number,
  requestedDpi: ExportDpi,
  isPhone: boolean,
): SafePageCanvasSize {
  const maxPixels = isPhone ? MAX_PAGE_CANVAS_PIXELS_MOBILE : MAX_PAGE_CANVAS_PIXELS_DESKTOP;
  const rawW = Math.max(1, mmToPrintPx(pageWidthMm, requestedDpi));
  const rawH = Math.max(1, mmToPrintPx(pageHeightMm, requestedDpi));
  const rawPixels = rawW * rawH;

  if (rawPixels <= maxPixels) {
    return {
      widthPx: rawW,
      heightPx: rawH,
      effectiveDpi: requestedDpi,
    };
  }

  const scale = Math.sqrt(maxPixels / rawPixels);
  return {
    widthPx: Math.max(1, Math.floor(rawW * scale)),
    heightPx: Math.max(1, Math.floor(rawH * scale)),
    effectiveDpi: Math.max(72, Math.round(requestedDpi * scale)),
  };
}

export interface ExportSizeEstimate {
  readonly bytes: number;
  readonly formatted: string;
  readonly distinctStickerCount: number;
  readonly totalPlacementCount: number;
  readonly pageCount: number;
}

export function formatBytesEstimate(bytes: number): string {
  if (bytes < 1024) return `~${Math.max(1, Math.round(bytes))} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `~${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `~${mb.toFixed(mb >= 10 ? 1 : 2)} MB`;
}

export function estimateExportSize(params: {
  readonly format: ExportFormat;
  readonly sheets: readonly SheetPageRecord[];
  readonly activeSheet: SheetPageRecord | undefined;
  readonly dpi: ExportDpi;
  readonly isPhone?: boolean;
}): ExportSizeEstimate {
  const { format, sheets, activeSheet, dpi, isPhone = false } = params;

  if (format === 'calibration-pdf') {
    const bytes = 8 * 1024;
    return {
      bytes,
      formatted: formatBytesEstimate(bytes),
      distinctStickerCount: 0,
      totalPlacementCount: 0,
      pageCount: 1,
    };
  }

  if (format === 'calibration-png') {
    const refSheet = activeSheet ?? sheets[0];
    const dims = refSheet
      ? getPageDimensionsMm(refSheet.paperSize, refSheet.orientation)
      : { widthMm: 210, heightMm: 297 };
    const safe = computeSafePageCanvasSize(dims.widthMm, dims.heightMm, dpi, isPhone);
    // Crisp high-contrast line art on white background compresses strongly in PNG
    const bytes = Math.max(95_000, Math.round(safe.widthPx * safe.heightPx * 0.025));
    return {
      bytes,
      formatted: formatBytesEstimate(bytes),
      distinctStickerCount: 0,
      totalPlacementCount: 0,
      pageCount: 1,
    };
  }

  const targetSheets = format === 'png-page' ? (activeSheet ? [activeSheet] : sheets.slice(0, 1)) : sheets;
  const totalPlacements = targetSheets.reduce((sum, s) => sum + s.placements.length, 0);
  const distinctSpecs = collectDistinctStickerSpecs(targetSheets, dpi);

  if (format === 'pdf') {
    let embeddedImageBytes = 0;
    for (const spec of distinctSpecs) {
      const pixels = spec.targetWidthPx * spec.targetHeightPx;
      // Compressed PNG/PDF flate stream estimate per unique sticker asset
      embeddedImageBytes += Math.max(12_000, Math.round(pixels * 0.55));
    }
    const vectorAndPdfOverhead = 4096 * targetSheets.length + totalPlacements * 140;
    const totalBytes = embeddedImageBytes + vectorAndPdfOverhead;
    return {
      bytes: totalBytes,
      formatted: formatBytesEstimate(totalBytes),
      distinctStickerCount: distinctSpecs.length,
      totalPlacementCount: totalPlacements,
      pageCount: targetSheets.length,
    };
  }

  // PNG page or ZIP of all PNG pages
  let pngSumBytes = 0;
  for (const sheet of targetSheets) {
    const dims = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
    const safe = computeSafePageCanvasSize(dims.widthMm, dims.heightMm, dpi, isPhone);
    const pageAreaMm2 = dims.widthMm * dims.heightMm;
    const stickerAreaMm2 = sheet.placements.reduce(
      (sum, p) => sum + p.widthMm * p.heightMm,
      0,
    );
    const coverage = Math.min(1, stickerAreaMm2 / Math.max(1, pageAreaMm2));
    const totalPixels = safe.widthPx * safe.heightPx;
    // White background pixels compress ~0.015 bytes/px; sticker pixels ~0.65 bytes/px
    const estimatedPageBytes = Math.max(
      45_000,
      Math.round(totalPixels * (0.015 + coverage * 0.62)),
    );
    pngSumBytes += estimatedPageBytes;
  }

  const finalBytes = format === 'zip-all' ? Math.round(pngSumBytes * 0.94) + 1024 : pngSumBytes;
  return {
    bytes: finalBytes,
    formatted: formatBytesEstimate(finalBytes),
    distinctStickerCount: distinctSpecs.length,
    totalPlacementCount: totalPlacements,
    pageCount: targetSheets.length,
  };
}

export interface CalibrationSquareSpec {
  readonly sizeMm: number;
  readonly label: string;
}

export const CALIBRATION_RULER_MM = 100; // 10 cm exact physical ruler
export const CALIBRATION_TEST_SQUARES: readonly CalibrationSquareSpec[] = [
  { sizeMm: 10, label: '10 mm (1 cm)' },
  { sizeMm: 20, label: '20 mm (2 cm)' },
  { sizeMm: 50, label: '50 mm (5 cm)' },
];
