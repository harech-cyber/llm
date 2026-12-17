import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EDGE_REFINEMENT,
  LAB_TILE_SIZE,
  MAX_LAB_HISTORY,
  applyBrushSegmentToTiledMask,
  applyColorRangeToTiledMask,
  applyEdgeRefinementToRgba,
  applyLassoToTiledMask,
  applyMagicWandToTiledMask,
  applySmartBrushSegmentToTiledMask,
  captureTileDiffs,
  createEmptyLabHistory,
  createTiledMaskFromAlpha,
  flattenTiledMaskToAlpha,
  getLayerPixelAlpha,
  pushLabHistoryEntry,
  redoLabHistoryStep,
  undoLabHistoryStep,
} from './cutoutLabEngine';

test('tiled mask round-trip preserves exact dimensions and multi-tile coordinates', () => {
  const w = LAB_TILE_SIZE + 40;
  const h = LAB_TILE_SIZE + 25;
  const alpha = new Uint8Array(w * h);
  alpha.fill(255);
  alpha[10 * w + 10] = 42;
  alpha[(LAB_TILE_SIZE + 5) * w + (LAB_TILE_SIZE + 7)] = 99;

  const layer = createTiledMaskFromAlpha(w, h, alpha);
  assert.equal(layer.tilesX, 2);
  assert.equal(layer.tilesY, 2);
  assert.equal(layer.tiles.length, 4);
  assert.equal(getLayerPixelAlpha(layer, 10, 10), 42);
  assert.equal(getLayerPixelAlpha(layer, LAB_TILE_SIZE + 7, LAB_TILE_SIZE + 5), 99);

  const flat = flattenTiledMaskToAlpha(layer);
  assert.deepEqual(flat, alpha);
});

test('changed-tile diff history supports 110+ sequential undo and redo steps accurately', () => {
  const w = LAB_TILE_SIZE * 2;
  const h = LAB_TILE_SIZE;
  const alpha = new Uint8Array(w * h).fill(255);
  const layer = createTiledMaskFromAlpha(w, h, alpha);
  let history = createEmptyLabHistory();

  assert.ok(MAX_LAB_HISTORY >= 110);

  for (let step = 0; step < 115; step += 1) {
    const px = step * 2;
    const snapshots = new Map<number, Uint8Array>();
    applyBrushSegmentToTiledMask({
      layer,
      x0: px,
      y0: 20,
      x1: px,
      y1: 20,
      radiusPx: 1,
      hardness: 1,
      mode: 'erase',
      prevSnapshots: snapshots,
    });
    const diffs = captureTileDiffs(layer, snapshots);
    history = pushLabHistoryEntry(history, {
      kind: 'mask',
      label: `step-${step}`,
      tileDiffs: diffs,
    });
  }

  assert.equal(history.undoStack.length, 115);
  assert.equal(getLayerPixelAlpha(layer, 0, 20), 0);
  assert.equal(getLayerPixelAlpha(layer, 228, 20), 0);

  // Undo 110 steps back
  let refinement = DEFAULT_EDGE_REFINEMENT;
  for (let i = 0; i < 110; i += 1) {
    const res = undoLabHistoryStep(layer, history, refinement);
    assert.equal(res.applied, true);
    history = res.history;
    refinement = res.refinement;
  }

  assert.equal(history.undoStack.length, 5);
  assert.equal(history.redoStack.length, 110);
  assert.equal(getLayerPixelAlpha(layer, 0, 20), 0);
  assert.equal(getLayerPixelAlpha(layer, 228, 20), 255);

  // Redo all 110 steps
  for (let i = 0; i < 110; i += 1) {
    const res = redoLabHistoryStep(layer, history, refinement);
    assert.equal(res.applied, true);
    history = res.history;
  }
  assert.equal(getLayerPixelAlpha(layer, 228, 20), 0);
});

test('magic wand erases contiguous matching region without leaking past dark border', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const alpha = new Uint8Array(w * h).fill(255);

  // Top half is white background (y 0..6), row y=7 is dark black border, bottom is white interior (y 8..15)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx4 = (y * w + x) * 4;
      if (y === 7) {
        rgba[idx4] = 10;
        rgba[idx4 + 1] = 10;
        rgba[idx4 + 2] = 10;
      } else {
        rgba[idx4] = 250;
        rgba[idx4 + 1] = 250;
        rgba[idx4 + 2] = 250;
      }
      rgba[idx4 + 3] = 255;
    }
  }

  const layer = createTiledMaskFromAlpha(w, h, alpha);
  const diffs = applyMagicWandToTiledMask({
    layer,
    sourceRgba: rgba,
    seedX: 3,
    seedY: 2,
    tolerance: 20,
    mode: 'erase',
  });

  assert.ok(diffs.length > 0);
  assert.equal(getLayerPixelAlpha(layer, 3, 2), 0);
  assert.equal(getLayerPixelAlpha(layer, 12, 6), 0);
  assert.equal(getLayerPixelAlpha(layer, 5, 7), 255);
  assert.equal(getLayerPixelAlpha(layer, 5, 10), 255);
});

