import {
  packStickersMultiStart,
  resolvePageObstacles,
  type PackConfig,
  type PackItemInput,
  type PackedPlacement,
  type PackResult,
  type SheetObstacleMm,
} from './packer';
import {
  doRectsOverlapMm,
  getRotatedBoundsMm,
  isOutsideMargins,
  normalizeAngleDeg,
  type RectMm,
} from './sheetGeometry';
import { computeBorderMapping, computeEuclideanDistanceField } from './stickerContour';

export const RASTER_CELL_MM = 0.5;

export type PackEffortLevel = 'instant' | 'balanced' | 'maximum';

export interface ContourMaskInput {
  readonly width: number;
  readonly height: number;
  readonly alpha: Uint8Array;
  readonly isTransparent?: boolean;
}

export interface ContourPackItemInput extends PackItemInput {
  readonly inboxId?: string;
  readonly whiteBorderMm?: number;
  readonly contourMask?: ContourMaskInput;
}

export class PackCancelledError extends Error {
  constructor() {
    super('Packing cancelled');
    this.name = 'PackCancelledError';
  }
}

export interface RasterShapeMask {
  readonly cols: number;
  readonly rows: number;
  readonly wordsPerRow: number;
  readonly bits: Uint32Array;
  readonly dilatedBits: Uint32Array;
  readonly dilatedPadCells: number;
  readonly shiftedBits: readonly Uint32Array[]; // 32 pre-shifted bitsets (for bitShift 0..31)
  readonly solidCells: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly rotationDeg: number;
  /** Offset in mm from top-left of AABB of rotated rect to top-left of raster grid */
  readonly boundsMinX: number;
  readonly boundsMinY: number;
}

export interface OccupancyGrid {
  readonly cols: number;
  readonly rows: number;
  readonly wordsPerRow: number;
  readonly cellSizeMm: number;
  readonly usableW: number;
  readonly usableH: number;
  readonly exactBits: Uint32Array;
  readonly blockedBits: Uint32Array;
  maxUsedRow: number;
}

export function createOccupancyGrid(
  usableW: number,
  usableH: number,
  cellSizeMm: number = RASTER_CELL_MM,
): OccupancyGrid {
  const cols = Math.max(1, Math.ceil(usableW / cellSizeMm));
  const rows = Math.max(1, Math.ceil(usableH / cellSizeMm));
  const wordsPerRow = Math.ceil(cols / 32);
  return {
    cols,
    rows,
    wordsPerRow,
    cellSizeMm,
    usableW,
    usableH,
    exactBits: new Uint32Array(rows * wordsPerRow),
    blockedBits: new Uint32Array(rows * wordsPerRow),
    maxUsedRow: 0,
  };
}

export function stampObstaclesOnGrid(
  grid: OccupancyGrid,
  obstacles: readonly SheetObstacleMm[],
  marginMm: number,
  gapMm: number,
): void {
  const cell = grid.cellSizeMm;
  for (const obs of obstacles) {
    if (obs.widthMm <= 0 || obs.heightMm <= 0) continue;
    const exactMinC = Math.max(0, Math.floor((obs.xMm - marginMm) / cell));
    const exactMaxC = Math.min(grid.cols - 1, Math.ceil((obs.xMm + obs.widthMm - marginMm) / cell) - 1);
    const exactMinR = Math.max(0, Math.floor((obs.yMm - marginMm) / cell));
    const exactMaxR = Math.min(grid.rows - 1, Math.ceil((obs.yMm + obs.heightMm - marginMm) / cell) - 1);

    for (let r = exactMinR; r <= exactMaxR; r += 1) {
      const off = r * grid.wordsPerRow;
      for (let c = exactMinC; c <= exactMaxC; c += 1) {
        grid.exactBits[off + (c >>> 5)] |= (1 << (c & 31)) >>> 0;
      }
    }

    const blkMinC = Math.max(0, Math.floor((obs.xMm - gapMm - marginMm) / cell));
    const blkMaxC = Math.min(grid.cols - 1, Math.ceil((obs.xMm + obs.widthMm + gapMm - marginMm) / cell) - 1);
    const blkMinR = Math.max(0, Math.floor((obs.yMm - gapMm - marginMm) / cell));
    const blkMaxR = Math.min(grid.rows - 1, Math.ceil((obs.yMm + obs.heightMm + gapMm - marginMm) / cell) - 1);

    for (let r = blkMinR; r <= blkMaxR; r += 1) {
      const off = r * grid.wordsPerRow;
      for (let c = blkMinC; c <= blkMaxC; c += 1) {
        grid.blockedBits[off + (c >>> 5)] |= (1 << (c & 31)) >>> 0;
      }
    }

    grid.maxUsedRow = Math.max(grid.maxUsedRow, Math.min(grid.rows, blkMaxR + 1));
  }
}

function buildShiftedBitsets(
  bits: Uint32Array,
  cols: number,
  rows: number,
  wordsPerRow: number,
): Uint32Array[] {
  const shifted: Uint32Array[] = new Array(32);
  const shiftedWordsPerRow = wordsPerRow + 1;

  for (let shift = 0; shift < 32; shift += 1) {
    const buf = new Uint32Array(rows * shiftedWordsPerRow);
    for (let r = 0; r < rows; r += 1) {
      const srcOff = r * wordsPerRow;
      const dstOff = r * shiftedWordsPerRow;
      if (shift === 0) {
        for (let w = 0; w < wordsPerRow; w += 1) {
          buf[dstOff + w] = bits[srcOff + w];
        }
      } else {
        for (let w = 0; w < wordsPerRow; w += 1) {
          const word = bits[srcOff + w];
          buf[dstOff + w] |= (word << shift) >>> 0;
          buf[dstOff + w + 1] |= word >>> (32 - shift);
        }
      }
    }
    shifted[shift] = buf;
  }

  void cols;
  return shifted;
}

/**
 * Rasterizes a sticker (with optional irregular contour mask, white border, and rotation)
 * onto a `cellSizeMm` binary bitset plus its `gapMm`-dilated blocking bitset.
 */
