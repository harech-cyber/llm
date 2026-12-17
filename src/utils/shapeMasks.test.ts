import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHAPE_MASK_IDS,
  applyShapeMaskToRgba,
  evaluateShapeMaskCoverage,
} from './shapeMasks';

test('shape masks preserve center opaque and clear outer corners', () => {
  for (const shapeId of SHAPE_MASK_IDS) {
    const center = evaluateShapeMaskCoverage(shapeId, 0.5, 0.5);
    assert.ok(center > 0.9, `expected center opaque for ${shapeId}, got ${center}`);

    if (shapeId !== 'none') {
      const topLeftCorner = evaluateShapeMaskCoverage(shapeId, 0.02, 0.02);
      const bottomRightCorner = evaluateShapeMaskCoverage(shapeId, 0.98, 0.98);
      assert.ok(topLeftCorner < 0.05, `expected corner cleared for ${shapeId}`);
      assert.ok(bottomRightCorner < 0.05, `expected corner cleared for ${shapeId}`);
    }
  }
});

test('heart and star masks capture characteristic lobes and concave cutouts', () => {
  // Heart top-center dip should be carved near top edge (0.5, 0.14) while left lobe (0.33, 0.28) is inside
  assert.ok(evaluateShapeMaskCoverage('heart', 0.33, 0.28) > 0.8);
  assert.ok(evaluateShapeMaskCoverage('heart', 0.5, 0.12) < 0.2);

  // Star top tip (0.5, 0.09) is inside, right-upper concave notch (0.78, 0.14) is outside
  assert.ok(evaluateShapeMaskCoverage('star', 0.5, 0.09) > 0.7);
  assert.ok(evaluateShapeMaskCoverage('star', 0.78, 0.14) < 0.2);
});

test('applyShapeMaskToRgba modulates alpha without touching RGB channels', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4] = 40;
    rgba[i * 4 + 1] = 150;
    rgba[i * 4 + 2] = 220;
    rgba[i * 4 + 3] = 255;
  }

  const out = applyShapeMaskToRgba(rgba, w, h, 'circle');
  const cornerAlpha = out[3];
  const centerIdx4 = (8 * w + 8) * 4;
  assert.equal(cornerAlpha, 0);
  assert.equal(out[centerIdx4 + 3], 255);
  assert.equal(out[centerIdx4], 40);
});
