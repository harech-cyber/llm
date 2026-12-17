export type PaperSizeId = 'A4' | 'A5' | 'Letter';
export type PageOrientation = 'portrait' | 'landscape';

export interface PaperPreset {
  readonly id: PaperSizeId;
  readonly widthMm: number;
  readonly heightMm: number;
}

export const PAPER_PRESETS: Record<PaperSizeId, PaperPreset> = {
  A4: { id: 'A4', widthMm: 210, heightMm: 297 },
  A5: { id: 'A5', widthMm: 148, heightMm: 210 },
  Letter: { id: 'Letter', widthMm: 215.9, heightMm: 279.4 },
};

export const DEFAULT_MARGIN_MM = 5;
export const DEFAULT_GAP_MM = 3;
export const MIN_STICKER_MM = 5;
export const MM_TO_CSS_PX_96DPI = 96 / 25.4; // ~3.7795275591 px per mm

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface RectMm {
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly rotationDeg: number;
}

export interface BoundsMm {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export type DpiQuality = 'good' | 'fair' | 'low';

export interface DpiAssessment {
  readonly dpi: number;
  readonly quality: DpiQuality;
}

export function getPageDimensionsMm(
  paperSize: PaperSizeId,
  orientation: PageOrientation,
): { readonly widthMm: number; readonly heightMm: number } {
  const preset = PAPER_PRESETS[paperSize] ?? PAPER_PRESETS.A4;
  if (orientation === 'landscape') {
    return { widthMm: preset.heightMm, heightMm: preset.widthMm };
  }
  return { widthMm: preset.widthMm, heightMm: preset.heightMm };
}

export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const mod = ((deg % 360) + 360) % 360;
  return Math.round(mod * 100) / 100;
}

export function getRotatedCornersMm(rect: RectMm): readonly [Point2D, Point2D, Point2D, Point2D] {
  const cx = rect.xMm + rect.widthMm / 2;
  const cy = rect.yMm + rect.heightMm / 2;
  const hw = rect.widthMm / 2;
  const hh = rect.heightMm / 2;
  const rad = (rect.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const rotateOffset = (dx: number, dy: number): Point2D => ({
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  });

  return [
    rotateOffset(-hw, -hh),
    rotateOffset(hw, -hh),
    rotateOffset(hw, hh),
    rotateOffset(-hw, hh),
  ];
}

export function getRotatedBoundsMm(rect: RectMm): BoundsMm {
  const corners = getRotatedCornersMm(rect);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of corners) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, minY, maxX, maxY };
}

export function isOutsideMargins(
  rect: RectMm,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
): boolean {
  const bounds = getRotatedBoundsMm(rect);
  const eps = 0.05;
  return (
    bounds.minX < marginMm - eps ||
    bounds.minY < marginMm - eps ||
    bounds.maxX > pageWidthMm - marginMm + eps ||
    bounds.maxY > pageHeightMm - marginMm + eps
  );
}

function projectPolygon(corners: readonly Point2D[], axisX: number, axisY: number): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const pt of corners) {
    const proj = pt.x * axisX + pt.y * axisY;
    if (proj < min) min = proj;
    if (proj > max) max = proj;
  }
  return { min, max };
}

/**
 * Exact Oriented Bounding Box intersection using Separating Axis Theorem.
 * Shrinks separation tolerance by epsilon (0.05mm) so touching edges do not count as overlap.
 */
export function doRectsOverlapMm(a: RectMm, b: RectMm): boolean {
  const cornersA = getRotatedCornersMm(a);
  const cornersB = getRotatedCornersMm(b);
  const eps = 0.05;

  const edges: readonly [Point2D, Point2D][] = [
    [cornersA[0], cornersA[1]],
    [cornersA[1], cornersA[2]],
    [cornersB[0], cornersB[1]],
    [cornersB[1], cornersB[2]],
  ];

  for (const [p1, p2] of edges) {
    const ex = p2.x - p1.x;
    const ey = p2.y - p1.y;
    const len = Math.hypot(ex, ey);
    if (len < 1e-6) continue;
    const ax = -ey / len;
    const ay = ex / len;

    const projA = projectPolygon(cornersA, ax, ay);
    const projB = projectPolygon(cornersB, ax, ay);

    if (projA.max <= projB.min + eps || projB.max <= projA.min + eps) {
      return false;
    }
  }

  return true;
}

