import { normalizeAngleDeg } from './sheetGeometry';

export interface PackItemInput {
  readonly id: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly currentRotationDeg: number;
  readonly lockOrientation: boolean;
}

export interface PackedPlacement {
  readonly id: string;
  readonly pageIndex: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly rotationDeg: number;
}

export interface SheetObstacleMm {
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface PackConfig {
  readonly pageWidthMm: number;
  readonly pageHeightMm: number;
  readonly marginMm: number;
  readonly gapMm: number;
  readonly obstacles?: readonly SheetObstacleMm[];
  readonly obstaclesByPageIndex?: Readonly<Record<number, readonly SheetObstacleMm[]>>;
}

export function resolvePageObstacles(
  config: PackConfig,
  pageIndex: number,
): readonly SheetObstacleMm[] {
  if (config.obstaclesByPageIndex && config.obstaclesByPageIndex[pageIndex]) {
    return config.obstaclesByPageIndex[pageIndex];
  }
  if (pageIndex === 0 && config.obstacles) {
    return config.obstacles;
  }
  return [];
}

export interface PackResult {
  readonly placements: readonly PackedPlacement[];
  readonly pageCount: number;
  readonly perPageFillPct: readonly number[];
  readonly paperUsedPct: number;
  readonly paperSavedPct: number;
  readonly lastPageUsedAreaMm2: number;
  readonly heuristic: string;
  readonly sortOrder: string;
}

interface ExpandedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CandidatePlacement {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly rotationDeg: number;
  readonly primaryScore: number;
  readonly secondaryScore: number;
}

type SortOrderName =
  | 'area-desc'
  | 'maxside-desc'
  | 'perimeter-desc'
  | 'width-desc'
  | 'height-desc'
  | 'aspect-desc';

type HeuristicName = 'maxrects-bssf' | 'maxrects-blsf' | 'maxrects-baf' | 'skyline';

const SORT_ORDERS: readonly SortOrderName[] = [
  'area-desc',
  'maxside-desc',
  'perimeter-desc',
  'width-desc',
  'height-desc',
  'aspect-desc',
];

const HEURISTICS: readonly HeuristicName[] = [
  'maxrects-bssf',
  'maxrects-blsf',
  'maxrects-baf',
  'skyline',
];

function getRotatedAabbSize(widthMm: number, heightMm: number, rotationDeg: number): { readonly w: number; readonly h: number } {
  const rad = (normalizeAngleDeg(rotationDeg) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return {
    w: widthMm * cos + heightMm * sin,
    h: widthMm * sin + heightMm * cos,
  };
}

function getAllowedOrientations(
  item: PackItemInput,
  indexOnBin: number,
): readonly { readonly w: number; readonly h: number; readonly rotationDeg: number }[] {
  const w = Math.max(1, item.widthMm);
  const h = Math.max(1, item.heightMm);

  if (item.lockOrientation) {
    const rot = normalizeAngleDeg(item.currentRotationDeg);
    const aabb = getRotatedAabbSize(w, h, rot);
    return [
      {
        w: aabb.w,
        h: aabb.h,
        rotationDeg: rot,
      },
    ];
  }

  // Allow 0/180 (same footprint) and 90/270 (swapped footprint) — never mirrored!
  const keepRot = indexOnBin % 2 === 1 ? 180 : 0;
  const turnRot = indexOnBin % 2 === 1 ? 270 : 90;
  if (Math.abs(w - h) < 0.05) {
    return [{ w, h, rotationDeg: keepRot }];
  }
  return [
    { w, h, rotationDeg: keepRot },
    { w: h, h: w, rotationDeg: turnRot },
  ];
}

function sortItems(items: readonly PackItemInput[], order: SortOrderName): PackItemInput[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const areaA = a.widthMm * a.heightMm;
    const areaB = b.widthMm * b.heightMm;
    const maxA = Math.max(a.widthMm, a.heightMm);
    const maxB = Math.max(b.widthMm, b.heightMm);
    const perimA = a.widthMm + a.heightMm;
    const perimB = b.widthMm + b.heightMm;

    switch (order) {
      case 'area-desc':
        return areaB - areaA || maxB - maxA || a.id.localeCompare(b.id);
      case 'maxside-desc':
        return maxB - maxA || areaB - areaA || a.id.localeCompare(b.id);
      case 'perimeter-desc':
        return perimB - perimA || areaB - areaA || a.id.localeCompare(b.id);
      case 'width-desc':
        return b.widthMm - a.widthMm || b.heightMm - a.heightMm || a.id.localeCompare(b.id);
      case 'height-desc':
        return b.heightMm - a.heightMm || b.widthMm - a.widthMm || a.id.localeCompare(b.id);
      case 'aspect-desc': {
        const aspectA = maxA / Math.max(0.1, Math.min(a.widthMm, a.heightMm));
        const aspectB = maxB / Math.max(0.1, Math.min(b.widthMm, b.heightMm));
        return aspectB - aspectA || areaB - areaA || a.id.localeCompare(b.id);
      }
    }
  });
  return copy;
}