export function rasterizeStickerMask(
  widthMm: number,
  heightMm: number,
  rotationDeg: number,
  gapMm: number,
  contourMask?: ContourMaskInput,
  whiteBorderMm: number = 0,
  cellSizeMm: number = RASTER_CELL_MM,
): RasterShapeMask {
  const normRot = normalizeAngleDeg(rotationDeg);
  const rotBounds = getRotatedBoundsMm({
    xMm: 0,
    yMm: 0,
    widthMm,
    heightMm,
    rotationDeg: normRot,
  });
  const aabbW = Math.max(cellSizeMm, rotBounds.maxX - rotBounds.minX);
  const aabbH = Math.max(cellSizeMm, rotBounds.maxY - rotBounds.minY);

  const cols = Math.max(1, Math.ceil(aabbW / cellSizeMm));
  const rows = Math.max(1, Math.ceil(aabbH / cellSizeMm));
  const wordsPerRow = Math.ceil(cols / 32);

  const rad = (-normRot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cxMm = widthMm / 2;
  const cyMm = heightMm / 2;

  const hasMask =
    contourMask !== undefined &&
    contourMask.width > 0 &&
    contourMask.height > 0 &&
    contourMask.alpha.length >= contourMask.width * contourMask.height &&
    contourMask.isTransparent !== false;

  const borderSpec = computeBorderMapping(
    widthMm,
    heightMm,
    whiteBorderMm,
    hasMask ? contourMask!.width : Math.round(widthMm * 4),
    hasMask ? contourMask!.height : Math.round(heightMm * 4),
  );

  // Build un-bordered inner foreground mask on the rotated cell grid first,
  // then apply exact Euclidean dilation for whiteBorderMm + gapMm!
  const fgGrid = new Uint8Array(cols * rows);
  let fgCount = 0;

  for (let r = 0; r < rows; r += 1) {
    const worldY = rotBounds.minY + (r + 0.5) * cellSizeMm;
    const dy = worldY - cyMm;
    for (let c = 0; c < cols; c += 1) {
      const worldX = rotBounds.minX + (c + 0.5) * cellSizeMm;
      const dx = worldX - cxMm;

      // Inverse rotate into local unrotated sticker coordinates [0..widthMm, 0..heightMm]
      const lx = cxMm + dx * cos - dy * sin;
      const ly = cyMm + dx * sin + dy * cos;

      if (lx < 0 || lx > widthMm || ly < 0 || ly > heightMm) continue;

      if (!hasMask) {
        if (
          borderSpec.whiteBorderMm > 0.05 &&
          (lx < borderSpec.padMm ||
            lx > widthMm - borderSpec.padMm ||
            ly < borderSpec.padMm ||
            ly > heightMm - borderSpec.padMm)
        ) {
          continue;
        }
        fgGrid[r * cols + c] = 1;
        fgCount += 1;
        continue;
      }

      const innerX = lx - borderSpec.padMm;
      const innerY = ly - borderSpec.padMm;
      if (
        innerX < 0 ||
        innerX > borderSpec.innerWidthMm ||
        innerY < 0 ||
        innerY > borderSpec.innerHeightMm
      ) {
        continue;
      }

      const mx = Math.min(
        contourMask!.width - 1,
        Math.max(0, Math.floor((innerX / borderSpec.innerWidthMm) * contourMask!.width)),
      );
      const my = Math.min(
        contourMask!.height - 1,
        Math.max(0, Math.floor((innerY / borderSpec.innerHeightMm) * contourMask!.height)),
      );
      if (contourMask!.alpha[my * contourMask!.width + mx] >= 96) {
        fgGrid[r * cols + c] = 1;
        fgCount += 1;
      }
    }
  }

  // Fallback if small sticker sample missed a thin feature
  if (fgCount === 0) {
    fgGrid.fill(1);
  }

  // Exact Euclidean distance on the rotated grid for whiteBorderMm & gapMm
  const borderCells = borderSpec.whiteBorderMm / cellSizeMm;
  const totalClearanceCells = (borderSpec.whiteBorderMm + Math.max(0, gapMm)) / cellSizeMm;

  const exactMask = new Uint8Array(cols * rows);
  const gapPadCells = Math.max(0, Math.ceil(totalClearanceCells + 0.5));
  const dCols = cols + gapPadCells * 2;
  const dRows = rows + gapPadCells * 2;
  const dWordsPerRow = Math.ceil(dCols / 32);

  let distField: Float32Array | null = null;
  if (borderCells > 0.05 || totalClearanceCells > 0.05) {
    const paddedFg = new Uint8Array(dCols * dRows);
    for (let r = 0; r < rows; r += 1) {
      const srcOff = r * cols;
      const dstOff = (r + gapPadCells) * dCols + gapPadCells;
      for (let c = 0; c < cols; c += 1) {
        paddedFg[dstOff + c] = fgGrid[srcOff + c];
      }
    }
    distField = computeEuclideanDistanceField(paddedFg, dCols, dRows);
  }

  const bits = new Uint32Array(rows * wordsPerRow);
  let solidCells = 0;

  for (let r = 0; r < rows; r += 1) {
    const rowOff = r * wordsPerRow;
    for (let c = 0; c < cols; c += 1) {
      const solid =
        distField && borderCells > 0.05
          ? distField[(r + gapPadCells) * dCols + (c + gapPadCells)] <= borderCells + 0.25
          : fgGrid[r * cols + c] > 0;
      if (solid) {
        exactMask[r * cols + c] = 1;
        bits[rowOff + (c >>> 5)] |= (1 << (c & 31)) >>> 0;
        solidCells += 1;
      }
    }
  }

  const dilatedBits = new Uint32Array(dRows * dWordsPerRow);
  if (distField && totalClearanceCells > 0.05) {
    for (let r = 0; r < dRows; r += 1) {
      const rowOff = r * dWordsPerRow;
      for (let c = 0; c < dCols; c += 1) {
        if (distField[r * dCols + c] <= totalClearanceCells + 0.25) {
          dilatedBits[rowOff + (c >>> 5)] |= (1 << (c & 31)) >>> 0;
        }
      }
    }
  } else {
    for (let r = 0; r < rows; r += 1) {
      const srcOff = r * wordsPerRow;
      const dstOff = (r + gapPadCells) * dWordsPerRow;
      for (let w = 0; w < wordsPerRow; w += 1) {
        dilatedBits[dstOff + w] = bits[srcOff + w];
      }
    }
  }

  const shiftedBits = buildShiftedBitsets(bits, cols, rows, wordsPerRow);

  return {
    cols,
    rows,
    wordsPerRow,
    bits,
    dilatedBits,
    dilatedPadCells: gapPadCells,
    shiftedBits,
    solidCells,
    widthMm,
    heightMm,
    rotationDeg: normRot,
    boundsMinX: rotBounds.minX,
    boundsMinY: rotBounds.minY,
  };
}

export function canPlaceMaskOnGrid(
  grid: OccupancyGrid,
  shape: RasterShapeMask,
  gx: number,
  gy: number,
): boolean {
  if (gx < 0 || gy < 0 || gx + shape.cols > grid.cols || gy + shape.rows > grid.rows) {
    return false;
  }

  const wordOffset = gx >>> 5;
  const bitShift = gx & 31;
  const shiftedMask = shape.shiftedBits[bitShift];
  const maskWordsPerRow = shape.wordsPerRow + 1;
  const maxWords = Math.min(maskWordsPerRow, grid.wordsPerRow - wordOffset);

  for (let r = 0; r < shape.rows; r += 1) {
    const pageOff = (gy + r) * grid.wordsPerRow + wordOffset;
    const maskOff = r * maskWordsPerRow;
    for (let w = 0; w < maxWords; w += 1) {
      if ((grid.blockedBits[pageOff + w] & shiftedMask[maskOff + w]) !== 0) {
        return false;
      }
    }
  }

  return true;
}

export function stampMaskOnGrid(
  grid: OccupancyGrid,
  shape: RasterShapeMask,
  gx: number,
  gy: number,
  gapMm: number,
): void {
  // Stamp exact bits
  const exactWordOffset = gx >>> 5;
  const exactBitShift = gx & 31;
  const exactShifted = shape.shiftedBits[exactBitShift];
  const exactMaskWords = shape.wordsPerRow + 1;

  for (let r = 0; r < shape.rows; r += 1) {
    const py = gy + r;
    if (py < 0 || py >= grid.rows) continue;
    const pageOff = py * grid.wordsPerRow + exactWordOffset;
    const maskOff = r * exactMaskWords;
    const maxW = Math.min(exactMaskWords, grid.wordsPerRow - exactWordOffset);
    for (let w = 0; w < maxW; w += 1) {
      grid.exactBits[pageOff + w] |= exactShifted[maskOff + w];
    }
  }

  // Stamp dilated bits using exact dilatedPadCells into blockedBits
  const pad = shape.dilatedPadCells;
  const dC = shape.cols + pad * 2;
  const dR = shape.rows + pad * 2;
  const dW = Math.ceil(dC / 32);
  const startX = gx - pad;
  const startY = gy - pad;

  for (let r = 0; r < dR; r += 1) {
    const py = startY + r;
    if (py < 0 || py >= grid.rows) continue;
    const pageRowOff = py * grid.wordsPerRow;
    const dRowOff = r * dW;
    for (let c = 0; c < dC; c += 1) {
      const px = startX + c;
      if (px < 0 || px >= grid.cols) continue;
      if ((shape.dilatedBits[dRowOff + (c >>> 5)] & (1 << (c & 31))) !== 0) {
        grid.blockedBits[pageRowOff + (px >>> 5)] |= (1 << (px & 31)) >>> 0;
      }
    }
  }

  grid.maxUsedRow = Math.max(grid.maxUsedRow, gy + shape.rows);
}

function getEffortAngles(item: ContourPackItemInput, effort: PackEffortLevel): readonly number[] {
  if (item.lockOrientation) {
    return [normalizeAngleDeg(item.currentRotationDeg)];
  }
  const hasContour = item.contourMask && item.contourMask.isTransparent !== false;
  if (effort === 'instant') {
    if (Math.abs(item.widthMm - item.heightMm) < 0.05 && !hasContour) {
      return [0];
    }
    return [0, 90, 180, 270];
  }
  if (effort === 'balanced') {
    return [0, 90, 180, 270, 45, 135, 225, 315, 30, 60, 120, 150, 210, 240, 300, 330];
  }
  return [
    0, 90, 180, 270,
    45, 135, 225, 315,
    15, 30, 60, 75, 105, 120, 150, 165,
    195, 210, 240, 255, 285, 300, 330, 345,
  ];
}

type ContourSortOrder = 'area-desc' | 'maxside-desc' | 'perimeter-desc' | 'solid-desc';

function sortContourItems(
  items: readonly ContourPackItemInput[],
  order: ContourSortOrder,
  prioritySet?: ReadonlySet<string>,
): ContourPackItemInput[] {
  const copy = [...items];
  copy.sort((a, b) => {
    const prioA = prioritySet?.has(a.id) ? 1 : 0;
    const prioB = prioritySet?.has(b.id) ? 1 : 0;
    if (prioA !== prioB) return prioB - prioA;

    const areaA = a.widthMm * a.heightMm;
    const areaB = b.widthMm * b.heightMm;
    const maxA = Math.max(a.widthMm, a.heightMm);
    const maxB = Math.max(b.widthMm, b.heightMm);
    const perimA = a.widthMm + a.heightMm;
    const perimB = b.widthMm + b.heightMm;
    if (order === 'maxside-desc') {
      return maxB - maxA || areaB - areaA || a.id.localeCompare(b.id);
    }
    if (order === 'perimeter-desc') {
      return perimB - perimA || areaB - areaA || a.id.localeCompare(b.id);
    }
    if (order === 'solid-desc') {
      return areaB - areaA || maxB - maxA || a.id.localeCompare(b.id);
    }
    return areaB - areaA || maxB - maxA || a.id.localeCompare(b.id);
  });
  return copy;
}

export interface ContourPackOptions {
  readonly effort?: PackEffortLevel;
  readonly cellSizeMm?: number;
  readonly priorityIds?: readonly string[];
  readonly isCancelled?: () => boolean;
  readonly onProgress?: (pct: number) => void;
  readonly yieldFn?: () => Promise<void>;
}

const defaultYield = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function packStickersContourAsync(
  items: readonly ContourPackItemInput[],
  config: PackConfig,
  options: ContourPackOptions = {},
): Promise<PackResult> {
  const effort: PackEffortLevel = options.effort ?? 'balanced';
  const cellSizeMm = options.cellSizeMm ?? RASTER_CELL_MM;
  const yieldFn = options.yieldFn ?? defaultYield;

  if (options.isCancelled?.()) {
    throw new PackCancelledError();
  }

  // Always compute fast rectangle multi-start fallback first!
  const rectFallback = packStickersMultiStart(items, config);
  options.onProgress?.(10);

  if (items.length === 0) {
    return rectFallback;
  }

  // For instant effort without contour transparency, rectangle packing is optimal & instantaneous.
  // Balanced and Maximum efforts test arbitrary angles (15/30/45/60 deg) even on solid boxes when beneficial.
  const anyTransparent = items.some(
    (it) => it.contourMask && it.contourMask.isTransparent !== false,
  );
  if (!anyTransparent && (effort === 'instant' || items.length > 18)) {
    options.onProgress?.(100);
    return rectFallback;
  }

  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);
  const usableArea = usableW * usableH;

  // Cache rasterized shapes across sort orders by item geometry key + angle
  const shapeCache = new Map<string, RasterShapeMask>();
  const getShape = (item: ContourPackItemInput, angleDeg: number): RasterShapeMask => {
    const maskKey = item.inboxId ?? item.id;
    const key = `${maskKey}:${item.widthMm.toFixed(1)}x${item.heightMm.toFixed(1)}:b${(item.whiteBorderMm ?? 0).toFixed(1)}:g${config.gapMm.toFixed(1)}:r${angleDeg}`;
    let cached = shapeCache.get(key);
    if (!cached) {
      cached = rasterizeStickerMask(
        item.widthMm,
        item.heightMm,
        angleDeg,
        config.gapMm,
        item.contourMask,
        item.whiteBorderMm ?? 0,
        cellSizeMm,
      );
      shapeCache.set(key, cached);
    }
    return cached;
  };

  const sortOrders: readonly ContourSortOrder[] =
    effort === 'instant'
      ? ['area-desc']
      : effort === 'balanced'
        ? ['area-desc', 'maxside-desc', 'perimeter-desc']
        : ['area-desc', 'maxside-desc', 'perimeter-desc', 'solid-desc'];

  const strideCells = effort === 'instant' ? 2 : 1;

  const prioritySet =
    options.priorityIds && options.priorityIds.length > 0 ? new Set(options.priorityIds) : undefined;

  let bestContourResult: PackResult | null = null;
  let bestContourLastMaxY = Infinity;

  let lastYieldTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maybeYield = async () => {
    if (options.isCancelled?.()) {
      throw new PackCancelledError();
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastYieldTime >= 16) {
      await yieldFn();
      lastYieldTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (options.isCancelled?.()) {
        throw new PackCancelledError();
      }
    }
  };

  for (let sIdx = 0; sIdx < sortOrders.length; sIdx += 1) {
    const order = sortOrders[sIdx];
    const ordered = sortContourItems(items, order, prioritySet);
    const grids: OccupancyGrid[] = [];
    const placements: PackedPlacement[] = [];

    for (let iIdx = 0; iIdx < ordered.length; iIdx += 1) {
      const item = ordered[iIdx];
      await maybeYield();

      const angles = getEffortAngles(item, effort);
      let bestSpot: {
        pageIndex: number;
        gx: number;
        gy: number;
        shape: RasterShapeMask;
        score: number;
      } | null = null;

      // Try existing pages in order
      for (let pageIdx = 0; pageIdx < grids.length; pageIdx += 1) {
        const grid = grids[pageIdx];
        const scanMaxY = Math.min(
          grid.rows - 1,
          grid.maxUsedRow + Math.ceil(Math.max(item.widthMm, item.heightMm) / cellSizeMm) + 2,
        );

        for (const angle of angles) {
          const shape = getShape(item, angle);
          if (shape.cols > grid.cols || shape.rows > grid.rows) continue;

          const maxGy = Math.min(grid.rows - shape.rows, scanMaxY);
          const maxGx = grid.cols - shape.cols;

          for (let gy = 0; gy <= maxGy; gy += strideCells) {
            // Early exit if this gy already exceeds bestSpot score
            if (bestSpot && bestSpot.pageIndex === pageIdx && gy + shape.rows > bestSpot.score + 4) {
              break;
            }
            for (let gx = 0; gx <= maxGx; gx += strideCells) {
              if (canPlaceMaskOnGrid(grid, shape, gx, gy)) {
                // Fine-snap upward/leftward by 1 cell if stride > 1
                let finalGx = gx;
                let finalGy = gy;
                if (strideCells > 1) {
                  while (finalGy > 0 && canPlaceMaskOnGrid(grid, shape, finalGx, finalGy - 1)) {
                    finalGy -= 1;
                  }
                  while (finalGx > 0 && canPlaceMaskOnGrid(grid, shape, finalGx - 1, finalGy)) {
                    finalGx -= 1;
                  }
                }
                const score = finalGy + shape.rows * 0.85 + finalGx * 0.08;
                if (!bestSpot || score < bestSpot.score) {
                  bestSpot = {
                    pageIndex: pageIdx,
                    gx: finalGx,
                    gy: finalGy,
                    shape,
                    score,
                  };
                }
                break; // First valid gx on this row is leftmost
              }
            }
          }
        }

        if (bestSpot) break; // Placed on earliest possible page
      }

      if (!bestSpot) {
        const pageIdx = grids.length;
        const newGrid = createOccupancyGrid(usableW, usableH, cellSizeMm);
        const pageObs = resolvePageObstacles(config, pageIdx);
        if (pageObs.length > 0) {
          stampObstaclesOnGrid(newGrid, pageObs, config.marginMm, config.gapMm);
        }
        grids.push(newGrid);

        for (const angle of angles) {
          const shape = getShape(item, angle);
          if (shape.cols > newGrid.cols || shape.rows > newGrid.rows) continue;
          const maxGy = newGrid.rows - shape.rows;
          const maxGx = newGrid.cols - shape.cols;
          for (let gy = 0; gy <= maxGy; gy += strideCells) {
            if (bestSpot && gy + shape.rows > bestSpot.score + 4) break;
            for (let gx = 0; gx <= maxGx; gx += strideCells) {
              if (canPlaceMaskOnGrid(newGrid, shape, gx, gy)) {
                const score = gy + shape.rows * 0.85 + gx * 0.08;
                if (!bestSpot || score < bestSpot.score) {
                  bestSpot = { pageIndex: pageIdx, gx, gy, shape, score };
                }
                break;
              }
            }
          }
        }

        // Oversized fallback on its own page
        if (!bestSpot) {
          const fallbackShape = getShape(item, angles[0]);
          const xMm = Math.round((config.marginMm - fallbackShape.boundsMinX) * 10) / 10;
          const yMm = Math.round((config.marginMm - fallbackShape.boundsMinY) * 10) / 10;
          placements.push({
            id: item.id,
            pageIndex: pageIdx,
            xMm,
            yMm,
            widthMm: item.widthMm,
            heightMm: item.heightMm,
            rotationDeg: fallbackShape.rotationDeg,
          });
          continue;
        }
      }

      const targetGrid = grids[bestSpot.pageIndex];
      stampMaskOnGrid(targetGrid, bestSpot.shape, bestSpot.gx, bestSpot.gy, config.gapMm);

      // Convert raster grid position back to unrotated placement (xMm, yMm)
      const aabbXMm = config.marginMm + bestSpot.gx * cellSizeMm;
      const aabbYMm = config.marginMm + bestSpot.gy * cellSizeMm;
      const xMm = Math.round((aabbXMm - bestSpot.shape.boundsMinX) * 10) / 10;
      const yMm = Math.round((aabbYMm - bestSpot.shape.boundsMinY) * 10) / 10;

      placements.push({
        id: item.id,
        pageIndex: bestSpot.pageIndex,
        xMm,
        yMm,
        widthMm: item.widthMm,
        heightMm: item.heightMm,
        rotationDeg: bestSpot.shape.rotationDeg,
      });

      const pctBase = 10 + Math.round(((sIdx * ordered.length + iIdx + 1) / (sortOrders.length * ordered.length)) * 85);
      options.onProgress?.(Math.min(95, pctBase));
    }

    const pageCount = Math.max(1, grids.length);
    const perPageArea = new Array<number>(pageCount).fill(0);
    for (const p of placements) {
      perPageArea[p.pageIndex] += p.widthMm * p.heightMm;
    }
    const perPageFillPct = perPageArea.map((area) =>
      Math.min(100, Math.round((area / usableArea) * 1000) / 10),
    );
    const totalArea = perPageArea.reduce((a, b) => a + b, 0);
    const paperUsedPct = Math.min(
      100,
      Math.round((totalArea / (pageCount * usableArea)) * 1000) / 10,
    );
    const lastPageUsedAreaMm2 = perPageArea[pageCount - 1] ?? 0;
    const candMaxY = computeContourLastPageMaxY(placements, config.marginMm);

    const candidateResult: PackResult = {
      placements,
      pageCount,
      perPageFillPct,
      paperUsedPct,
      paperSavedPct: rectFallback.paperSavedPct,
      lastPageUsedAreaMm2,
      heuristic: `contour-${effort}`,
      sortOrder: order,
    };

    if (
      !bestContourResult ||
      candidateResult.pageCount < bestContourResult.pageCount ||
      (candidateResult.pageCount === bestContourResult.pageCount && candMaxY < bestContourLastMaxY)
    ) {
      bestContourResult = candidateResult;
      bestContourLastMaxY = candMaxY;
    }
  }

  options.onProgress?.(100);
  if (!bestContourResult) return rectFallback;

  const countOverflow = (res: PackResult) =>
    res.placements.reduce((sum, p) => {
      const b = getRotatedBoundsMm(p);
      const out =
        b.minX < config.marginMm - 0.1 ||
        b.minY < config.marginMm - 0.1 ||
        b.maxX > config.pageWidthMm - config.marginMm + 0.1 ||
        b.maxY > config.pageHeightMm - config.marginMm + 0.1;
      return sum + (out ? 1 : 0);
    }, 0);

  const contourOverflow = countOverflow(bestContourResult);
  const rectOverflow = countOverflow(rectFallback);
  if (contourOverflow !== rectOverflow) {
    return contourOverflow < rectOverflow ? bestContourResult : rectFallback;
  }

  if (bestContourResult.pageCount < rectFallback.pageCount) {
    return bestContourResult;
  }
  if (bestContourResult.pageCount > rectFallback.pageCount) {
    return rectFallback;
  }
  const rectMaxY = computeContourLastPageMaxY(rectFallback.placements, config.marginMm);
  return bestContourLastMaxY <= rectMaxY + 0.5 ? bestContourResult : rectFallback;
}

