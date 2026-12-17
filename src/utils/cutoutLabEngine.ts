export const LAB_TILE_SIZE = 256;
export const MAX_LAB_HISTORY = 120;

export type LabToolId = 'smart-erase' | 'erase' | 'restore' | 'wand' | 'color-range' | 'lasso' | 'pan';

export interface EdgeRefinementParams {
  readonly featherPx: number;
  readonly shiftPx: number;
  readonly defringePct: number;
}

export const DEFAULT_EDGE_REFINEMENT: EdgeRefinementParams = {
  featherPx: 0,
  shiftPx: 0,
  defringePct: 0,
};

export interface TiledAlphaMaskLayer {
  readonly width: number;
  readonly height: number;
  readonly tileSize: number;
  readonly tilesX: number;
  readonly tilesY: number;
  readonly tiles: Uint8Array[];
}

export interface TileDiffEntry {
  readonly tileIndex: number;
  readonly prev: Uint8Array;
  readonly next: Uint8Array;
}

export interface LabHistoryEntry {
  readonly kind: 'mask' | 'refinement';
  readonly label: string;
  readonly tileDiffs: readonly TileDiffEntry[];
  readonly refinementBefore?: EdgeRefinementParams;
  readonly refinementAfter?: EdgeRefinementParams;
}

export interface LabHistoryStack {
  readonly undoStack: readonly LabHistoryEntry[];
  readonly redoStack: readonly LabHistoryEntry[];
}

export function createEmptyLabHistory(): LabHistoryStack {
  return { undoStack: [], redoStack: [] };
}

export function pushLabHistoryEntry(
  history: LabHistoryStack,
  entry: LabHistoryEntry,
): LabHistoryStack {
  if (entry.kind === 'mask' && entry.tileDiffs.length === 0) {
    return history;
  }
  const nextUndo = [...history.undoStack, entry];
  if (nextUndo.length > MAX_LAB_HISTORY) {
    nextUndo.splice(0, nextUndo.length - MAX_LAB_HISTORY);
  }
  return {
    undoStack: nextUndo,
    redoStack: [],
  };
}

export function getTileDims(
  layer: TiledAlphaMaskLayer,
  tileIndex: number,
): { readonly tx: number; readonly ty: number; readonly x0: number; readonly y0: number; readonly tw: number; readonly th: number } {
  const tx = tileIndex % layer.tilesX;
  const ty = Math.floor(tileIndex / layer.tilesX);
  const x0 = tx * layer.tileSize;
  const y0 = ty * layer.tileSize;
  const tw = Math.min(layer.tileSize, layer.width - x0);
  const th = Math.min(layer.tileSize, layer.height - y0);
  return { tx, ty, x0, y0, tw, th };
}

export function createTiledMaskFromAlpha(
  width: number,
  height: number,
  alpha: Uint8Array,
  tileSize: number = LAB_TILE_SIZE,
): TiledAlphaMaskLayer {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const tilesX = Math.ceil(safeW / tileSize);
  const tilesY = Math.ceil(safeH / tileSize);
  const tiles: Uint8Array[] = new Array(tilesX * tilesY);

  for (let ty = 0; ty < tilesY; ty += 1) {
    const y0 = ty * tileSize;
    const th = Math.min(tileSize, safeH - y0);
    for (let tx = 0; tx < tilesX; tx += 1) {
      const x0 = tx * tileSize;
      const tw = Math.min(tileSize, safeW - x0);
      const tile = new Uint8Array(tw * th);
      for (let ry = 0; ry < th; ry += 1) {
        const srcRow = (y0 + ry) * safeW + x0;
        const dstRow = ry * tw;
        for (let rx = 0; rx < tw; rx += 1) {
          tile[dstRow + rx] = alpha[srcRow + rx] ?? 0;
        }
      }
      tiles[ty * tilesX + tx] = tile;
    }
  }

  return {
    width: safeW,
    height: safeH,
    tileSize,
    tilesX,
    tilesY,
    tiles,
  };
}