// --- MaxRects Bin ---

interface MaxRectsBin {
  readonly binW: number;
  readonly binH: number;
  freeRects: ExpandedRect[];
  placed: PackedPlacement[];
}

function rectsIntersect(a: ExpandedRect, b: ExpandedRect): boolean {
  return (
    a.x < b.x + b.w - 1e-6 &&
    a.x + a.w > b.x + 1e-6 &&
    a.y < b.y + b.h - 1e-6 &&
    a.y + a.h > b.y + 1e-6
  );
}

function isContainedIn(a: ExpandedRect, b: ExpandedRect): boolean {
  return (
    a.x >= b.x - 1e-6 &&
    a.y >= b.y - 1e-6 &&
    a.x + a.w <= b.x + b.w + 1e-6 &&
    a.y + a.h <= b.y + b.h + 1e-6
  );
}

function splitFreeRects(freeRects: ExpandedRect[], used: ExpandedRect): ExpandedRect[] {
  const next: ExpandedRect[] = [];
  for (const free of freeRects) {
    if (!rectsIntersect(free, used)) {
      next.push(free);
      continue;
    }
    if (used.x > free.x + 1e-6) {
      next.push({ x: free.x, y: free.y, w: used.x - free.x, h: free.h });
    }
    if (used.x + used.w < free.x + free.w - 1e-6) {
      next.push({
        x: used.x + used.w,
        y: free.y,
        w: free.x + free.w - (used.x + used.w),
        h: free.h,
      });
    }
    if (used.y > free.y + 1e-6) {
      next.push({ x: free.x, y: free.y, w: free.w, h: used.y - free.y });
    }
    if (used.y + used.h < free.y + free.h - 1e-6) {
      next.push({
        x: free.x,
        y: used.y + used.h,
        w: free.w,
        h: free.y + free.h - (used.y + used.h),
      });
    }
  }

  // Prune redundant contained free rects
  const pruned: ExpandedRect[] = [];
  for (let i = 0; i < next.length; i += 1) {
    const r = next[i];
    if (r.w <= 1e-4 || r.h <= 1e-4) continue;
    let contained = false;
    for (let j = 0; j < next.length; j += 1) {
      if (i !== j && isContainedIn(r, next[j])) {
        if (
          j < i ||
          Math.abs(r.x - next[j].x) > 1e-5 ||
          Math.abs(r.y - next[j].y) > 1e-5 ||
          Math.abs(r.w - next[j].w) > 1e-5 ||
          Math.abs(r.h - next[j].h) > 1e-5
        ) {
          contained = true;
          break;
        }
      }
    }
    if (!contained) pruned.push(r);
  }
  return pruned;
}

function findBestMaxRectsCandidate(
  bin: MaxRectsBin,
  item: PackItemInput,
  gapMm: number,
  heuristic: Exclude<HeuristicName, 'skyline'>,
): CandidatePlacement | null {
  const orientations = getAllowedOrientations(item, bin.placed.length);
  let best: CandidatePlacement | null = null;

  for (const free of bin.freeRects) {
    for (const ori of orientations) {
      const expW = ori.w + gapMm;
      const expH = ori.h + gapMm;
      if (expW > free.w + 1e-6 || expH > free.h + 1e-6) continue;

      const leftoverHoriz = Math.max(0, free.w - expW);
      const leftoverVert = Math.max(0, free.h - expH);
      const shortSide = Math.min(leftoverHoriz, leftoverVert);
      const longSide = Math.max(leftoverHoriz, leftoverVert);
      const areaFit = free.w * free.h - expW * expH;

      let primaryScore = shortSide;
      let secondaryScore = longSide;
      if (heuristic === 'maxrects-blsf') {
        primaryScore = longSide;
        secondaryScore = shortSide;
      } else if (heuristic === 'maxrects-baf') {
        primaryScore = areaFit;
        secondaryScore = shortSide;
      }

      if (
        !best ||
        primaryScore < best.primaryScore - 1e-6 ||
        (Math.abs(primaryScore - best.primaryScore) <= 1e-6 &&
          (secondaryScore < best.secondaryScore - 1e-6 ||
            (Math.abs(secondaryScore - best.secondaryScore) <= 1e-6 &&
              (free.y < best.y - 1e-6 || (Math.abs(free.y - best.y) <= 1e-6 && free.x < best.x)))))
      ) {
        best = {
          x: free.x,
          y: free.y,
          w: ori.w,
          h: ori.h,
          rotationDeg: ori.rotationDeg,
          primaryScore,
          secondaryScore,
        };
      }
    }
  }

  return best;
}

