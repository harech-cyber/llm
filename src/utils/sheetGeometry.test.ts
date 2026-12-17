import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBestFitSingleStickerMm,
  computeDefaultStickerSizeMm,
  computeEffectiveDpi,
  computeStickerCollisions,
  doRectsOverlapMm,
  doesPlacementFitCleanly,
  findNextFreePlacementMm,
  getPageDimensionsMm,
  isOutsideMargins,
  tryFindFreePlacementMm,
} from './sheetGeometry';

test('getPageDimensionsMm returns exact A4, A5, and Letter millimeter dimensions', () => {
  assert.deepEqual(getPageDimensionsMm('A4', 'portrait'), { widthMm: 210, heightMm: 297 });
  assert.deepEqual(getPageDimensionsMm('A4', 'landscape'), { widthMm: 297, heightMm: 210 });
  assert.deepEqual(getPageDimensionsMm('A5', 'portrait'), { widthMm: 148, heightMm: 210 });
  assert.deepEqual(getPageDimensionsMm('Letter', 'portrait'), { widthMm: 215.9, heightMm: 279.4 });
});

test('isOutsideMargins detects stickers crossing printer-safe margin', () => {
  assert.equal(
    isOutsideMargins({ xMm: 5, yMm: 5, widthMm: 40, heightMm: 40, rotationDeg: 0 }, 210, 297, 5),
    false,
  );
  assert.equal(
    isOutsideMargins({ xMm: 4, yMm: 5, widthMm: 40, heightMm: 40, rotationDeg: 0 }, 210, 297, 5),
    true,
  );
  assert.equal(
    isOutsideMargins({ xMm: 170, yMm: 255, widthMm: 40, heightMm: 40, rotationDeg: 0 }, 210, 297, 5),
    true,
  );
});

test('doRectsOverlapMm handles both unrotated and 90/45-degree rotated rectangles', () => {
  assert.equal(
    doRectsOverlapMm(
      { xMm: 10, yMm: 10, widthMm: 40, heightMm: 20, rotationDeg: 0 },
      { xMm: 50, yMm: 10, widthMm: 40, heightMm: 20, rotationDeg: 0 },
    ),
    false,
  );
  assert.equal(
    doRectsOverlapMm(
      { xMm: 10, yMm: 10, widthMm: 40, heightMm: 20, rotationDeg: 0 },
      { xMm: 45, yMm: 15, widthMm: 40, heightMm: 20, rotationDeg: 0 },
    ),
    true,
  );
  // 90-degree rotated thin bar crosses horizontal bar
  assert.equal(
    doRectsOverlapMm(
      { xMm: 20, yMm: 30, widthMm: 60, heightMm: 10, rotationDeg: 0 },
      { xMm: 20, yMm: 30, widthMm: 60, heightMm: 10, rotationDeg: 90 },
    ),
    true,
  );
});

test('computeEffectiveDpi calculates minimum axis DPI and quality tier', () => {
  // 600px at 50.8mm (2 inches) = 300 DPI
  assert.deepEqual(computeEffectiveDpi(600, 600, 50.8, 50.8), { dpi: 300, quality: 'good' });
  // 400px at 50.8mm (2 inches) = 200 DPI
  assert.deepEqual(computeEffectiveDpi(400, 600, 50.8, 50.8), { dpi: 200, quality: 'fair' });
  // 200px at 50.8mm (2 inches) = 100 DPI
  assert.deepEqual(computeEffectiveDpi(200, 600, 50.8, 50.8), { dpi: 100, quality: 'low' });
});