export function cloneTiledMaskLayer(layer: TiledAlphaMaskLayer): TiledAlphaMaskLayer {
  return {
    width: layer.width,
    height: layer.height,
    tileSize: layer.tileSize,
    tilesX: layer.tilesX,
    tilesY: layer.tilesY,
    tiles: layer.tiles.map((t) => new Uint8Array(t)),
  };
}

export function flattenTiledMaskToAlpha(layer: TiledAlphaMaskLayer): Uint8Array {
  const out = new Uint8Array(layer.width * layer.height);
  for (let i = 0; i < layer.tiles.length; i += 1) {
    const { x0, y0, tw, th } = getTileDims(layer, i);
    const tile = layer.tiles[i];
    for (let ry = 0; ry < th; ry += 1) {
      const dstOff = (y0 + ry) * layer.width + x0;
      const srcOff = ry * tw;
      for (let rx = 0; rx < tw; rx += 1) {
        out[dstOff + rx] = tile[srcOff + rx];
      }
    }
  }
  return out;
}

export function getLayerPixelAlpha(layer: TiledAlphaMaskLayer, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return 0;
  const tx = Math.floor(x / layer.tileSize);
  const ty = Math.floor(y / layer.tileSize);
  const x0 = tx * layer.tileSize;
  const tw = Math.min(layer.tileSize, layer.width - x0);
  const tile = layer.tiles[ty * layer.tilesX + tx];
  return tile[(y - ty * layer.tileSize) * tw + (x - x0)];
}

export function setLayerPixelAlpha(
  layer: TiledAlphaMaskLayer,
  x: number,
  y: number,
  value: number,
): boolean {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return false;
  const tx = Math.floor(x / layer.tileSize);
  const ty = Math.floor(y / layer.tileSize);
  const x0 = tx * layer.tileSize;
  const tw = Math.min(layer.tileSize, layer.width - x0);
  const tileIdx = ty * layer.tilesX + tx;
  const tile = layer.tiles[tileIdx];
  const off = (y - ty * layer.tileSize) * tw + (x - x0);
  const clamped = Math.max(0, Math.min(255, Math.round(value)));
  if (tile[off] === clamped) return false;
  tile[off] = clamped;
  return true;
}

/**
 * Undo/redo via changed-tile diffs (zero full-frame history copies).
 */
export function undoLabHistoryStep(
  layer: TiledAlphaMaskLayer,
  history: LabHistoryStack,
  currentRefinement: EdgeRefinementParams,
): {
  readonly history: LabHistoryStack;
  readonly refinement: EdgeRefinementParams;
  readonly changedTiles: readonly number[];
  readonly applied: boolean;
} {
  if (history.undoStack.length === 0) {
    return { history, refinement: currentRefinement, changedTiles: [], applied: false };
  }
  const entry = history.undoStack[history.undoStack.length - 1];
  const changedTiles: number[] = [];
  for (const diff of entry.tileDiffs) {
    layer.tiles[diff.tileIndex] = new Uint8Array(diff.prev);
    changedTiles.push(diff.tileIndex);
  }
  const nextRefinement =
    entry.kind === 'refinement' && entry.refinementBefore
      ? entry.refinementBefore
      : currentRefinement;

  return {
    history: {
      undoStack: history.undoStack.slice(0, -1),
      redoStack: [...history.redoStack, entry],
    },
    refinement: nextRefinement,
    changedTiles,
    applied: true,
  };
}

export function redoLabHistoryStep(
  layer: TiledAlphaMaskLayer,
  history: LabHistoryStack,
  currentRefinement: EdgeRefinementParams,
): {
  readonly history: LabHistoryStack;
  readonly refinement: EdgeRefinementParams;
  readonly changedTiles: readonly number[];
  readonly applied: boolean;
} {
  if (history.redoStack.length === 0) {
    return { history, refinement: currentRefinement, changedTiles: [], applied: false };
  }
  const entry = history.redoStack[history.redoStack.length - 1];
  const changedTiles: number[] = [];
  for (const diff of entry.tileDiffs) {
    layer.tiles[diff.tileIndex] = new Uint8Array(diff.next);
    changedTiles.push(diff.tileIndex);
  }
  const nextRefinement =
    entry.kind === 'refinement' && entry.refinementAfter
      ? entry.refinementAfter
      : currentRefinement;

  return {
    history: {
      undoStack: [...history.undoStack, entry],
      redoStack: history.redoStack.slice(0, -1),
    },
    refinement: nextRefinement,
    changedTiles,
    applied: true,
  };
}