// --- Skyline Bin ---

interface SkylineNode {
  x: number;
  y: number;
  w: number;
}

interface SkylineBin {
  readonly binW: number;
  readonly binH: number;
  skyline: SkylineNode[];
  placed: PackedPlacement[];
}

function skylineRectangleFits(
  skyline: readonly SkylineNode[],
  index: number,
  w: number,
  h: number,
  binW: number,
  binH: number,
): { fits: boolean; y: number; wastedArea: number } {
  const x = skyline[index].x;
  if (x + w > binW + 1e-6) {
    return { fits: false, y: 0, wastedArea: Infinity };
  }
  let widthLeft = w;
  let i = index;
  let y = skyline[index].y;
  while (widthLeft > 1e-6) {
    if (i >= skyline.length) {
      return { fits: false, y: 0, wastedArea: Infinity };
    }
    if (skyline[i].y > y) {
      y = skyline[i].y;
    }
    if (y + h > binH + 1e-6) {
      return { fits: false, y: 0, wastedArea: Infinity };
    }
    widthLeft -= skyline[i].w;
    i += 1;
  }

  // Compute wasted gap area underneath the candidate rectangle
  let wastedArea = 0;
  let remW = w;
  let j = index;
  while (remW > 1e-6 && j < skyline.length) {
    const segW = Math.min(remW, skyline[j].w);
    wastedArea += segW * Math.max(0, y - skyline[j].y);
    remW -= segW;
    j += 1;
  }

  return { fits: true, y, wastedArea };
}

function updateSkyline(
  skyline: SkylineNode[],
  index: number,
  x: number,
  y: number,
  w: number,
  h: number,
): SkylineNode[] {
  const next = skyline.map((n) => ({ ...n }));
  next.splice(index, 0, { x, y: y + h, w });

  for (let i = index + 1; i < next.length; i += 1) {
    const prevRight = next[i - 1].x + next[i - 1].w;
    if (next[i].x < prevRight - 1e-6) {
      const shrink = prevRight - next[i].x;
      if (next[i].w <= shrink + 1e-6) {
        next.splice(i, 1);
        i -= 1;
      } else {
        next[i].x += shrink;
        next[i].w -= shrink;
        break;
      }
    } else {
      break;
    }
  }

  // Merge adjacent equal-Y segments
  for (let i = 0; i < next.length - 1; i += 1) {
    if (Math.abs(next[i].y - next[i + 1].y) <= 1e-5) {
      next[i].w += next[i + 1].w;
      next.splice(i + 1, 1);
      i -= 1;
    }
  }

  return next;
}

function findBestSkylineCandidate(
  bin: SkylineBin,
  item: PackItemInput,
  gapMm: number,
): (CandidatePlacement & { readonly skylineIndex: number }) | null {
  const orientations = getAllowedOrientations(item, bin.placed.length);
  let best: (CandidatePlacement & { readonly skylineIndex: number }) | null = null;

  for (let i = 0; i < bin.skyline.length; i += 1) {
    for (const ori of orientations) {
      const expW = ori.w + gapMm;
      const expH = ori.h + gapMm;
      const fit = skylineRectangleFits(bin.skyline, i, expW, expH, bin.binW, bin.binH);
      if (!fit.fits) continue;

      const topY = fit.y + expH;
      if (
        !best ||
        topY < best.primaryScore - 1e-6 ||
        (Math.abs(topY - best.primaryScore) <= 1e-6 &&
          (fit.wastedArea < best.secondaryScore - 1e-6 ||
            (Math.abs(fit.wastedArea - best.secondaryScore) <= 1e-6 && bin.skyline[i].x < best.x)))
      ) {
        best = {
          x: bin.skyline[i].x,
          y: fit.y,
          w: ori.w,
          h: ori.h,
          rotationDeg: ori.rotationDeg,
          primaryScore: topY,
          secondaryScore: fit.wastedArea,
          skylineIndex: i,
        };
      }
    }
  }

  return best;
}