function computeContourLastPageMaxY(
  placements: readonly PackedPlacement[],
  marginMm: number,
): number {
  const maxPage = placements.reduce((m, p) => Math.max(m, p.pageIndex), 0);
  let maxY = 0;
  for (const p of placements) {
    if (p.pageIndex === maxPage) {
      const b = getRotatedBoundsMm(p);
      maxY = Math.max(maxY, b.maxY - marginMm);
    }
  }
  return maxY;
}

export interface ContourCollisionItem extends RectMm {
  readonly id: string;
  readonly inboxId?: string;
  readonly whiteBorderMm?: number;
}

/**
 * Contour-aware collision check: uses exact 0.5mm raster contour bitsets when masks
 * are available so interlocking irregular shapes do NOT trigger false OBB overlap errors.
 */
export function computeContourCollisions<T extends ContourCollisionItem>(
  items: readonly T[],
  masksByInboxId: ReadonlyMap<string, ContourMaskInput>,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
  cellSizeMm: number = RASTER_CELL_MM,
  obstacles: readonly SheetObstacleMm[] = [],
): Record<string, { readonly overlapping: boolean; readonly outOfMargin: boolean }> {
  const result: Record<string, { overlapping: boolean; outOfMargin: boolean }> = {};
  const overlapFlags = new Array<boolean>(items.length).fill(false);

  const boundsList = items.map((item) => getRotatedBoundsMm(item));
  const rasterCache = new Map<string, RasterShapeMask>();

  const getItemRaster = (item: T): RasterShapeMask | null => {
    const mask = item.inboxId ? masksByInboxId.get(item.inboxId) : undefined;
    if (!mask || mask.isTransparent === false) return null;
    let cached = rasterCache.get(item.id);
    if (!cached) {
      cached = rasterizeStickerMask(
        item.widthMm,
        item.heightMm,
        item.rotationDeg,
        0,
        mask,
        item.whiteBorderMm ?? 0,
        cellSizeMm,
      );
      rasterCache.set(item.id, cached);
    }
    return cached;
  };

  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const bA = boundsList[i];
      const bB = boundsList[j];
      if (
        bA.maxX <= bB.minX + 0.05 ||
        bB.maxX <= bA.minX + 0.05 ||
        bA.maxY <= bB.minY + 0.05 ||
        bB.maxY <= bB.minY + 0.05
      ) {
        continue;
      }

      if (!doRectsOverlapMm(items[i], items[j])) {
        continue;
      }

      const rA = getItemRaster(items[i]);
      const rB = getItemRaster(items[j]);

      if (!rA && !rB) {
        overlapFlags[i] = true;
        overlapFlags[j] = true;
        continue;
      }

      // Check exact raster cell intersection in world space
      const originXA = items[i].xMm + rA_minX(items[i], rA, bA);
      const originYA = items[i].yMm + rA_minY(items[i], rA, bA);
      const originXB = items[j].xMm + rA_minX(items[j], rB, bB);
      const originYB = items[j].yMm + rA_minY(items[j], rB, bB);

      const interMinX = Math.max(bA.minX, bB.minX);
      const interMinY = Math.max(bA.minY, bB.minY);
      const interMaxX = Math.min(bA.maxX, bB.maxX);
      const interMaxY = Math.min(bA.maxY, bB.maxY);

      let cellHit = false;
      for (let y = interMinY + cellSizeMm * 0.5; y < interMaxY && !cellHit; y += cellSizeMm) {
        for (let x = interMinX + cellSizeMm * 0.5; x < interMaxX; x += cellSizeMm) {
          const hitA = rA
            ? sampleRasterBit(rA, Math.floor((x - originXA) / cellSizeMm), Math.floor((y - originYA) / cellSizeMm))
            : isPointInRectMm(x, y, items[i]);
          if (!hitA) continue;
          const hitB = rB
            ? sampleRasterBit(rB, Math.floor((x - originXB) / cellSizeMm), Math.floor((y - originYB) / cellSizeMm))
            : isPointInRectMm(x, y, items[j]);
          if (hitB) {
            cellHit = true;
            break;
          }
        }
      }

      if (cellHit) {
        overlapFlags[i] = true;
        overlapFlags[j] = true;
      }
    }

    // Check against partially-used sheet obstacles
    if (!overlapFlags[i] && obstacles.length > 0) {
      const bA = boundsList[i];
      for (const obs of obstacles) {
        if (obs.widthMm <= 0 || obs.heightMm <= 0) continue;
        const obsRect: RectMm = {
          xMm: obs.xMm,
          yMm: obs.yMm,
          widthMm: obs.widthMm,
          heightMm: obs.heightMm,
          rotationDeg: 0,
        };
        if (
          bA.maxX <= obsRect.xMm + 0.05 ||
          obsRect.xMm + obsRect.widthMm <= bA.minX + 0.05 ||
          bA.maxY <= obsRect.yMm + 0.05 ||
          obsRect.yMm + obsRect.heightMm <= bA.minY + 0.05
        ) {
          continue;
        }
        if (!doRectsOverlapMm(items[i], obsRect)) {
          continue;
        }
        const rA = getItemRaster(items[i]);
        if (!rA) {
          overlapFlags[i] = true;
          break;
        }
        const originXA = items[i].xMm + rA_minX(items[i], rA, bA);
        const originYA = items[i].yMm + rA_minY(items[i], rA, bA);
        const interMinX = Math.max(bA.minX, obsRect.xMm);
        const interMinY = Math.max(bA.minY, obsRect.yMm);
        const interMaxX = Math.min(bA.maxX, obsRect.xMm + obsRect.widthMm);
        const interMaxY = Math.min(bA.maxY, obsRect.yMm + obsRect.heightMm);
        let cellHit = false;
        for (let y = interMinY + cellSizeMm * 0.5; y < interMaxY && !cellHit; y += cellSizeMm) {
          for (let x = interMinX + cellSizeMm * 0.5; x < interMaxX; x += cellSizeMm) {
            if (
              sampleRasterBit(
                rA,
                Math.floor((x - originXA) / cellSizeMm),
                Math.floor((y - originYA) / cellSizeMm),
              )
            ) {
              cellHit = true;
              break;
            }
          }
        }
        if (cellHit) {
          overlapFlags[i] = true;
          break;
        }
      }
    }
  }

  for (let i = 0; i < items.length; i += 1) {
    let outOfMargin = isOutsideMargins(items[i], pageWidthMm, pageHeightMm, marginMm);
    if (outOfMargin) {
      const rA = getItemRaster(items[i]);
      if (rA) {
        outOfMargin = isRasterOutsideMargins(
          items[i],
          rA,
          pageWidthMm,
          pageHeightMm,
          marginMm,
          cellSizeMm,
        );
      }
    }
    result[items[i].id] = {
      overlapping: overlapFlags[i],
      outOfMargin,
    };
  }

  return result;
}