export function captureTileDiffs(
  layer: TiledAlphaMaskLayer,
  snapshots: ReadonlyMap<number, Uint8Array>,
): TileDiffEntry[] {
  const diffs: TileDiffEntry[] = [];
  for (const [tileIndex, prev] of snapshots.entries()) {
    const curr = layer.tiles[tileIndex];
    let dirty = false;
    for (let i = 0; i < curr.length; i += 1) {
      if (curr[i] !== prev[i]) {
        dirty = true;
        break;
      }
    }
    if (dirty) {
      diffs.push({
        tileIndex,
        prev,
        next: new Uint8Array(curr),
      });
    }
  }
  return diffs;
}

/**
 * Applies a brush capsule segment on the tiled mask and returns touched tile indices
 * (optionally populating `prevSnapshots` before modifying any tile so multi-move drags
 * coalesce into a single changed-tile diff history entry).
 */
export function applyBrushSegmentToTiledMask(params: {
  readonly layer: TiledAlphaMaskLayer;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly mode: 'erase' | 'restore';
  readonly prevSnapshots?: Map<number, Uint8Array>;
}): Set<number> {
  const { layer, x0, y0, x1, y1, radiusPx, hardness, mode, prevSnapshots } = params;
  const r = Math.max(0.5, radiusPx);
  const hard = Math.max(0, Math.min(1, hardness));
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r));
  const maxX = Math.min(layer.width - 1, Math.ceil(Math.max(x0, x1) + r));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r));
  const maxY = Math.min(layer.height - 1, Math.ceil(Math.max(y0, y1) + r));

  const touchedTiles = new Set<number>();
  if (maxX < minX || maxY < minY) return touchedTiles;

  const dx = x1 - x0;
  const dy = y1 - y0;
  const segLenSq = dx * dx + dy * dy;
  const innerR = r * hard;
  const featherSpan = Math.max(1e-4, r - innerR);

  const tx0 = Math.floor(minX / layer.tileSize);
  const tx1 = Math.floor(maxX / layer.tileSize);
  const ty0 = Math.floor(minY / layer.tileSize);
  const ty1 = Math.floor(maxY / layer.tileSize);

  for (let ty = ty0; ty <= ty1; ty += 1) {
    for (let tx = tx0; tx <= tx1; tx += 1) {
      const tileIndex = ty * layer.tilesX + tx;
      const dims = getTileDims(layer, tileIndex);
      const tile = layer.tiles[tileIndex];

      const startX = Math.max(minX, dims.x0);
      const endX = Math.min(maxX, dims.x0 + dims.tw - 1);
      const startY = Math.max(minY, dims.y0);
      const endY = Math.min(maxY, dims.y0 + dims.th - 1);

      let tileModified = false;

      for (let py = startY; py <= endY; py += 1) {
        const ry = py - dims.y0;
        const rowOff = ry * dims.tw;
        const pdy = py + 0.5 - y0;
        for (let px = startX; px <= endX; px += 1) {
          const pdx = px + 0.5 - x0;
          const t =
            segLenSq > 1e-6 ? Math.max(0, Math.min(1, (pdx * dx + pdy * dy) / segLenSq)) : 0;
          const cx = x0 + dx * t;
          const cy = y0 + dy * t;
          const dist = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
          if (dist > r) continue;

          const weight =
            dist <= innerR ? 1 : Math.max(0, Math.min(1, 1 - (dist - innerR) / featherSpan));
          if (weight <= 0) continue;

          const rx = px - dims.x0;
          const cur = tile[rowOff + rx];
          const next =
            mode === 'erase'
              ? Math.min(cur, Math.round(255 * (1 - weight)))
              : Math.max(cur, Math.round(255 * weight));

          if (next !== cur) {
            if (!tileModified) {
              if (prevSnapshots && !prevSnapshots.has(tileIndex)) {
                prevSnapshots.set(tileIndex, new Uint8Array(tile));
              }
              tileModified = true;
            }
            tile[rowOff + rx] = next;
          }
        }
      }

      if (tileModified) {
        touchedTiles.add(tileIndex);
      }
    }
  }

  return touchedTiles;
}