function runSinglePack(
  items: readonly PackItemInput[],
  config: PackConfig,
  heuristic: HeuristicName,
  sortOrder: SortOrderName,
): PackResult {
  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);
  const binW = usableW + config.gapMm;
  const binH = usableH + config.gapMm;
  const ordered = sortItems(items, sortOrder);

  const placements: PackedPlacement[] = [];

  if (heuristic === 'skyline') {
    const bins: SkylineBin[] = [];
    const createSkylineBin = (): SkylineBin => ({
      binW,
      binH,
      skyline: [{ x: 0, y: 0, w: binW }],
      placed: [],
    });

    for (const item of ordered) {
      let placed = false;
      for (let b = 0; b < bins.length; b += 1) {
        const cand = findBestSkylineCandidate(bins[b], item, config.gapMm);
        if (cand) {
          bins[b].skyline = updateSkyline(
            bins[b].skyline,
            cand.skylineIndex,
            cand.x,
            cand.y,
            cand.w + config.gapMm,
            cand.h + config.gapMm,
          );
          const p: PackedPlacement = {
            id: item.id,
            pageIndex: b,
            xMm: Math.round((config.marginMm + cand.x) * 10) / 10,
            yMm: Math.round((config.marginMm + cand.y) * 10) / 10,
            widthMm: cand.w === item.widthMm ? item.widthMm : item.heightMm,
            heightMm: cand.h === item.heightMm ? item.heightMm : item.widthMm,
            rotationDeg: cand.rotationDeg,
          };
          bins[b].placed.push(p);
          placements.push(p);
          placed = true;
          break;
        }
      }

      if (!placed) {
        const newBin = createSkylineBin();
        const bIdx = bins.length;
        bins.push(newBin);
        const cand = findBestSkylineCandidate(newBin, item, config.gapMm);
        if (cand) {
          newBin.skyline = updateSkyline(
            newBin.skyline,
            cand.skylineIndex,
            cand.x,
            cand.y,
            cand.w + config.gapMm,
            cand.h + config.gapMm,
          );
          const p: PackedPlacement = {
            id: item.id,
            pageIndex: bIdx,
            xMm: Math.round((config.marginMm + cand.x) * 10) / 10,
            yMm: Math.round((config.marginMm + cand.y) * 10) / 10,
            widthMm: cand.w === item.widthMm ? item.widthMm : item.heightMm,
            heightMm: cand.h === item.heightMm ? item.heightMm : item.widthMm,
            rotationDeg: cand.rotationDeg,
          };
          newBin.placed.push(p);
          placements.push(p);
        } else {
          // Oversized item fallback onto its own page at margin corner
          const p: PackedPlacement = {
            id: item.id,
            pageIndex: bIdx,
            xMm: config.marginMm,
            yMm: config.marginMm,
            widthMm: item.widthMm,
            heightMm: item.heightMm,
            rotationDeg: item.lockOrientation ? normalizeAngleDeg(item.currentRotationDeg) : 0,
          };
          newBin.placed.push(p);
          placements.push(p);
        }
      }
    }
  } else {
    const bins: MaxRectsBin[] = [];
    const createMaxRectsBin = (pageIndex: number): MaxRectsBin => {
      let freeRects: ExpandedRect[] = [{ x: 0, y: 0, w: binW, h: binH }];
      const pageObstacles = resolvePageObstacles(config, pageIndex);
      for (const obs of pageObstacles) {
        if (obs.widthMm <= 0 || obs.heightMm <= 0) continue;
        const left = Math.max(0, obs.xMm - config.marginMm);
        const top = Math.max(0, obs.yMm - config.marginMm);
        const right = Math.min(binW, obs.xMm + obs.widthMm - config.marginMm + config.gapMm);
        const bottom = Math.min(binH, obs.yMm + obs.heightMm - config.marginMm + config.gapMm);
        if (right > left + 1e-4 && bottom > top + 1e-4) {
          freeRects = splitFreeRects(freeRects, {
            x: left,
            y: top,
            w: right - left,
            h: bottom - top,
          });
        }
      }
      return {
        binW,
        binH,
        freeRects,
        placed: [],
      };
    };

    for (const item of ordered) {
      let placed = false;
      for (let b = 0; b < bins.length; b += 1) {
        const cand = findBestMaxRectsCandidate(bins[b], item, config.gapMm, heuristic);
        if (cand) {
          bins[b].freeRects = splitFreeRects(bins[b].freeRects, {
            x: cand.x,
            y: cand.y,
            w: cand.w + config.gapMm,
            h: cand.h + config.gapMm,
          });
          const p: PackedPlacement = {
            id: item.id,
            pageIndex: b,
            xMm: Math.round((config.marginMm + cand.x) * 10) / 10,
            yMm: Math.round((config.marginMm + cand.y) * 10) / 10,
            widthMm: item.widthMm,
            heightMm: item.heightMm,
            rotationDeg: cand.rotationDeg,
          };
          bins[b].placed.push(p);
          placements.push(p);
          placed = true;
          break;
        }
      }

      if (!placed) {
        const bIdx = bins.length;
        const newBin = createMaxRectsBin(bIdx);
        bins.push(newBin);
        const cand = findBestMaxRectsCandidate(newBin, item, config.gapMm, heuristic);
        if (cand) {
          newBin.freeRects = splitFreeRects(newBin.freeRects, {
            x: cand.x,
            y: cand.y,
            w: cand.w + config.gapMm,
            h: cand.h + config.gapMm,
          });
          const p: PackedPlacement = {
            id: item.id,
            pageIndex: bIdx,
            xMm: Math.round((config.marginMm + cand.x) * 10) / 10,
            yMm: Math.round((config.marginMm + cand.y) * 10) / 10,
            widthMm: item.widthMm,
            heightMm: item.heightMm,
            rotationDeg: cand.rotationDeg,
          };
          newBin.placed.push(p);
          placements.push(p);
        } else {
          const p: PackedPlacement = {
            id: item.id,
            pageIndex: bIdx,
            xMm: config.marginMm,
            yMm: config.marginMm,
            widthMm: item.widthMm,
            heightMm: item.heightMm,
            rotationDeg: item.lockOrientation ? normalizeAngleDeg(item.currentRotationDeg) : 0,
          };
          newBin.placed.push(p);
          placements.push(p);
        }
      }
    }
  }

  // Note: placements stored widthMm/heightMm as unrotated sticker size!
  // Let's double-check: in MaxRects above, if cand.rotationDeg was 90/270, widthMm/heightMm on placement
  // MUST remain unrotated (item.widthMm, item.heightMm) because SheetCanvas rotates around center by rotationDeg!
  // Wait: in Skyline above, widthMm/heightMm was assigned swapped by mistake — let's ensure ALL placements
  // store unrotated (item.widthMm, item.heightMm) + rotationDeg!
  const itemLookup = new Map<string, PackItemInput>(items.map((it) => [it.id, it]));
  const normalizedPlacements: PackedPlacement[] = placements.map((p) => {
    const src = itemLookup.get(p.id);
    if (!src) return p;
    const aabb = getRotatedAabbSize(src.widthMm, src.heightMm, p.rotationDeg);
    return {
      ...p,
      widthMm: src.widthMm,
      heightMm: src.heightMm,
      xMm: Math.round((p.xMm + (aabb.w - src.widthMm) / 2) * 10) / 10,
      yMm: Math.round((p.yMm + (aabb.h - src.heightMm) / 2) * 10) / 10,
    };
  });

  const pageCount = Math.max(
    1,
    normalizedPlacements.reduce((acc, p) => Math.max(acc, p.pageIndex + 1), 0),
  );
  const usableArea = usableW * usableH;
  const perPageArea = new Array<number>(pageCount).fill(0);
  for (const p of normalizedPlacements) {
    perPageArea[p.pageIndex] += p.widthMm * p.heightMm;
  }

  const perPageFillPct = perPageArea.map((area) =>
    Math.min(100, Math.round((area / usableArea) * 1000) / 10),
  );
  const totalStickerArea = perPageArea.reduce((a, b) => a + b, 0);
  const paperUsedPct = Math.min(
    100,
    Math.round((totalStickerArea / (pageCount * usableArea)) * 1000) / 10,
  );
  const lastPageUsedAreaMm2 = perPageArea[pageCount - 1] ?? 0;

  return {
    placements: normalizedPlacements,
    pageCount,
    perPageFillPct,
    paperUsedPct,
    paperSavedPct: 0,
    lastPageUsedAreaMm2,
    heuristic,
    sortOrder,
  };
}

