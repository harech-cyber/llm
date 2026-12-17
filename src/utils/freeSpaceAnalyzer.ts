import {
  rasterizeStickerMask,
  type ContourMaskInput,
} from './contourPacker';
import type { SheetObstacleMm } from './packer';
import {
  MIN_STICKER_MM,
  doesPlacementFitCleanly,
  getPageDimensionsMm,
  getRotatedBoundsMm,
  type PageOrientation,
  type PaperSizeId,
  type RectMm,
} from './sheetGeometry';
import { computeEuclideanDistanceField } from './stickerContour';

export interface FreeSpaceCandidateSticker {
  readonly inboxId: string;
  readonly name: string;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly whiteBorderMm: number;
}

export interface FreeSpacePlacementItem extends RectMm {
  readonly id: string;
  readonly inboxId: string;
  readonly whiteBorderMm?: number;
}

export interface FreeSpaceChipSuggestion {
  readonly id: string;
  readonly inboxId: string;
  readonly stickerName: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly rotationDeg: number;
  readonly maxEdgeCm: number;
  readonly pocketXMm: number;
  readonly pocketYMm: number;
  readonly pocketWidthMm: number;
  readonly pocketHeightMm: number;
}

function cleanStickerShortName(name: string): string {
  const base = name.replace(/\.[^/.]+$/, '').trim();
  if (!base) return 'sticker';
  return base.length > 16 ? `${base.slice(0, 15)}…` : base;
}

function expandEmptyBoxFromSeed(
  blocked: Uint8Array,
  cols: number,
  rows: number,
  seedC: number,
  seedR: number,
): { minC: number; minR: number; maxC: number; maxR: number } {
  let minC = seedC;
  let maxC = seedC;
  let minR = seedR;
  let maxR = seedR;

  const rowFree = (r: number, c0: number, c1: number): boolean => {
    if (r < 0 || r >= rows) return false;
    const off = r * cols;
    for (let c = c0; c <= c1; c += 1) {
      if (blocked[off + c] !== 0) return false;
    }
    return true;
  };

  const colFree = (c: number, r0: number, r1: number): boolean => {
    if (c < 0 || c >= cols) return false;
    for (let r = r0; r <= r1; r += 1) {
      if (blocked[r * cols + c] !== 0) return false;
    }
    return true;
  };

  let changed = true;
  while (changed) {
    changed = false;
    if (minC > 0 && colFree(minC - 1, minR, maxR)) {
      minC -= 1;
      changed = true;
    }
    if (maxC < cols - 1 && colFree(maxC + 1, minR, maxR)) {
      maxC += 1;
      changed = true;
    }
    if (minR > 0 && rowFree(minR - 1, minC, maxC)) {
      minR -= 1;
      changed = true;
    }
    if (maxR < rows - 1 && rowFree(maxR + 1, minC, maxC)) {
      maxR += 1;
      changed = true;
    }
  }

  return { minC, minR, maxC, maxR };
}

/**
 * Finds up to `maxSuggestions` distinct free pockets on the active sheet and matches
 * each pocket with a ready sticker ("Add [sticker] here, fits up to X cm").
 */
