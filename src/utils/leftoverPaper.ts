import type {
  LeftoverPaperPreset,
  SheetPageRecord,
  UsedSheetAreaRect,
} from '../db/models';
import { getPageDimensionsMm, getRotatedBoundsMm } from './sheetGeometry';

/**
 * Combines existing `usedAreas` and printed sticker placement footprints on a sheet
 * into a merged leftover preset (`Save remaining paper`) so the next time this
 * partially-used physical sheet is fed back into the printer, already-used spots are skipped.
 */
export function buildLeftoverPresetFromSheet(
  sheet: SheetPageRecord,
  presetName: string,
): LeftoverPaperPreset {
  const pageDims = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
  const margin = sheet.marginMm;
  const combined: UsedSheetAreaRect[] = [];

  for (const area of sheet.usedAreas ?? []) {
    combined.push({ ...area });
  }

  for (const p of sheet.placements) {
    const b = getRotatedBoundsMm(p);
    const xMm = Math.max(margin, Math.round(b.minX * 10) / 10);
    const yMm = Math.max(margin, Math.round(b.minY * 10) / 10);
    const maxX = Math.min(pageDims.widthMm - margin, b.maxX);
    const maxY = Math.min(pageDims.heightMm - margin, b.maxY);
    const widthMm = Math.max(2, Math.round((maxX - xMm) * 10) / 10);
    const heightMm = Math.max(2, Math.round((maxY - yMm) * 10) / 10);
    combined.push({
      id: `used-${p.id}-${Math.random().toString(36).slice(2, 6)}`,
      xMm,
      yMm,
      widthMm,
      heightMm,
    });
  }

  // Merge adjacent / identical rectangles lightly or drop strict duplicates
  const deduped: UsedSheetAreaRect[] = [];
  for (const rect of combined) {
    const dup = deduped.some(
      (d) =>
        rect.xMm >= d.xMm - 0.1 &&
        rect.yMm >= d.yMm - 0.1 &&
        rect.xMm + rect.widthMm <= d.xMm + d.widthMm + 0.1 &&
        rect.yMm + rect.heightMm <= d.yMm + d.heightMm + 0.1,
    );
    if (!dup) deduped.push(rect);
  }

  return {
    id: `leftover-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: presetName.trim() || `${sheet.name} Leftover`,
    paperSize: sheet.paperSize,
    orientation: sheet.orientation,
    marginMm: sheet.marginMm,
    usedAreas: deduped,
    createdAt: Date.now(),
  };
}