function computeLastPageMaxY(
  placements: readonly PackedPlacement[],
  pageCount: number,
  marginMm: number,
): number {
  let maxY = 0;
  for (const p of placements) {
    if (p.pageIndex === pageCount - 1) {
      const aabb = getRotatedAabbSize(p.widthMm, p.heightMm, p.rotationDeg);
      const effTop = p.yMm + (p.heightMm - aabb.h) / 2;
      maxY = Math.max(maxY, effTop - marginMm + aabb.h);
    }
  }
  return maxY;
}

/**
 * Naive single-orientation row baseline used to report real paper saved % vs unoptimized packing.
 */
function computeBaselinePagesAndArea(
  items: readonly PackItemInput[],
  config: PackConfig,
): { readonly pages: number; readonly usedPaperArea: number } {
  if (items.length === 0) return { pages: 1, usedPaperArea: 0 };
  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);
  const usableArea = usableW * usableH;

  let pages = 1;
  let cx = 0;
  let cy = 0;
  let rowH = 0;
  let lastRowMaxY = 0;

  for (const item of items) {
    const aabb = getRotatedAabbSize(item.widthMm, item.heightMm, item.currentRotationDeg);
    const w = aabb.w;
    const h = aabb.h;

    if (cx > 0 && cx + config.gapMm + w > usableW + 1e-6) {
      cy += rowH + config.gapMm;
      cx = 0;
      rowH = 0;
    }
    if (cy > 0 && cy + h > usableH + 1e-6) {
      pages += 1;
      cx = 0;
      cy = 0;
      rowH = 0;
      lastRowMaxY = 0;
    }
    cx += (cx > 0 ? config.gapMm : 0) + w;
    rowH = Math.max(rowH, h);
    lastRowMaxY = Math.max(lastRowMaxY, cy + rowH);
  }

  const usedPaperArea = (pages - 1) * usableArea + usableW * Math.min(usableH, lastRowMaxY);
  return { pages, usedPaperArea };
}