/**
 * Smart Edge-Aware Brush:
 * Erases ONLY pixels whose RGB color is similar to `targetRgb` (the touched backdrop color),
 * with soft anti-aliased falloff near the color tolerance boundary, protecting contrasting
 * sticker foreground pixels even when a user's fingertip slightly overlaps the sticker edge.
 */
export function applySmartBrushSegmentToTiledMask(params: {
  readonly layer: TiledAlphaMaskLayer;
  readonly sourceRgba: Uint8ClampedArray;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly targetRgb: readonly [number, number, number];
  readonly tolerance: number;
  readonly mode?: 'erase' | 'restore';
  readonly prevSnapshots?: Map<number, Uint8Array>;
}): Set<number> {
  const {
    layer,
    sourceRgba,
    x0,
    y0,
    x1,
    y1,
    radiusPx,
    hardness,
    targetRgb,
    tolerance,
    mode = 'erase',
    prevSnapshots,
  } = params;

  const r = Math.max(0.5, radiusPx);
  const hard = Math.max(0, Math.min(1, hardness));
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r));
  const maxX = Math.min(layer.width - 1, Math.ceil(Math.max(x0, x1) + r));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r));
  const maxY = Math.min(layer.height - 1, Math.ceil(Math.max(y0, y1) + r));

  const touchedTiles = new Set<number>();
  if (maxX < minX || maxY < minY) return touchedTiles;

  const [tr, tg, tb] = targetRgb;
  const hardColorDist = Math.max(10, (tolerance / 100) * 190);
  const softColorSpan = Math.max(12, hardColorDist * 0.45);
  const maxColorDist = hardColorDist + softColorSpan;

  const dx = x1 - x0;
  const dy = y1 - y0;
  const segLenSq = dx * dx + dy * dy;
  const innerR = r * hard;
  const featherSpan = Math.max(1e-4, r - innerR);

  const tx0 = Math.floor(minX / layer.tileSize);
  const tx1 = Math.floor(maxX / layer.tileSize);
  const ty0 = Math.floor(minY / layer.tileSize);
  const ty1 = Math.floor(maxY / layer.tileSize);

  for (let ty = ty0; ty <= ty1; ty += 1) {
    for (let tx = tx0; tx <= tx1; tx += 1) {
      const tileIndex = ty * layer.tilesX + tx;
      const dims = getTileDims(layer, tileIndex);
      const tile = layer.tiles[tileIndex];

      const startX = Math.max(minX, dims.x0);
      const endX = Math.min(maxX, dims.x0 + dims.tw - 1);
      const startY = Math.max(minY, dims.y0);
      const endY = Math.min(maxY, dims.y0 + dims.th - 1);

      let tileModified = false;

      for (let py = startY; py <= endY; py += 1) {
        const ry = py - dims.y0;
        const rowOff = ry * dims.tw;
        const srcRow = py * layer.width;
        const pdy = py + 0.5 - y0;

        for (let px = startX; px <= endX; px += 1) {
          const pdx = px + 0.5 - x0;
          const t =
            segLenSq > 1e-6 ? Math.max(0, Math.min(1, (pdx * dx + pdy * dy) / segLenSq)) : 0;
          const cx = x0 + dx * t;
          const cy = y0 + dy * t;
          const dist = Math.hypot(px + 0.5 - cx, py + 0.5 - cy);
          if (dist > r) continue;

          const p4 = (srcRow + px) * 4;
          const dr = sourceRgba[p4] - tr;
          const dg = sourceRgba[p4 + 1] - tg;
          const db = sourceRgba[p4 + 2] - tb;
          // Chroma-sensitive distance preserves crisp subject edges
          const avgDiff = (dr + dg + db) / 3;
          const chromaDist = Math.hypot(dr - avgDiff, dg - avgDiff, db - avgDiff);
          const colorDist = Math.hypot(chromaDist * 1.28, Math.abs(avgDiff) * 0.72);
          if (colorDist > maxColorDist) continue;

          const spatialWeight =
            dist <= innerR ? 1 : Math.max(0, Math.min(1, 1 - (dist - innerR) / featherSpan));
          const colorWeight =
            colorDist <= hardColorDist
              ? 1
              : Math.max(0, Math.min(1, 1 - (colorDist - hardColorDist) / softColorSpan));
          const weight = spatialWeight * colorWeight;
          if (weight <= 0.01) continue;

          const rx = px - dims.x0;
          const cur = tile[rowOff + rx];
          const next =
            mode === 'erase'
              ? Math.min(cur, Math.round(255 * (1 - weight)))
              : Math.max(cur, Math.round(255 * weight));

          if (next !== cur) {
            if (!tileModified) {
              if (prevSnapshots && !prevSnapshots.has(tileIndex)) {
                prevSnapshots.set(tileIndex, new Uint8Array(tile));
              }
              tileModified = true;
            }
            tile[rowOff + rx] = next;
          }
        }
      }

      if (tileModified) {
        touchedTiles.add(tileIndex);
      }
    }
  }

  return touchedTiles;
}