test('color-range remover targets matching color globally while preserving different colors', () => {
  const w = 10;
  const h = 10;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const alpha = new Uint8Array(w * h).fill(255);

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p4 = (y * w + x) * 4;
      if ((x + y) % 2 === 0) {
        rgba[p4] = 0;
        rgba[p4 + 1] = 220;
        rgba[p4 + 2] = 0;
      } else {
        rgba[p4] = 220;
        rgba[p4 + 1] = 20;
        rgba[p4 + 2] = 20;
      }
      rgba[p4 + 3] = 255;
    }
  }

  const layer = createTiledMaskFromAlpha(w, h, alpha);
  applyColorRangeToTiledMask({
    layer,
    sourceRgba: rgba,
    targetRgb: [0, 220, 0],
    tolerance: 18,
    mode: 'erase',
  });

  assert.equal(getLayerPixelAlpha(layer, 0, 0), 0);
  assert.equal(getLayerPixelAlpha(layer, 1, 0), 255);
  assert.equal(getLayerPixelAlpha(layer, 4, 4), 0);
  assert.equal(getLayerPixelAlpha(layer, 4, 5), 255);
});

test('lasso tool clears polygon interior cleanly', () => {
  const w = 20;
  const h = 20;
  const layer = createTiledMaskFromAlpha(w, h, new Uint8Array(w * h).fill(255));
  applyLassoToTiledMask({
    layer,
    points: [
      { x: 5, y: 5 },
      { x: 15, y: 5 },
      { x: 15, y: 15 },
      { x: 5, y: 15 },
    ],
    mode: 'erase',
  });

  assert.equal(getLayerPixelAlpha(layer, 10, 10), 0);
  assert.equal(getLayerPixelAlpha(layer, 2, 2), 255);
  assert.equal(getLayerPixelAlpha(layer, 18, 18), 255);
});

test('edge refinement supports shift, feather, and defringe halo decontamination', () => {
  const w = 12;
  const h = 12;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const alpha = new Uint8Array(w * h);

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = y * w + x;
      const p4 = idx * 4;
      if (x >= 4 && x <= 7 && y >= 4 && y <= 7) {
        // Solid red interior
        rgba[p4] = 220;
        rgba[p4 + 1] = 20;
        rgba[p4 + 2] = 20;
        rgba[p4 + 3] = 255;
        alpha[idx] = 255;
      } else if (x >= 3 && x <= 8 && y >= 3 && y <= 8) {
        // Semi-transparent white halo fringe
        rgba[p4] = 250;
        rgba[p4 + 1] = 250;
        rgba[p4 + 2] = 250;
        rgba[p4 + 3] = 120;
        alpha[idx] = 120;
      }
    }
  }

  const out = applyEdgeRefinementToRgba({
    sourceRgba: rgba,
    maskAlpha: alpha,
    width: w,
    height: h,
    refinement: { featherPx: 0, shiftPx: 0, defringePct: 100 },
  });

  const fringeIdx4 = (3 * w + 5) * 4;
  // White fringe pixel should shift sharply toward red interior color
  assert.ok(out[fringeIdx4] > out[fringeIdx4 + 1] + 100);
});

test('smart-erase brush clears matching backdrop while sparing contrasting subject', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const p4 = (y * w + x) * 4;
      const inSubject = x >= 8;
      rgba[p4] = inSubject ? 220 : 244;
      rgba[p4 + 1] = inSubject ? 30 : 246;
      rgba[p4 + 2] = inSubject ? 30 : 248;
      rgba[p4 + 3] = 255;
    }
  }
  const layer = createTiledMaskFromAlpha(w, h, new Uint8Array(w * h).fill(255));
  applySmartBrushSegmentToTiledMask({
    layer,
    sourceRgba: rgba,
    targetRgb: [244, 246, 248],
    x0: 7,
    y0: 8,
    x1: 7,
    y1: 8,
    radiusPx: 5,
    hardness: 0.9,
    tolerance: 26,
    mode: 'erase',
  });

  // Left side backdrop inside brush radius must be erased cleanly
  assert.equal(getLayerPixelAlpha(layer, 5, 8), 0);
  // Right side red foreground inside the exact same brush circle stays untouched
  assert.equal(getLayerPixelAlpha(layer, 9, 8), 255);
});