export function computeStickerCollisions<T extends RectMm & { readonly id: string }>(
  items: readonly T[],
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
): Record<string, { readonly overlapping: boolean; readonly outOfMargin: boolean }> {
  const result: Record<string, { overlapping: boolean; outOfMargin: boolean }> = {};
  const overlapFlags = new Array<boolean>(items.length).fill(false);

  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (doRectsOverlapMm(items[i], items[j])) {
        overlapFlags[i] = true;
        overlapFlags[j] = true;
      }
    }
  }

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    result[item.id] = {
      overlapping: overlapFlags[i],
      outOfMargin: isOutsideMargins(item, pageWidthMm, pageHeightMm, marginMm),
    };
  }

  return result;
}

export function computeEffectiveDpi(
  pixelWidth: number,
  pixelHeight: number,
  widthMm: number,
  heightMm: number,
): DpiAssessment {
  if (pixelWidth <= 0 || pixelHeight <= 0 || widthMm <= 0 || heightMm <= 0) {
    return { dpi: 0, quality: 'low' };
  }
  const dpiX = pixelWidth / (widthMm / 25.4);
  const dpiY = pixelHeight / (heightMm / 25.4);
  const dpi = Math.round(Math.min(dpiX, dpiY));
  const quality: DpiQuality = dpi >= 300 ? 'good' : dpi >= 180 ? 'fair' : 'low';
  return { dpi, quality };
}

export function computeDefaultStickerSizeMm(
  pixelWidth: number,
  pixelHeight: number,
  targetMaxEdgeMm: number = 48,
): { readonly widthMm: number; readonly heightMm: number } {
  if (pixelWidth <= 0 || pixelHeight <= 0) {
    return { widthMm: 40, heightMm: 40 };
  }
  const ratio = pixelWidth / pixelHeight;
  if (ratio >= 1) {
    const w = Math.round(targetMaxEdgeMm * 10) / 10;
    const h = Math.max(MIN_STICKER_MM, Math.round((targetMaxEdgeMm / ratio) * 10) / 10);
    return { widthMm: w, heightMm: h };
  }
  const h = Math.round(targetMaxEdgeMm * 10) / 10;
  const w = Math.max(MIN_STICKER_MM, Math.round((targetMaxEdgeMm * ratio) * 10) / 10);
  return { widthMm: w, heightMm: h };
}

/**
 * Finds the top-left-most free spot inside the safe margin that respects gapMm clearance
 * from existing placements, falling back to a tidy offset inside the sheet if full.
 */