/**
 * Contiguous BFS magic wand using reference original RGB pixels.
 */
export function applyMagicWandToTiledMask(params: {
  readonly layer: TiledAlphaMaskLayer;
  readonly sourceRgba: Uint8ClampedArray;
  readonly seedX: number;
  readonly seedY: number;
  readonly tolerance: number;
  readonly mode: 'erase' | 'restore';
}): TileDiffEntry[] {
  const { layer, sourceRgba, seedX, seedY, tolerance, mode } = params;
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < 0 || sy < 0 || sx >= layer.width || sy >= layer.height) return [];

  const total = layer.width * layer.height;
  const visited = new Uint8Array(total);
  const snapshots = new Map<number, Uint8Array>();

  const seedIdx = sy * layer.width + sx;
  const sr = sourceRgba[seedIdx * 4];
  const sg = sourceRgba[seedIdx * 4 + 1];
  const sb = sourceRgba[seedIdx * 4 + 2];
  const seedCurAlpha = getLayerPixelAlpha(layer, sx, sy);
  const targetVal = mode === 'erase' ? 0 : 255;

  // Threshold scales smoothly from 0..100 -> RGB Euclidean tolerance ~0..220
  const maxDist = Math.max(2, (tolerance / 100) * 220);

  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  queue[tail++] = seedIdx;
  visited[seedIdx] = 1;

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % layer.width;
    const y = Math.floor(idx / layer.width);

    const tx = Math.floor(x / layer.tileSize);
    const ty = Math.floor(y / layer.tileSize);
    const tileIndex = ty * layer.tilesX + tx;
    const x0 = tx * layer.tileSize;
    const tw = Math.min(layer.tileSize, layer.width - x0);
    const tile = layer.tiles[tileIndex];
    const off = (y - ty * layer.tileSize) * tw + (x - x0);

    if (tile[off] !== targetVal) {
      if (!snapshots.has(tileIndex)) {
        snapshots.set(tileIndex, new Uint8Array(tile));
      }
      tile[off] = targetVal;
    }

    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < layer.width ? idx + 1 : -1,
      y > 0 ? idx - layer.width : -1,
      y + 1 < layer.height ? idx + layer.width : -1,
    ];

    for (const nIdx of neighbors) {
      if (nIdx < 0 || visited[nIdx]) continue;
      visited[nIdx] = 1;

      const nx = nIdx % layer.width;
      const ny = Math.floor(nIdx / layer.width);
      const nAlpha = getLayerPixelAlpha(layer, nx, ny);

      // For erase: avoid jumping across already-erased transparent barriers if seed was opaque
      if (mode === 'erase' && seedCurAlpha > 20 && nAlpha <= 10) {
        continue;
      }

      const p4 = nIdx * 4;
      const dr = sourceRgba[p4] - sr;
      const dg = sourceRgba[p4 + 1] - sg;
      const db = sourceRgba[p4 + 2] - sb;
      const dist = Math.sqrt(dr * dr + dg * dg + db * db);
      if (dist <= maxDist) {
        queue[tail++] = nIdx;
      } else if (dist <= maxDist * 1.25) {
        // Soft 1px edge ramp on frontier pixels prevents jagged pixel stairs
        const tx = Math.floor(nx / layer.tileSize);
        const ty = Math.floor(ny / layer.tileSize);
        const tileIndex = ty * layer.tilesX + tx;
        const x0 = tx * layer.tileSize;
        const tw = Math.min(layer.tileSize, layer.width - x0);
        const tile = layer.tiles[tileIndex];
        const off = (ny - ty * layer.tileSize) * tw + (nx - x0);
        const ratio = Math.max(0, Math.min(1, (dist - maxDist) / Math.max(1, maxDist * 0.25)));
        const blended = mode === 'erase'
          ? Math.min(tile[off], Math.round(255 * ratio))
          : Math.max(tile[off], Math.round(255 * (1 - ratio)));
        if (blended !== tile[off]) {
          if (!snapshots.has(tileIndex)) {
            snapshots.set(tileIndex, new Uint8Array(tile));
          }
          tile[off] = blended;
        }
      }
    }
  }

  return captureTileDiffs(layer, snapshots);
}