export function packStickersMultiStart(
  items: readonly PackItemInput[],
  config: PackConfig,
): PackResult {
  if (items.length === 0) {
    return {
      placements: [],
      pageCount: 1,
      perPageFillPct: [0],
      paperUsedPct: 0,
      paperSavedPct: 0,
      lastPageUsedAreaMm2: 0,
      heuristic: 'maxrects-bssf',
      sortOrder: 'area-desc',
    };
  }

  const hasObstacles =
    Boolean(config.obstacles && config.obstacles.length > 0) ||
    Boolean(
      config.obstaclesByPageIndex &&
        Object.values(config.obstaclesByPageIndex).some((list) => list.length > 0),
    );
  const heuristicsToTry = hasObstacles
    ? HEURISTICS.filter((h) => h !== 'skyline')
    : HEURISTICS;

  let best: PackResult | null = null;
  let bestLastMaxY = Infinity;

  for (const heuristic of heuristicsToTry) {
    for (const sortOrder of SORT_ORDERS) {
      const candidate = runSinglePack(items, config, heuristic, sortOrder);
      const candLastMaxY = computeLastPageMaxY(
        candidate.placements,
        candidate.pageCount,
        config.marginMm,
      );
      if (
        !best ||
        candidate.pageCount < best.pageCount ||
        (candidate.pageCount === best.pageCount &&
          (candidate.lastPageUsedAreaMm2 < best.lastPageUsedAreaMm2 - 1e-3 ||
            (Math.abs(candidate.lastPageUsedAreaMm2 - best.lastPageUsedAreaMm2) <= 1e-3 &&
              candLastMaxY < bestLastMaxY - 1e-3)))
      ) {
        best = candidate;
        bestLastMaxY = candLastMaxY;
      }
    }
  }

  const winner = best!;
  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);
  const usableArea = usableW * usableH;

  const packedFootprintArea =
    (winner.pageCount - 1) * usableArea + usableW * Math.min(usableH, bestLastMaxY);
  const baseline = computeBaselinePagesAndArea(items, config);
  const savedPct =
    baseline.usedPaperArea > 0
      ? Math.max(
          0,
          Math.min(
            99,
            Math.round(((baseline.usedPaperArea - packedFootprintArea) / baseline.usedPaperArea) * 1000) /
              10,
          ),
        )
      : 0;

  return {
    ...winner,
    paperSavedPct: savedPct,
  };
}