function isRasterOutsideMargins(
  item: RectMm,
  raster: RasterShapeMask,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
  cellSizeMm: number = RASTER_CELL_MM,
): boolean {
  const originX = item.xMm + raster.boundsMinX;
  const originY = item.yMm + raster.boundsMinY;
  const minX = marginMm - 0.15;
  const minY = marginMm - 0.15;
  const maxX = pageWidthMm - marginMm + 0.15;
  const maxY = pageHeightMm - marginMm + 0.15;

  for (let r = 0; r < raster.rows; r += 1) {
    const cy = originY + (r + 0.5) * cellSizeMm;
    const rowOff = r * raster.wordsPerRow;
    if (cy < minY || cy > maxY) {
      for (let w = 0; w < raster.wordsPerRow; w += 1) {
        if (raster.bits[rowOff + w] !== 0) return true;
      }
      continue;
    }
    if (originX >= minX && originX + raster.cols * cellSizeMm <= maxX) {
      continue;
    }
    for (let c = 0; c < raster.cols; c += 1) {
      if ((raster.bits[rowOff + (c >>> 5)] & (1 << (c & 31))) === 0) continue;
      const cx = originX + (c + 0.5) * cellSizeMm;
      if (cx < minX || cx > maxX) {
        return true;
      }
    }
  }
  return false;
}