/**
 * Global color-range eraser/restorer sampling target RGB across the entire canvas.
 */
export function applyColorRangeToTiledMask(params: {
  readonly layer: TiledAlphaMaskLayer;
  readonly sourceRgba: Uint8ClampedArray;
  readonly targetRgb: readonly [number, number, number];
  readonly tolerance: number;
  readonly mode: 'erase' | 'restore';
}): TileDiffEntry[] {
  const { layer, sourceRgba, targetRgb, tolerance, mode } = params;
  const [tr, tg, tb] = targetRgb;
  const hardDist = Math.max(2, (tolerance / 100) * 200);
  const softSpan = Math.max(6, hardDist * 0.28);
  const outerDist = hardDist + softSpan;

  const snapshots = new Map<number, Uint8Array>();

  for (let tileIndex = 0; tileIndex < layer.tiles.length; tileIndex += 1) {
    const dims = getTileDims(layer, tileIndex);
    const tile = layer.tiles[tileIndex];
    let tileModified = false;

    for (let ry = 0; ry < dims.th; ry += 1) {
      const py = dims.y0 + ry;
      const srcRow = py * layer.width + dims.x0;
      const tileRow = ry * dims.tw;
      for (let rx = 0; rx < dims.tw; rx += 1) {
        const idx4 = (srcRow + rx) * 4;
        if (sourceRgba[idx4 + 3] === 0 && mode === 'erase') continue;

        const dr = sourceRgba[idx4] - tr;
        const dg = sourceRgba[idx4 + 1] - tg;
        const db = sourceRgba[idx4 + 2] - tb;
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);
        if (dist > outerDist) continue;

        const strength = dist <= hardDist ? 1 : Math.max(0, 1 - (dist - hardDist) / softSpan);
        const cur = tile[tileRow + rx];
        const next =
          mode === 'erase'
            ? Math.min(cur, Math.round(255 * (1 - strength)))
            : Math.max(cur, Math.round(255 * strength));

        if (next !== cur) {
          if (!tileModified) {
            snapshots.set(tileIndex, new Uint8Array(tile));
            tileModified = true;
          }
          tile[tileRow + rx] = next;
        }
      }
    }
  }

  return captureTileDiffs(layer, snapshots);
}

/**
 * Scanline polygon fill on the tiled mask layer for Lasso erase/restore.
 */