export function findNextFreePlacementMm(
  existing: readonly RectMm[],
  widthMm: number,
  heightMm: number,
  rotationDeg: number,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
  gapMm: number,
): { readonly xMm: number; readonly yMm: number } {
  const probeBase: RectMm = { xMm: 0, yMm: 0, widthMm, heightMm, rotationDeg };
  const probeBounds = getRotatedBoundsMm(probeBase);
  const boxW = probeBounds.maxX - probeBounds.minX;
  const boxH = probeBounds.maxY - probeBounds.minY;
  const offsetX = -probeBounds.minX;
  const offsetY = -probeBounds.minY;

  const minX = marginMm;
  const minY = marginMm;
  const maxX = Math.max(minX, pageWidthMm - marginMm - boxW);
  const maxY = Math.max(minY, pageHeightMm - marginMm - boxH);

  const step = Math.max(4, Math.min(8, gapMm + 2));
  const inflatedExisting: RectMm[] = existing.map((item) => ({
    xMm: item.xMm - gapMm,
    yMm: item.yMm - gapMm,
    widthMm: item.widthMm + gapMm * 2,
    heightMm: item.heightMm + gapMm * 2,
    rotationDeg: item.rotationDeg,
  }));

  // Candidate Y rows: marginMm + bottom edges of existing items + gapMm
  const candidateYs = new Set<number>([minY]);
  for (const item of existing) {
    const b = getRotatedBoundsMm(item);
    const y = b.maxY + gapMm;
    if (y >= minY && y <= maxY) candidateYs.add(y);
  }
  for (let y = minY; y <= maxY; y += step) {
    candidateYs.add(y);
  }
  const sortedYs = Array.from(candidateYs).sort((a, b) => a - b);

  const candidateXs = new Set<number>([minX]);
  for (const item of existing) {
    const b = getRotatedBoundsMm(item);
    const x = b.maxX + gapMm;
    if (x >= minX && x <= maxX) candidateXs.add(x);
  }
  for (let x = minX; x <= maxX; x += step) {
    candidateXs.add(x);
  }
  const sortedXs = Array.from(candidateXs).sort((a, b) => a - b);

  for (const cy of sortedYs) {
    for (const cx of sortedXs) {
      const xMm = Math.round((cx + offsetX) * 10) / 10;
      const yMm = Math.round((cy + offsetY) * 10) / 10;
      const candidate: RectMm = { xMm, yMm, widthMm, heightMm, rotationDeg };
      if (isOutsideMargins(candidate, pageWidthMm, pageHeightMm, marginMm)) {
        continue;
      }
      const collides = inflatedExisting.some((other) => doRectsOverlapMm(candidate, other));
      if (!collides) {
        return { xMm, yMm };
      }
    }
  }

  // Fallback inside margins if sheet is full
  const cascade = (existing.length % 5) * 4;
  return {
    xMm: Math.min(maxX, minX + cascade) + offsetX,
    yMm: Math.min(maxY, minY + cascade) + offsetY,
  };
}

export function doesPlacementFitCleanly(
  candidate: RectMm,
  others: readonly RectMm[],
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
  gapMm: number,
): boolean {
  if (isOutsideMargins(candidate, pageWidthMm, pageHeightMm, marginMm)) {
    return false;
  }
  const inflatedOthers: RectMm[] = others.map((item) => ({
    xMm: item.xMm - gapMm,
    yMm: item.yMm - gapMm,
    widthMm: item.widthMm + gapMm * 2,
    heightMm: item.heightMm + gapMm * 2,
    rotationDeg: item.rotationDeg,
  }));
  return !inflatedOthers.some((other) => doRectsOverlapMm(candidate, other));
}

export function computeBestFitSingleStickerMm(
  pixelWidth: number,
  pixelHeight: number,
  usableWidthMm: number,
  usableHeightMm: number,
  minSizeMm: number = MIN_STICKER_MM,
): { readonly widthMm: number; readonly heightMm: number; readonly rotationDeg: number } {
  const safeW = Math.max(1, pixelWidth);
  const safeH = Math.max(1, pixelHeight);
  const ratio = safeW / safeH;

  // Test 0deg vs 90deg to maximize area on usable sheet box
  const fitOrient = (wRatio: number) => {
    const w = Math.min(usableWidthMm, usableHeightMm * wRatio);
    const h = w / wRatio;
    return { w, h, area: w * h };
  };
  const upright = fitOrient(ratio);
  const rotated = fitOrient(1 / ratio);

  if (rotated.area > upright.area * 1.02) {
    const widthMm = Math.max(minSizeMm, Math.floor(rotated.h * 10) / 10);
    const heightMm = Math.max(minSizeMm, Math.floor(rotated.w * 10) / 10);
    return { widthMm, heightMm, rotationDeg: 90 };
  }
  const widthMm = Math.max(minSizeMm, Math.floor(upright.w * 10) / 10);
  const heightMm = Math.max(minSizeMm, Math.floor(upright.h * 10) / 10);
  return { widthMm, heightMm, rotationDeg: 0 };
}