export function analyzeFreeSpaceChips(params: {
  readonly placements: readonly FreeSpacePlacementItem[];
  readonly candidates: readonly FreeSpaceCandidateSticker[];
  readonly masksByInboxId: ReadonlyMap<string, ContourMaskInput>;
  readonly paperSize: PaperSizeId;
  readonly orientation: PageOrientation;
  readonly marginMm: number;
  readonly gapMm: number;
  readonly usedAreas?: readonly SheetObstacleMm[];
  readonly preferredInboxId?: string | null;
  readonly maxSuggestions?: number;
}): FreeSpaceChipSuggestion[] {
  const {
    placements,
    candidates,
    masksByInboxId,
    paperSize,
    orientation,
    marginMm,
    gapMm,
    usedAreas = [],
    preferredInboxId,
    maxSuggestions = 3,
  } = params;

  if (candidates.length === 0 || (placements.length === 0 && usedAreas.length === 0)) {
    return [];
  }

  const page = getPageDimensionsMm(paperSize, orientation);
  const usableW = Math.max(1, page.widthMm - marginMm * 2);
  const usableH = Math.max(1, page.heightMm - marginMm * 2);

  // 1mm cell grid for snappy interactive pocket detection
  const cellMm = 1.0;
  const cols = Math.max(1, Math.floor(usableW / cellMm));
  const rows = Math.max(1, Math.floor(usableH / cellMm));
  const obstacle = new Uint8Array(cols * rows);

  // Stamp all existing placements with gapMm clearance into the obstacle grid
  for (const p of placements) {
    const mask = masksByInboxId.get(p.inboxId);
    const raster = rasterizeStickerMask(
      p.widthMm,
      p.heightMm,
      p.rotationDeg,
      gapMm,
      mask,
      p.whiteBorderMm ?? 0,
      cellMm,
    );
    const bounds = getRotatedBoundsMm(p);
    const gx = Math.round((bounds.minX - marginMm) / cellMm);
    const gy = Math.round((bounds.minY - marginMm) / cellMm);
    const pad = raster.dilatedPadCells;
    const dC = raster.cols + pad * 2;
    const dR = raster.rows + pad * 2;
    const dW = Math.ceil(dC / 32);

    for (let r = 0; r < dR; r += 1) {
      const py = gy - pad + r;
      if (py < 0 || py >= rows) continue;
      const dOff = r * dW;
      const pOff = py * cols;
      for (let c = 0; c < dC; c += 1) {
        const px = gx - pad + c;
        if (px < 0 || px >= cols) continue;
        if ((raster.dilatedBits[dOff + (c >>> 5)] & (1 << (c & 31))) !== 0) {
          obstacle[pOff + px] = 1;
        }
      }
    }
  }

  // Stamp any already-used sheet areas (+ gapMm) into the obstacle grid
  for (const obs of usedAreas) {
    if (obs.widthMm <= 0 || obs.heightMm <= 0) continue;
    const minC = Math.max(0, Math.floor((obs.xMm - gapMm - marginMm) / cellMm));
    const maxC = Math.min(cols - 1, Math.ceil((obs.xMm + obs.widthMm + gapMm - marginMm) / cellMm) - 1);
    const minR = Math.max(0, Math.floor((obs.yMm - gapMm - marginMm) / cellMm));
    const maxR = Math.min(rows - 1, Math.ceil((obs.yMm + obs.heightMm + gapMm - marginMm) / cellMm) - 1);
    for (let r = minR; r <= maxR; r += 1) {
      const pOff = r * cols;
      for (let c = minC; c <= maxC; c += 1) {
        obstacle[pOff + c] = 1;
      }
    }
  }

  // Also treat 1px outer frame outside usable area cleanly by computing distance to obstacle + edges
  const distToObstacle = computeEuclideanDistanceField(obstacle, cols, rows);
  for (let r = 0; r < rows; r += 1) {
    const edgeDistY = Math.min(r + 0.5, rows - r - 0.5) * cellMm;
    for (let c = 0; c < cols; c += 1) {
      const edgeDistX = Math.min(c + 0.5, cols - c - 0.5) * cellMm;
      const idx = r * cols + c;
      distToObstacle[idx] = Math.min(distToObstacle[idx] * cellMm, edgeDistX, edgeDistY);
    }
  }

  // Prioritize stickers not yet placed on sheet, then preferredInboxId, then rest
  const placedInboxCounts = new Map<string, number>();
  for (const p of placements) {
    placedInboxCounts.set(p.inboxId, (placedInboxCounts.get(p.inboxId) ?? 0) + 1);
  }
  const orderedCandidates = [...candidates].sort((a, b) => {
    const aUnplaced = (placedInboxCounts.get(a.inboxId) ?? 0) === 0 ? 0 : 1;
    const bUnplaced = (placedInboxCounts.get(b.inboxId) ?? 0) === 0 ? 0 : 1;
    if (aUnplaced !== bUnplaced) return aUnplaced - bUnplaced;
    if (preferredInboxId) {
      if (a.inboxId === preferredInboxId && b.inboxId !== preferredInboxId) return -1;
      if (b.inboxId === preferredInboxId && a.inboxId !== preferredInboxId) return 1;
    }
    return a.name.localeCompare(b.name);
  });

  const suppressed = new Uint8Array(obstacle);
  const suggestions: FreeSpaceChipSuggestion[] = [];

  for (let attempt = 0; attempt < maxSuggestions * 4 && suggestions.length < maxSuggestions; attempt += 1) {
    let bestIdx = -1;
    let bestRadius = 0;

    for (let i = 0; i < cols * rows; i += 1) {
      if (suppressed[i] !== 0) continue;
      if (distToObstacle[i] > bestRadius) {
        bestRadius = distToObstacle[i];
        bestIdx = i;
      }
    }

    // Require at least 8.5mm inscribed radius (~1.7 cm minimum sticker pocket)
    if (bestIdx < 0 || bestRadius < 8.5) {
      break;
    }

    const seedR = Math.floor(bestIdx / cols);
    const seedC = bestIdx % cols;
    const box = expandEmptyBoxFromSeed(suppressed, cols, rows, seedC, seedR);

    const pocketXMm = Math.round((marginMm + box.minC * cellMm) * 10) / 10;
    const pocketYMm = Math.round((marginMm + box.minR * cellMm) * 10) / 10;
    const pocketWMm = Math.max(0, (box.maxC - box.minC + 1) * cellMm);
    const pocketHMm = Math.max(0, (box.maxR - box.minR + 1) * cellMm);

    // Suppress this pocket so subsequent chips target distinct areas
    for (let r = box.minR; r <= box.maxR; r += 1) {
      const off = r * cols;
      for (let c = box.minC; c <= box.maxC; c += 1) {
        suppressed[off + c] = 1;
      }
    }

    if (pocketWMm < 15 || pocketHMm < 15) {
      continue;
    }

    const cand = orderedCandidates[suggestions.length % orderedCandidates.length];
    const ratio =
      cand.pixelWidth > 0 && cand.pixelHeight > 0 ? cand.pixelWidth / cand.pixelHeight : 1;

    // Fit sticker in 0 deg vs 90 deg inside (pocketWMm, pocketHMm)
    const fitAt = (rot: number) => {
      const effRatio = rot === 90 ? 1 / ratio : ratio;
      let w = pocketWMm;
      let h = w / effRatio;
      if (h > pocketHMm) {
        h = pocketHMm;
        w = h * effRatio;
      }
      const unrotW = rot === 90 ? h : w;
      const unrotH = rot === 90 ? w : h;
      const maxEdge = Math.max(unrotW, unrotH);
      return {
        rot,
        aabbW: w,
        aabbH: h,
        unrotW,
        unrotH,
        maxEdge,
      };
    };

    const fit0 = fitAt(0);
    const fit90 = fitAt(90);
    const bestFit = fit90.maxEdge > fit0.maxEdge + 0.5 ? fit90 : fit0;

    if (bestFit.maxEdge < 15 || bestFit.unrotW < MIN_STICKER_MM || bestFit.unrotH < MIN_STICKER_MM) {
      continue;
    }

    // One-tap size: fill pocket cleanly up to 55mm default or full pocket if smaller
    const maxEdgeCm = Math.floor((bestFit.maxEdge / 10) * 10) / 10;
    const tapScale = bestFit.maxEdge > 60 ? 55 / bestFit.maxEdge : 0.96;
    const placeW = Math.max(MIN_STICKER_MM, Math.round(bestFit.unrotW * tapScale * 10) / 10);
    const placeH = Math.max(MIN_STICKER_MM, Math.round(bestFit.unrotH * tapScale * 10) / 10);

    const placeX = Math.round((pocketXMm + (pocketWMm - placeW) / 2) * 10) / 10;
    const placeY = Math.round((pocketYMm + (pocketHMm - placeH) / 2) * 10) / 10;

    // Final safety verify against existing placements (fallback guarantee)
    const testRect: RectMm = {
      xMm: placeX,
      yMm: placeY,
      widthMm: placeW,
      heightMm: placeH,
      rotationDeg: bestFit.rot,
    };

    // Note: pocket already respected gapMm-dilated contours, but also ensure bounds are clean
    const b = getRotatedBoundsMm(testRect);
    const inBounds =
      b.minX >= marginMm - 0.1 &&
      b.minY >= marginMm - 0.1 &&
      b.maxX <= page.widthMm - marginMm + 0.1 &&
      b.maxY <= page.heightMm - marginMm + 0.1;

    if (!inBounds) {
      const obsRects: RectMm[] = usedAreas.map((obs) => ({
        xMm: obs.xMm,
        yMm: obs.yMm,
        widthMm: obs.widthMm,
        heightMm: obs.heightMm,
        rotationDeg: 0,
      }));
      // Fall back to exact OBB clean check if near edge
      if (
        !doesPlacementFitCleanly(
          testRect,
          [...placements, ...obsRects],
          page.widthMm,
          page.heightMm,
          marginMm,
          gapMm,
        )
      ) {
        continue;
      }
    }

    suggestions.push({
      id: `pocket-${suggestions.length}-${Math.round(pocketXMm)}-${Math.round(pocketYMm)}`,
      inboxId: cand.inboxId,
      stickerName: cleanStickerShortName(cand.name),
      xMm: placeX,
      yMm: placeY,
      widthMm: placeW,
      heightMm: placeH,
      rotationDeg: bestFit.rot,
      maxEdgeCm: Math.max(1.5, maxEdgeCm),
      pocketXMm,
      pocketYMm,
      pocketWidthMm: Math.round(pocketWMm * 10) / 10,
      pocketHeightMm: Math.round(pocketHMm * 10) / 10,
    });
  }

  return suggestions;
}