test('findNextFreePlacementMm places stickers without overlap and respects 5mm margin and 3mm gap', () => {
  const first = findNextFreePlacementMm([], 50, 40, 0, 210, 297, 5, 3);
  assert.deepEqual(first, { xMm: 5, yMm: 5 });

  const second = findNextFreePlacementMm(
    [{ xMm: 5, yMm: 5, widthMm: 50, heightMm: 40, rotationDeg: 0 }],
    50,
    40,
    0,
    210,
    297,
    5,
    3,
  );
  assert.deepEqual(second, { xMm: 58, yMm: 5 });

  const collisions = computeStickerCollisions(
    [
      { id: '1', xMm: first.xMm, yMm: first.yMm, widthMm: 50, heightMm: 40, rotationDeg: 0 },
      { id: '2', xMm: second.xMm, yMm: second.yMm, widthMm: 50, heightMm: 40, rotationDeg: 0 },
    ],
    210,
    297,
    5,
  );
  assert.deepEqual(collisions['1'], { overlapping: false, outOfMargin: false });
  assert.deepEqual(collisions['2'], { overlapping: false, outOfMargin: false });
});

test('computeDefaultStickerSizeMm preserves image aspect ratio', () => {
  assert.deepEqual(computeDefaultStickerSizeMm(1000, 500, 48), { widthMm: 48, heightMm: 24 });
  assert.deepEqual(computeDefaultStickerSizeMm(500, 1000, 48), { widthMm: 24, heightMm: 48 });
});

test('tryFindFreePlacementMm returns null when full and rotates 90deg when needed', () => {
  const existing = [{ xMm: 5, yMm: 5, widthMm: 150, heightMm: 280, rotationDeg: 0 }];
  // 120 x 40 won't fit unrotated in remaining 47mm strip, but fits rotated 90deg!
  const rotatedFit = tryFindFreePlacementMm(existing, 120, 40, 0, true, 210, 297, 5, 3);
  assert.ok(rotatedFit !== null);
  assert.equal(rotatedFit.rotationDeg, 90);

  // If allowRotate90 is false, it cannot fit and returns null
  const noRotateFit = tryFindFreePlacementMm(existing, 120, 40, 0, false, 210, 297, 5, 3);
  assert.equal(noRotateFit, null);

  assert.equal(
    doesPlacementFitCleanly(
      { xMm: 5, yMm: 5, widthMm: 40, heightMm: 40, rotationDeg: 0 },
      [],
      210,
      297,
      5,
      3,
    ),
    true,
  );
  assert.equal(
    doesPlacementFitCleanly(
      { xMm: 5, yMm: 5, widthMm: 205, heightMm: 40, rotationDeg: 0 },
      [],
      210,
      297,
      5,
      3,
    ),
    false,
  );
});

test('computeBestFitSingleStickerMm maximizes sticker dimensions inside usable page area while preserving aspect ratio', () => {
  // 2:1 landscape sticker on 200x287 portrait A4 rotates 90deg to 287x143.5mm to maximize area
  const fit = computeBestFitSingleStickerMm(800, 400, 200, 287);
  assert.equal(fit.rotationDeg, 90);
  assert.ok(fit.widthMm >= 286 && fit.widthMm <= 287);
  assert.ok(fit.heightMm >= 143 && fit.heightMm <= 144);

  // On 287x200 landscape A4, it stays 0deg at 287x143.5mm
  const landscapeFit = computeBestFitSingleStickerMm(800, 400, 287, 200);
  assert.equal(landscapeFit.rotationDeg, 0);
  assert.ok(landscapeFit.widthMm >= 286 && landscapeFit.widthMm <= 287);
  assert.ok(landscapeFit.heightMm >= 143 && landscapeFit.heightMm <= 144);

  const tall = computeBestFitSingleStickerMm(400, 800, 200, 287);
  assert.equal(tall.rotationDeg, 0);
  assert.ok(tall.heightMm >= 286);
  assert.ok(tall.widthMm >= 143 && tall.widthMm <= 144);
});

test('tryFindFreePlacementMm uses arbitrary non-90 angles when orthogonal orientations cannot fit', () => {
  // 305x18 bar cannot fit horizontally (305 > 200) or vertically (305 > 287),
  // but fits diagonally inside A4 usable (200x287)!
  const diagFit = tryFindFreePlacementMm([], 305, 18, 0, true, 210, 297, 5, 3);
  assert.ok(diagFit !== null);
  assert.notEqual(diagFit.rotationDeg % 90, 0);
});
