import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompactContourGrid,
  computeEuclideanDistanceField,
  extractOuterContourPolygons,
  renderWhiteBorderRgba,
} from './stickerContour';
import {
  DEFAULT_CUTOUT_WHITE_BORDER_MM,
  resolveDefaultWhiteBorderMm,
} from './stickerRenderCache';

test('computeEuclideanDistanceField computes exact Euclidean pixel distances', () => {
  const mask = new Uint8Array(9 * 9);
  mask[4 * 9 + 4] = 1; // single center foreground pixel at (4,4)
  const dist = computeEuclideanDistanceField(mask, 9, 9);

  assert.equal(dist[4 * 9 + 4], 0);
  assert.equal(dist[4 * 9 + 5], 1);
  assert.ok(Math.abs(dist[1 * 9 + 1] - Math.hypot(3, 3)) < 1e-4);
  assert.ok(Math.abs(dist[0 * 9 + 4] - 4) < 1e-4);
});

test('renderWhiteBorderRgba adds smooth padded white border without clipping', () => {
  const w = 10;
  const h = 10;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Solid red 4x4 square in center (3..6, 3..6)
  for (let y = 3; y <= 6; y += 1) {
    for (let x = 3; x <= 6; x += 1) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 220;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 30;
      rgba[idx + 3] = 255;
    }
  }

  const res = renderWhiteBorderRgba(rgba, w, h, 3);
  assert.ok(res.width > w && res.height > h);

  // Center red pixel stays red
  const cx = 4 + res.padX;
  const cy = 4 + res.padY;
  const centerIdx = (cy * res.width + cx) * 4;
  assert.equal(res.rgba[centerIdx], 220);
  assert.equal(res.rgba[centerIdx + 3], 255);

  // 2px outside original red square (still inside 3px border) is opaque white
  const bx = 6 + 2 + res.padX;
  const by = 4 + res.padY;
  const borderIdx = (by * res.width + bx) * 4;
  assert.equal(res.rgba[borderIdx], 255);
  assert.equal(res.rgba[borderIdx + 1], 255);
  assert.equal(res.rgba[borderIdx + 2], 255);
  assert.ok(res.rgba[borderIdx + 3] >= 240);

  // Far corner remains transparent
  assert.equal(res.rgba[3], 0);
});

test('extractOuterContourPolygons traces closed normalized contour for irregular shape', () => {
  const w = 32;
  const h = 32;
  const alpha = new Uint8Array(w * h);
  // L-shape
  for (let y = 4; y < 28; y += 1) {
    for (let x = 4; x < 14; x += 1) {
      alpha[y * w + x] = 255;
    }
  }
  for (let y = 18; y < 28; y += 1) {
    for (let x = 14; x < 28; x += 1) {
      alpha[y * w + x] = 255;
    }
  }

  const polys = extractOuterContourPolygons(alpha, w, h);
  assert.ok(polys.length >= 1);
  assert.ok(polys[0].length >= 5);
  for (const pt of polys[0]) {
    assert.ok(pt.x >= 0 && pt.x <= 1);
    assert.ok(pt.y >= 0 && pt.y <= 1);
  }
});

test('buildCompactContourGrid detects opaque rectangle vs transparent irregular mask', () => {
  const opaque = new Uint8Array(20 * 20).fill(255);
  const opaqueGrid = buildCompactContourGrid(opaque, 20, 20, 20, 20, 0);
  assert.equal(opaqueGrid.isTransparent, false);
  assert.equal(opaqueGrid.polygons.length, 1);
  assert.equal(opaqueGrid.polygons[0].length, 4);

  const circle = new Uint8Array(40 * 40);
  for (let y = 0; y < 40; y += 1) {
    for (let x = 0; x < 40; x += 1) {
      if (Math.hypot(x - 20, y - 20) <= 14) {
        circle[y * 40 + x] = 255;
      }
    }
  }
  const circleGrid = buildCompactContourGrid(circle, 40, 40, 40, 40, 2);
  assert.equal(circleGrid.isTransparent, true);
  assert.ok(circleGrid.polygons.length >= 1);
});

test('DEFAULT_CUTOUT_WHITE_BORDER_MM defaults to 0 while honoring explicit overrides', () => {
  assert.equal(DEFAULT_CUTOUT_WHITE_BORDER_MM, 0);
  assert.equal(resolveDefaultWhiteBorderMm(undefined, undefined), 0);
  assert.equal(
    resolveDefaultWhiteBorderMm(
      {
        id: 'i1',
        projectId: 'p1',
        name: 'test.png',
        mimeType: 'image/png',
        sizeBytes: 100,
        originalBlob: new Blob([]),
        orientedBlob: new Blob([]),
        thumbnailBlob: new Blob([]),
        width: 100,
        height: 100,
        exifOrientation: 1,
        state: 'cutout_done',
        createdAt: 1,
        updatedAt: 1,
      },
      undefined,
    ),
    0,
  );
  assert.equal(
    resolveDefaultWhiteBorderMm(
      undefined,
      {
        id: 's1',
        projectId: 'p1',
        inboxId: 'i1',
        name: 'test.png',
        cutoutBlob: new Blob([]),
        thumbnailBlob: new Blob([]),
        widthMm: 50,
        heightMm: 50,
        whiteBorderMm: 3,
        updatedAt: 1,
      },
    ),
    3,
  );
});