/**
 * Stable-mode free spot search: tries to fit a sticker cleanly inside safe margins
 * without moving existing stickers. Tries orthogonal orientations first, then
 * arbitrary angles (45, 30, 60, 15, 75...) when allowed. Returns null if no collision-free spot exists.
 */
export function tryFindFreePlacementMm(
  existing: readonly RectMm[],
  widthMm: number,
  heightMm: number,
  rotationDeg: number,
  allowRotate: boolean,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
  gapMm: number,
): { readonly xMm: number; readonly yMm: number; readonly rotationDeg: number } | null {
  const baseDeg = normalizeAngleDeg(rotationDeg);
  const angles = allowRotate
    ? Array.from(
        new Set([
          baseDeg,
          normalizeAngleDeg(baseDeg + 90),
          normalizeAngleDeg(baseDeg + 45),
          normalizeAngleDeg(baseDeg + 135),
          normalizeAngleDeg(baseDeg + 30),
          normalizeAngleDeg(baseDeg + 60),
          normalizeAngleDeg(baseDeg + 120),
          normalizeAngleDeg(baseDeg + 150),
          normalizeAngleDeg(baseDeg + 15),
          normalizeAngleDeg(baseDeg + 75),
          normalizeAngleDeg(baseDeg + 105),
          normalizeAngleDeg(baseDeg + 165),
        ]),
      )
    : [baseDeg];

  const inflatedExisting: RectMm[] = existing.map((item) => ({
    xMm: item.xMm - gapMm,
    yMm: item.yMm - gapMm,
    widthMm: item.widthMm + gapMm * 2,
    heightMm: item.heightMm + gapMm * 2,
    rotationDeg: item.rotationDeg,
  }));

  const step = Math.max(3, Math.min(6, gapMm + 1));

  for (const angle of angles) {
    const probeBase: RectMm = { xMm: 0, yMm: 0, widthMm, heightMm, rotationDeg: angle };
    const probeBounds = getRotatedBoundsMm(probeBase);
    const boxW = probeBounds.maxX - probeBounds.minX;
    const boxH = probeBounds.maxY - probeBounds.minY;
    const offsetX = -probeBounds.minX;
    const offsetY = -probeBounds.minY;

    const minX = marginMm;
    const minY = marginMm;
    const maxX = pageWidthMm - marginMm - boxW;
    const maxY = pageHeightMm - marginMm - boxH;
    if (maxX < minX - 0.05 || maxY < minY - 0.05) {
      continue;
    }

    const candidateYs = new Set<number>([minY]);
    for (const item of existing) {
      const b = getRotatedBoundsMm(item);
      const y = b.maxY + gapMm;
      if (y >= minY && y <= maxY + 0.05) candidateYs.add(y);
    }
    for (let y = minY; y <= maxY + 0.05; y += step) {
      candidateYs.add(Math.min(maxY, y));
    }
    const sortedYs = Array.from(candidateYs).sort((a, b) => a - b);

    const candidateXs = new Set<number>([minX]);
    for (const item of existing) {
      const b = getRotatedBoundsMm(item);
      const x = b.maxX + gapMm;
      if (x >= minX && x <= maxX + 0.05) candidateXs.add(x);
    }
    for (let x = minX; x <= maxX + 0.05; x += step) {
      candidateXs.add(Math.min(maxX, x));
    }
    const sortedXs = Array.from(candidateXs).sort((a, b) => a - b);

    for (const cy of sortedYs) {
      for (const cx of sortedXs) {
        const xMm = Math.round((cx + offsetX) * 10) / 10;
        const yMm = Math.round((cy + offsetY) * 10) / 10;
        const candidate: RectMm = { xMm, yMm, widthMm, heightMm, rotationDeg: angle };
        if (isOutsideMargins(candidate, pageWidthMm, pageHeightMm, marginMm)) {
          continue;
        }
        const collides = inflatedExisting.some((other) => doRectsOverlapMm(candidate, other));
        if (!collides) {
          return { xMm, yMm, rotationDeg: angle };
        }
      }
    }
  }

  return null;
}