export function computeSheetFillStats(
  placements: readonly { readonly widthMm: number; readonly heightMm: number }[],
  config: PackConfig,
): { readonly fillPct: number; readonly usedAreaMm2: number; readonly usableAreaMm2: number } {
  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);
  const usableAreaMm2 = usableW * usableH;
  const usedAreaMm2 = placements.reduce((sum, p) => sum + p.widthMm * p.heightMm, 0);
  const fillPct = Math.min(100, Math.round((usedAreaMm2 / usableAreaMm2) * 1000) / 10);
  return { fillPct, usedAreaMm2, usableAreaMm2 };
}

export interface LivePageInput {
  readonly placements: readonly {
    readonly id: string;
    readonly xMm: number;
    readonly yMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
    readonly rotationDeg: number;
  }[];
  readonly pageWidthMm: number;
  readonly pageHeightMm: number;
  readonly marginMm: number;
  readonly gapMm: number;
}

export function computeLivePaperStats(
  pages: readonly LivePageInput[],
  savedOverridePct?: number,
): {
  readonly perPageFillPct: readonly number[];
  readonly paperUsedPct: number;
  readonly paperSavedPct: number;
} {
  if (pages.length === 0) {
    return { perPageFillPct: [0], paperUsedPct: 0, paperSavedPct: 0 };
  }

  let totalUsedArea = 0;
  let totalUsableArea = 0;
  const perPageFillPct: number[] = [];

  for (const page of pages) {
    const usableW = Math.max(1, page.pageWidthMm - page.marginMm * 2);
    const usableH = Math.max(1, page.pageHeightMm - page.marginMm * 2);
    const usableArea = usableW * usableH;
    const usedArea = page.placements.reduce((sum, p) => sum + p.widthMm * p.heightMm, 0);
    totalUsedArea += usedArea;
    totalUsableArea += usableArea;
    perPageFillPct.push(Math.min(100, Math.round((usedArea / usableArea) * 1000) / 10));
  }

  const paperUsedPct =
    totalUsableArea > 0
      ? Math.min(100, Math.round((totalUsedArea / totalUsableArea) * 1000) / 10)
      : 0;

  if (savedOverridePct !== undefined) {
    return { perPageFillPct, paperUsedPct, paperSavedPct: savedOverridePct };
  }

  const allItems: PackItemInput[] = pages.flatMap((page) =>
    page.placements.map((p) => ({
      id: p.id,
      widthMm: p.widthMm,
      heightMm: p.heightMm,
      currentRotationDeg: p.rotationDeg,
      lockOrientation: false,
    })),
  );

  if (allItems.length === 0) {
    return { perPageFillPct, paperUsedPct, paperSavedPct: 0 };
  }

  const lastPage = pages[pages.length - 1];
  const lastUsableW = Math.max(1, lastPage.pageWidthMm - lastPage.marginMm * 2);
  const lastUsableH = Math.max(1, lastPage.pageHeightMm - lastPage.marginMm * 2);
  let lastPageMaxY = 0;
  for (const p of lastPage.placements) {
    const aabb = getRotatedAabbSize(p.widthMm, p.heightMm, p.rotationDeg);
    const effTop = p.yMm + (p.heightMm - aabb.h) / 2;
    lastPageMaxY = Math.max(lastPageMaxY, effTop - lastPage.marginMm + aabb.h);
  }
  const priorUsableArea = totalUsableArea - lastUsableW * lastUsableH;
  const currentFootprint = priorUsableArea + lastUsableW * Math.min(lastUsableH, lastPageMaxY);

  const baseline = computeBaselinePagesAndArea(allItems, {
    pageWidthMm: lastPage.pageWidthMm,
    pageHeightMm: lastPage.pageHeightMm,
    marginMm: lastPage.marginMm,
    gapMm: lastPage.gapMm,
  });

  const paperSavedPct =
    baseline.usedPaperArea > 0
      ? Math.max(
          0,
          Math.min(
            99,
            Math.round(((baseline.usedPaperArea - currentFootprint) / baseline.usedPaperArea) * 1000) / 10,
          ),
        )
      : 0;

  return { perPageFillPct, paperUsedPct, paperSavedPct };
}