export function applyLassoToTiledMask(params: {
  readonly layer: TiledAlphaMaskLayer;
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly mode: 'erase' | 'restore';
}): TileDiffEntry[] {
  const { layer, points, mode } = params;
  if (points.length < 3) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  const startY = Math.max(0, Math.floor(minY));
  const endY = Math.min(layer.height - 1, Math.ceil(maxY));
  const startX = Math.max(0, Math.floor(minX));
  const endX = Math.min(layer.width - 1, Math.ceil(maxX));
  if (endX < startX || endY < startY) return [];

  const targetVal = mode === 'erase' ? 0 : 255;
  const snapshots = new Map<number, Uint8Array>();

  const intersections: number[] = [];
  for (let py = startY; py <= endY; py += 1) {
    const sampleY = py + 0.5;
    intersections.length = 0;

    for (let i = 0; i < points.length; i += 1) {
      const p1 = points[i];
      const p2 = points[(i + 1) % points.length];
      if ((p1.y <= sampleY && p2.y > sampleY) || (p2.y <= sampleY && p1.y > sampleY)) {
        const ix = p1.x + ((sampleY - p1.y) / (p2.y - p1.y)) * (p2.x - p1.x);
        intersections.push(ix);
      }
    }

    if (intersections.length < 2) continue;
    intersections.sort((a, b) => a - b);

    const ty = Math.floor(py / layer.tileSize);
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      const rx0 = Math.max(startX, Math.ceil(intersections[k] - 0.5));
      const rx1 = Math.min(endX, Math.floor(intersections[k + 1] - 0.5));
      if (rx1 < rx0) continue;

      for (let px = rx0; px <= rx1; px += 1) {
        const tx = Math.floor(px / layer.tileSize);
        const tileIndex = ty * layer.tilesX + tx;
        const x0 = tx * layer.tileSize;
        const tw = Math.min(layer.tileSize, layer.width - x0);
        const tile = layer.tiles[tileIndex];
        const off = (py - ty * layer.tileSize) * tw + (px - x0);
        if (tile[off] !== targetVal) {
          if (!snapshots.has(tileIndex)) {
            snapshots.set(tileIndex, new Uint8Array(tile));
          }
          tile[off] = targetVal;
        }
      }
    }
  }

  return captureTileDiffs(layer, snapshots);
}

/**
 * Separable box-blur approximation of Gaussian feathering plus morphological shift
 * and interior RGB edge color decontamination (defringe).
 */