function rA_minX(item: RectMm, raster: RasterShapeMask | null, bounds: { minX: number }): number {
  return raster ? raster.boundsMinX : bounds.minX - item.xMm;
}

function rA_minY(item: RectMm, raster: RasterShapeMask | null, bounds: { minY: number }): number {
  return raster ? raster.boundsMinY : bounds.minY - item.yMm;
}

function sampleRasterBit(shape: RasterShapeMask, c: number, r: number): boolean {
  if (c < 0 || r < 0 || c >= shape.cols || r >= shape.rows) return false;
  return (shape.bits[r * shape.wordsPerRow + (c >>> 5)] & (1 << (c & 31))) !== 0;
}

function isPointInRectMm(px: number, py: number, rect: RectMm): boolean {
  const cx = rect.xMm + rect.widthMm / 2;
  const cy = rect.yMm + rect.heightMm / 2;
  const dx = px - cx;
  const dy = py - cy;
  const rad = (-rect.rotationDeg * Math.PI) / 180;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(lx) <= rect.widthMm / 2 && Math.abs(ly) <= rect.heightMm / 2;
}

/**
 * Grows a single selected sticker proportionally around its center until it hits
 * either the safe margin or gapMm clearance from neighboring stickers.
 */
export function growPlacementToFill<T extends ContourCollisionItem>(
  target: T,
  others: readonly T[],
  masksByInboxId: ReadonlyMap<string, ContourMaskInput>,
  pageWidthMm: number,
  pageHeightMm: number,
  marginMm: number,
  gapMm: number,
  obstacles: readonly SheetObstacleMm[] = [],
): { readonly xMm: number; readonly yMm: number; readonly widthMm: number; readonly heightMm: number; readonly grew: boolean } {
  const centerX = target.xMm + target.widthMm / 2;
  const centerY = target.yMm + target.heightMm / 2;
  const effectiveOthers: readonly ContourCollisionItem[] = [
    ...others,
    ...obstacles.map((obs, idx) => ({
      id: `obs-${idx}`,
      xMm: obs.xMm,
      yMm: obs.yMm,
      widthMm: obs.widthMm,
      heightMm: obs.heightMm,
      rotationDeg: 0,
    })),
  ];

  const fitsAtScale = (scale: number, offsetX: number, offsetY: number): boolean => {
    const w = target.widthMm * scale;
    const h = target.heightMm * scale;
    const cand: ContourCollisionItem = {
      ...target,
      xMm: centerX + offsetX - w / 2,
      yMm: centerY + offsetY - h / 2,
      widthMm: w,
      heightMm: h,
    };
    if (isOutsideMargins(cand, pageWidthMm, pageHeightMm, marginMm)) {
      return false;
    }

    // Check against others + obstacles with gapMm clearance using inflated OBB fast reject + contour check
    for (const other of effectiveOthers) {
      const inflatedOther: RectMm = {
        xMm: other.xMm - gapMm,
        yMm: other.yMm - gapMm,
        widthMm: other.widthMm + gapMm * 2,
        heightMm: other.heightMm + gapMm * 2,
        rotationDeg: other.rotationDeg,
      };
      if (!doRectsOverlapMm(cand, inflatedOther)) continue;

      const maskCand = cand.inboxId ? masksByInboxId.get(cand.inboxId) : undefined;
      const maskOther = other.inboxId ? masksByInboxId.get(other.inboxId) : undefined;
      if ((!maskCand || maskCand.isTransparent === false) && (!maskOther || maskOther.isTransparent === false)) {
        return false;
      }

      // Contour-aware check with gapMm on other
      const cA = rasterizeStickerMask(
        cand.widthMm,
        cand.heightMm,
        cand.rotationDeg,
        0,
        maskCand,
        cand.whiteBorderMm ?? 0,
        RASTER_CELL_MM,
      );
      const cB = rasterizeStickerMask(
        other.widthMm,
        other.heightMm,
        other.rotationDeg,
        gapMm,
        maskOther,
        other.whiteBorderMm ?? 0,
        RASTER_CELL_MM,
      );
      const bA = getRotatedBoundsMm(cand);
      const bB = getRotatedBoundsMm(inflatedOther);
      const originXA = cand.xMm + cA.boundsMinX;
      const originYA = cand.yMm + cA.boundsMinY;
      const originXB = other.xMm + cB.boundsMinX;
      const originYB = other.yMm + cB.boundsMinY;

      const padB = cB.dilatedPadCells;
      const dColsB = cB.cols + padB * 2;
      const dRowsB = cB.rows + padB * 2;
      const dWordsB = Math.ceil(dColsB / 32);

      const interMinX = Math.max(bA.minX, bB.minX);
      const interMinY = Math.max(bA.minY, bB.minY);
      const interMaxX = Math.min(bA.maxX, bB.maxX);
      const interMaxY = Math.min(bA.maxY, bB.maxY);

      for (let y = interMinY + RASTER_CELL_MM * 0.5; y < interMaxY; y += RASTER_CELL_MM) {
        const rA = Math.floor((y - originYA) / RASTER_CELL_MM);
        const rB = Math.floor((y - originYB) / RASTER_CELL_MM) + padB;
        if (rB < 0 || rB >= dRowsB) continue;
        for (let x = interMinX + RASTER_CELL_MM * 0.5; x < interMaxX; x += RASTER_CELL_MM) {
          const colA = Math.floor((x - originXA) / RASTER_CELL_MM);
          if (!sampleRasterBit(cA, colA, rA)) continue;
          const colB = Math.floor((x - originXB) / RASTER_CELL_MM) + padB;
          if (colB >= 0 && colB < dColsB) {
            if ((cB.dilatedBits[rB * dWordsB + (colB >>> 5)] & (1 << (colB & 31))) !== 0) {
              return false;
            }
          }
        }
      }
    }
    return true;
  };

  if (!fitsAtScale(1, 0, 0)) {
    return {
      xMm: target.xMm,
      yMm: target.yMm,
      widthMm: target.widthMm,
      heightMm: target.heightMm,
      grew: false,
    };
  }

  let lo = 1.0;
  let hi = Math.min(
    (pageWidthMm - marginMm * 2) / Math.max(1, target.widthMm),
    (pageHeightMm - marginMm * 2) / Math.max(1, target.heightMm),
  );
  hi = Math.max(1.0, Math.min(10, hi * 1.4));

  for (let iter = 0; iter < 14; iter += 1) {
    const mid = (lo + hi) / 2;
    if (fitsAtScale(mid, 0, 0)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const finalScale = Math.floor(lo * 100) / 100;
  if (finalScale <= 1.01) {
    return {
      xMm: target.xMm,
      yMm: target.yMm,
      widthMm: target.widthMm,
      heightMm: target.heightMm,
      grew: false,
    };
  }

  const nextW = Math.round(target.widthMm * finalScale * 10) / 10;
  const nextH = Math.round(target.heightMm * finalScale * 10) / 10;
  return {
    xMm: Math.round((centerX - nextW / 2) * 10) / 10,
    yMm: Math.round((centerY - nextH / 2) * 10) / 10,
    widthMm: nextW,
    heightMm: nextH,
    grew: nextW > target.widthMm + 0.2 || nextH > target.heightMm + 0.2,
  };
}

/**
 * Scales all unlocked stickers on the active sheet uniformly up or down to the maximum
 * factor that fits cleanly onto 1 single page using contour/rect packing.
 */
export async function scaleAllPlacementsToFillSheet(
  items: readonly ContourPackItemInput[],
  config: PackConfig,
  effort: PackEffortLevel = 'instant',
  options?: {
    readonly isCancelled?: () => boolean;
    readonly maxScale?: number;
    readonly minFloorMm?: number;
  },
): Promise<{ readonly result: PackResult; readonly scaleFactor: number }> {
  if (items.length === 0) {
    return {
      result: packStickersMultiStart([], config),
      scaleFactor: 1,
    };
  }

  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);
  const usableArea = usableW * usableH;
  const baseArea = items.reduce((sum, it) => sum + it.widthMm * it.heightMm, 0);
  const minDim = items.reduce(
    (m, it) => Math.min(m, Math.max(1, it.widthMm), Math.max(1, it.heightMm)),
    Infinity,
  );
  const preferredFloorMm = 10;
  const emergencyFloorMm = Math.max(2, options?.minFloorMm ?? 3);
  const maxTheoreticalScale = Math.max(
    1,
    Math.min(8, Math.sqrt(usableArea / Math.max(1, baseArea)) * 1.25),
  );
  const maxAllowedScale =
    options?.maxScale !== undefined
      ? Math.max(0.05, options.maxScale)
      : maxTheoreticalScale;

  const scaleItem = (
    it: ContourPackItemInput,
    scale: number,
    floorMm: number,
  ): ContourPackItemInput => {
    const minSide = Math.max(0.1, Math.min(it.widthMm, it.heightMm));
    const effectiveFloor = Math.min(floorMm, minSide);
    const clampedScale =
      scale < 1 ? Math.min(1, Math.max(scale, effectiveFloor / minSide)) : scale;
    return {
      ...it,
      widthMm: Math.max(effectiveFloor, Math.round(it.widthMm * clampedScale * 10) / 10),
      heightMm: Math.max(effectiveFloor, Math.round(it.heightMm * clampedScale * 10) / 10),
    };
  };

  const tryScale = async (scale: number, floorMm: number): Promise<PackResult | null> => {
    if (options?.isCancelled?.()) {
      throw new PackCancelledError();
    }
    const scaled = items.map((it) => scaleItem(it, scale, floorMm));
    const packed = await packStickersContourAsync(scaled, config, {
      effort: effort === 'maximum' ? 'balanced' : 'instant',
      isCancelled: options?.isCancelled,
    });
    if (packed.pageCount !== 1) return null;
    for (const p of packed.placements) {
      if (isOutsideMargins(p, config.pageWidthMm, config.pageHeightMm, config.marginMm)) {
        return null;
      }
    }
    return packed;
  };

  let activeFloorMm = preferredFloorMm;
  let bestPack = await tryScale(Math.min(1, maxAllowedScale), activeFloorMm);
  let lo: number;
  let hi: number;
  let bestScale: number;

  if (bestPack) {
    if (maxAllowedScale <= 1) {
      bestScale = maxAllowedScale;
      lo = bestScale;
      hi = bestScale;
    } else {
      lo = 1.0;
      hi = maxAllowedScale;
      bestScale = 1.0;
    }
  } else {
    const minScalePreferred = Math.max(
      0.04,
      Math.min(1, preferredFloorMm / Math.max(preferredFloorMm, minDim)),
    );
    const minPackPreferred = await tryScale(minScalePreferred, preferredFloorMm);
    if (minPackPreferred) {
      activeFloorMm = preferredFloorMm;
      lo = minScalePreferred;
      hi = Math.min(1.0, maxAllowedScale);
      bestScale = minScalePreferred;
      bestPack = minPackPreferred;
    } else {
      activeFloorMm = emergencyFloorMm;
      const minScaleEmergency = Math.max(
        0.02,
        Math.min(1, emergencyFloorMm / Math.max(emergencyFloorMm, minDim)),
      );
      const minPackEmergency = await tryScale(minScaleEmergency, emergencyFloorMm);
      if (!minPackEmergency) {
        const scaledMin = items.map((it) => scaleItem(it, minScaleEmergency, emergencyFloorMm));
        const fallback = await packStickersContourAsync(scaledMin, config, {
          effort,
          isCancelled: options?.isCancelled,
        });
        return { result: fallback, scaleFactor: Math.round(minScaleEmergency * 100) / 100 };
      }
      lo = minScaleEmergency;
      hi = Math.min(1.0, maxAllowedScale);
      bestScale = minScaleEmergency;
      bestPack = minPackEmergency;
    }
  }

  for (let iter = 0; iter < 9; iter += 1) {
    const mid = (lo + hi) / 2;
    if (hi - lo < 0.015) break;
    const candidate = await tryScale(mid, activeFloorMm);
    if (candidate) {
      lo = mid;
      bestScale = mid;
      bestPack = candidate;
    } else {
      hi = mid;
    }
  }

  if (effort !== 'instant') {
    const scaled = items.map((it) => scaleItem(it, bestScale, activeFloorMm));
    const refined = await packStickersContourAsync(scaled, config, {
      effort,
      isCancelled: options?.isCancelled,
    });
    if (refined.pageCount === 1) {
      const metaMap = new Map(scaled.map((it) => [it.id, it]));
      const masksMap = new Map<string, ContourMaskInput>();
      for (const it of scaled) {
        if (it.inboxId && it.contourMask) {
          masksMap.set(it.inboxId, it.contourMask);
        }
      }
      const cols = computeContourCollisions(
        refined.placements.map((p) => {
          const meta = metaMap.get(p.id);
          return {
            ...p,
            inboxId: meta?.inboxId,
            whiteBorderMm: meta?.whiteBorderMm,
          };
        }),
        masksMap,
        config.pageWidthMm,
        config.pageHeightMm,
        config.marginMm,
        RASTER_CELL_MM,
        config.obstacles ?? [],
      );
      const hasAnyCol = Object.values(cols).some((c) => c.overlapping || c.outOfMargin);
      if (!hasAnyCol) {
        bestPack = refined;
      }
    }
  }

  return {
    result: bestPack,
    scaleFactor: Math.round(bestScale * 100) / 100,
  };
}

export interface PriorityOverflowReport {
  readonly targetId: string;
  readonly requestedWidthMm: number;
  readonly requestedHeightMm: number;
  readonly maxFitWidthMm: number;
  readonly maxFitHeightMm: number;
  readonly maxPageWidthMm: number;
  readonly maxPageHeightMm: number;
  readonly fitsSingleSheetWithRemoval: boolean;
  readonly smallestRemovalIds: readonly string[];
  readonly overflowCount: number;
}

/**
 * Rearranges all stickers on the active sheet while strictly keeping `priorityId` at its exact
 * requested dimensions (`widthMm x heightMm`).
 * - First tries packing at existing sizes; if crowded, automatically scales down other unlocked
 *   stickers proportionally so everything stays cleanly on 1 single page without overflowing.
 * - Only if even shrinking neighbors to minimum printable size cannot fit onto 1 sheet around
 *   the enlarged sticker, surfaces exact overflow sizing diagnostics (`maxFitWidthMm x maxFitHeightMm`,
 *   `smallestRemovalIds`, and `overflowCount`).
 */
export async function planSheetWithPriorityStickerAsync(
  items: readonly ContourPackItemInput[],
  priorityId: string,
  config: PackConfig,
  effort: PackEffortLevel = 'balanced',
): Promise<{
  readonly fitsOnOnePage: boolean;
  readonly result: PackResult;
  readonly overflowReport: PriorityOverflowReport | null;
}> {
  const target = items.find((it) => it.id === priorityId);
  if (!target || items.length === 0) {
    const res = await packStickersContourAsync(items, config, { effort });
    return { fitsOnOnePage: res.pageCount <= 1, result: res, overflowReport: null };
  }

  const usableW = Math.max(1, config.pageWidthMm - config.marginMm * 2);
  const usableH = Math.max(1, config.pageHeightMm - config.marginMm * 2);

  const checkResultFitsSinglePage = (res: PackResult): boolean => {
    if (res.pageCount !== 1) return false;
    for (const p of res.placements) {
      if (isOutsideMargins(p, config.pageWidthMm, config.pageHeightMm, config.marginMm)) {
        return false;
      }
    }
    return true;
  };

  const fullResult = await packStickersContourAsync(items, config, {
    effort,
    priorityIds: [priorityId],
  });

  if (checkResultFitsSinglePage(fullResult)) {
    return {
      fitsOnOnePage: true,
      result: fullResult,
      overflowReport: null,
    };
  }

  // Try shrinking ONLY the other unlocked stickers so the enlarged target keeps its exact size on 1 page
  if (items.length > 1) {
    const targetOnlyPack = await packStickersContourAsync([target], config, {
      effort: 'instant',
      priorityIds: [priorityId],
    });
    if (checkResultFitsSinglePage(targetOnlyPack)) {
      const otherMinDim = items
        .filter((it) => it.id !== priorityId)
        .reduce((m, it) => Math.min(m, Math.max(1, it.widthMm), Math.max(1, it.heightMm)), Infinity);

      const scaleNeighbors = (scale: number, floorMm: number): ContourPackItemInput[] =>
        items.map((it) => {
          if (it.id === priorityId) return it;
          const minSide = Math.max(0.1, Math.min(it.widthMm, it.heightMm));
          const effectiveFloor = Math.min(floorMm, minSide);
          const clampedScale = Math.min(1, Math.max(scale, effectiveFloor / minSide));
          return {
            ...it,
            widthMm: Math.max(effectiveFloor, Math.round(it.widthMm * clampedScale * 10) / 10),
            heightMm: Math.max(effectiveFloor, Math.round(it.heightMm * clampedScale * 10) / 10),
          };
        });

      const tryNeighborScale = async (scale: number, floorMm: number): Promise<PackResult | null> => {
        const candidate = scaleNeighbors(scale, floorMm);
        const packed = await packStickersContourAsync(candidate, config, {
          effort: 'instant',
          priorityIds: [priorityId],
        });
        return checkResultFitsSinglePage(packed) ? packed : null;
      };

      let bestNeighborScale = 0;
      let bestNeighborFloor = 8;
      let bestNeighborPack: PackResult | null = null;

      for (const floorCandidate of [8, 4]) {
        const minNeighborScale = Math.max(
          0.04,
          Math.min(0.98, floorCandidate / Math.max(floorCandidate, otherMinDim)),
        );
        const floorPack = await tryNeighborScale(minNeighborScale, floorCandidate);
        if (!floorPack) continue;

        let loN = minNeighborScale;
        let hiN = 1.0;
        bestNeighborScale = minNeighborScale;
        bestNeighborFloor = floorCandidate;
        bestNeighborPack = floorPack;

        for (let iter = 0; iter < 8; iter += 1) {
          const mid = (loN + hiN) / 2;
          if (hiN - loN < 0.015) break;
          const candPack = await tryNeighborScale(mid, floorCandidate);
          if (candPack) {
            loN = mid;
            bestNeighborScale = mid;
            bestNeighborPack = candPack;
          } else {
            hiN = mid;
          }
        }
        break;
      }

      if (bestNeighborPack && bestNeighborScale > 0) {
        if (effort !== 'instant') {
          const refinedItems = scaleNeighbors(bestNeighborScale, bestNeighborFloor);
          const refinedPack = await packStickersContourAsync(refinedItems, config, {
            effort,
            priorityIds: [priorityId],
          });
          if (checkResultFitsSinglePage(refinedPack)) {
            bestNeighborPack = refinedPack;
          }
        }
        return {
          fitsOnOnePage: true,
          result: bestNeighborPack,
          overflowReport: null,
        };
      }
    }
  }

  // Binary search maximum uniform scale s in [0.1, 1] for target sticker such that target(s) + others fit on 1 page
  const minDim = Math.max(8, Math.min(target.widthMm, target.heightMm));
  const minScale = Math.min(0.95, 8 / Math.max(8, minDim));
  let lo = minScale;
  let hi = 1.0;
  let bestScale = 0;

  for (let iter = 0; iter < 8; iter += 1) {
    const mid = (lo + hi) / 2;
    const candidateItems: ContourPackItemInput[] = items.map((it) =>
      it.id === priorityId
        ? {
            ...it,
            widthMm: Math.round(target.widthMm * mid * 10) / 10,
            heightMm: Math.round(target.heightMm * mid * 10) / 10,
          }
        : it,
    );
    const candPack = await packStickersContourAsync(candidateItems, config, {
      effort: 'instant',
      priorityIds: [priorityId],
    });
    if (checkResultFitsSinglePage(candPack)) {
      lo = mid;
      bestScale = mid;
    } else {
      hi = mid;
    }
  }

  const maxFitWidthMm =
    bestScale > 0
      ? Math.max(8, Math.floor(target.widthMm * bestScale * 10) / 10)
      : Math.max(8, Math.floor(Math.min(target.widthMm, usableW) * 10) / 10);
  const maxFitHeightMm =
    bestScale > 0
      ? Math.max(8, Math.floor(target.heightMm * bestScale * 10) / 10)
      : Math.max(8, Math.floor(Math.min(target.heightMm, usableH) * 10) / 10);

  // Check whether dropping smallest non-priority items allows keeping target at full requested size
  const othersByAreaAsc = items
    .filter((it) => it.id !== priorityId)
    .sort((a, b) => a.widthMm * a.heightMm - b.widthMm * b.heightMm);

  let smallestRemovalIds: string[] = [];
  let fitsSingleSheetWithRemoval = false;
  const pageZeroIds = new Set(
    fullResult.placements.filter((p) => p.pageIndex === 0).map((p) => p.id),
  );
  const overflowPlacements = fullResult.placements.filter((p) => p.pageIndex > 0);
  const overflowCount = Math.max(overflowPlacements.length, items.length > 1 && fullResult.pageCount > 1 ? 1 : 0);

  // First test dropping overflow items directly if target fits alone inside margins
  const targetPlaced = fullResult.placements.find((p) => p.id === priorityId);
  const targetInsidePage =
    targetPlaced !== undefined &&
    !isOutsideMargins(targetPlaced, config.pageWidthMm, config.pageHeightMm, config.marginMm);

  if (targetInsidePage && othersByAreaAsc.length > 0) {
    // Drop smallest items one by one until target + remainder fit on 1 sheet
    for (let dropCount = 1; dropCount <= Math.min(othersByAreaAsc.length, 6); dropCount += 1) {
      const dropped = new Set(othersByAreaAsc.slice(0, dropCount).map((it) => it.id));
      const reduced = items.filter((it) => !dropped.has(it.id));
      const reducedPack = await packStickersContourAsync(reduced, config, {
        effort: 'instant',
        priorityIds: [priorityId],
      });
      if (checkResultFitsSinglePage(reducedPack)) {
        smallestRemovalIds = Array.from(dropped);
        fitsSingleSheetWithRemoval = true;
        break;
      }
    }
    if (!fitsSingleSheetWithRemoval && overflowPlacements.length > 0 && pageZeroIds.has(priorityId)) {
      smallestRemovalIds = overflowPlacements.map((p) => p.id);
      fitsSingleSheetWithRemoval = true;
    }
  }

  return {
    fitsOnOnePage: false,
    result: fullResult,
    overflowReport: {
      targetId: priorityId,
      requestedWidthMm: target.widthMm,
      requestedHeightMm: target.heightMm,
      maxFitWidthMm,
      maxFitHeightMm,
      maxPageWidthMm: Math.round(usableW * 10) / 10,
      maxPageHeightMm: Math.round(usableH * 10) / 10,
      fitsSingleSheetWithRemoval,
      smallestRemovalIds,
      overflowCount,
    },
  };
}