export function applyEdgeRefinementToRgba(params: {
  readonly sourceRgba: Uint8ClampedArray;
  readonly maskAlpha: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly refinement: EdgeRefinementParams;
}): Uint8ClampedArray {
  const { sourceRgba, maskAlpha, width, height, refinement } = params;
  const n = width * height;
  const out = new Uint8ClampedArray(sourceRgba.length);

  // Copy RGB initially
  for (let i = 0; i < n; i += 1) {
    const p4 = i * 4;
    out[p4] = sourceRgba[p4];
    out[p4 + 1] = sourceRgba[p4 + 1];
    out[p4 + 2] = sourceRgba[p4 + 2];
  }

  let workingAlpha = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    workingAlpha[i] = maskAlpha[i];
  }

  // 1. Morphological shift: >0 expands mask (dilate), <0 shrinks mask (erode)
  const shiftRadius = Math.round(Math.max(-10, Math.min(10, refinement.shiftPx)));
  if (shiftRadius !== 0) {
    const dilate = shiftRadius > 0;
    const rad = Math.abs(shiftRadius);
    const horiz = new Float32Array(n);
    const vert = new Float32Array(n);

    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      for (let x = 0; x < width; x += 1) {
        let best = dilate ? 0 : 255;
        const xStart = Math.max(0, x - rad);
        const xEnd = Math.min(width - 1, x + rad);
        for (let kx = xStart; kx <= xEnd; kx += 1) {
          const val = workingAlpha[rowOff + kx];
          if (dilate ? val > best : val < best) best = val;
        }
        horiz[rowOff + x] = best;
      }
    }

    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      const yStart = Math.max(0, y - rad);
      const yEnd = Math.min(height - 1, y + rad);
      for (let x = 0; x < width; x += 1) {
        let best = dilate ? 0 : 255;
        for (let ky = yStart; ky <= yEnd; ky += 1) {
          const val = horiz[ky * width + x];
          if (dilate ? val > best : val < best) best = val;
        }
        vert[rowOff + x] = best;
      }
    }
    workingAlpha = vert;
  }

  // 2. O(N) sliding-window separable 2-pass feather blur
  const featherRadius = Math.round(Math.max(0, Math.min(14, refinement.featherPx)));
  if (featherRadius > 0) {
    const horiz = new Float32Array(n);
    const next = new Float32Array(n);
    for (let pass = 0; pass < 2; pass += 1) {
      for (let y = 0; y < height; y += 1) {
        const rowOff = y * width;
        let sum = 0;
        let count = 0;
        const initEnd = Math.min(width - 1, featherRadius);
        for (let x = 0; x <= initEnd; x += 1) {
          sum += workingAlpha[rowOff + x];
          count += 1;
        }
        horiz[rowOff] = sum / count;
        for (let x = 1; x < width; x += 1) {
          const addX = x + featherRadius;
          if (addX < width) {
            sum += workingAlpha[rowOff + addX];
            count += 1;
          }
          const remX = x - featherRadius - 1;
          if (remX >= 0) {
            sum -= workingAlpha[rowOff + remX];
            count -= 1;
          }
          horiz[rowOff + x] = sum / count;
        }
      }

      for (let x = 0; x < width; x += 1) {
        let sum = 0;
        let count = 0;
        const initEnd = Math.min(height - 1, featherRadius);
        for (let y = 0; y <= initEnd; y += 1) {
          sum += horiz[y * width + x];
          count += 1;
        }
        next[x] = sum / count;
        for (let y = 1; y < height; y += 1) {
          const addY = y + featherRadius;
          if (addY < height) {
            sum += horiz[addY * width + x];
            count += 1;
          }
          const remY = y - featherRadius - 1;
          if (remY >= 0) {
            sum -= horiz[remY * width + x];
            count -= 1;
          }
          next[y * width + x] = sum / count;
        }
      }
      workingAlpha = new Float32Array(next);
    }
  }

  // 3. Defringe (edge color decontamination): replace semi-transparent fringe RGB
  // by sampling nearest high-opacity interior pixels within 3px ring
  const defringeStrength = Math.max(0, Math.min(1, refinement.defringePct / 100));
  if (defringeStrength > 0.01) {
    const sampleR = 3;
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOff + x;
        const a = workingAlpha[idx];
        if (a <= 2 || a >= 242) continue;

        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let weightSum = 0;

        const ky0 = Math.max(0, y - sampleR);
        const ky1 = Math.min(height - 1, y + sampleR);
        const kx0 = Math.max(0, x - sampleR);
        const kx1 = Math.min(width - 1, x + sampleR);

        for (let ky = ky0; ky <= ky1; ky += 1) {
          const kOff = ky * width;
          for (let kx = kx0; kx <= kx1; kx += 1) {
            const ka = workingAlpha[kOff + kx];
            if (ka < 238) continue;
            const p4 = (kOff + kx) * 4;
            const distW = 1 / Math.max(1, Math.hypot(kx - x, ky - y));
            sumR += sourceRgba[p4] * distW;
            sumG += sourceRgba[p4 + 1] * distW;
            sumB += sourceRgba[p4 + 2] * distW;
            weightSum += distW;
          }
        }

        if (weightSum > 0) {
          const p4 = idx * 4;
          const cleanR = sumR / weightSum;
          const cleanG = sumG / weightSum;
          const cleanB = sumB / weightSum;
          out[p4] = Math.round(out[p4] * (1 - defringeStrength) + cleanR * defringeStrength);
          out[p4 + 1] = Math.round(out[p4 + 1] * (1 - defringeStrength) + cleanG * defringeStrength);
          out[p4 + 2] = Math.round(out[p4 + 2] * (1 - defringeStrength) + cleanB * defringeStrength);
        }
      }
    }
  }

  for (let i = 0; i < n; i += 1) {
    out[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(workingAlpha[i])));
  }

  return out;
}
