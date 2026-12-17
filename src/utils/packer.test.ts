import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLivePaperStats,
  computeSheetFillStats,
  packStickersMultiStart,
  type PackItemInput,
} from './packer';
import { computeStickerCollisions } from './sheetGeometry';

const A4_CONFIG = {
  pageWidthMm: 210,
  pageHeightMm: 297,
  marginMm: 5,
  gapMm: 3,
};

test('packStickersMultiStart packs many stickers without overlap or margin violations', () => {
  const items: PackItemInput[] = Array.from({ length: 18 }, (_, i) => ({
    id: `s-${i}`,
    widthMm: i % 2 === 0 ? 48 : 65,
    heightMm: i % 3 === 0 ? 32 : 45,
    currentRotationDeg: 0,
    lockOrientation: false,
  }));

  const res = packStickersMultiStart(items, A4_CONFIG);
  assert.equal(res.placements.length, items.length);
  assert.equal(res.pageCount, 1);
  assert.ok(res.paperUsedPct > 0 && res.paperUsedPct <= 100);
  assert.equal(res.perPageFillPct.length, 1);

  const collisions = computeStickerCollisions(
    res.placements,
    A4_CONFIG.pageWidthMm,
    A4_CONFIG.pageHeightMm,
    A4_CONFIG.marginMm,
  );
  for (const p of res.placements) {
    assert.deepEqual(collisions[p.id], { overlapping: false, outOfMargin: false });
    // Ensure rotations are strictly 0, 90, 180, or 270 (never mirrored)
    assert.ok([0, 90, 180, 270].includes(p.rotationDeg));
  }
});

test('packStickersMultiStart rotates unlocked stickers 90 degrees to fit tighter', () => {
  // 1 tall block (150 x 280) leaves a 47 x 287 mm side strip; 2 bars of 120 x 40 mm
  // can only fit on the same A4 page by rotating 90 or 270 degrees to 40 x 120 mm!
  const items: PackItemInput[] = [
    { id: 'tall', widthMm: 150, heightMm: 280, currentRotationDeg: 0, lockOrientation: false },
    { id: 'bar-1', widthMm: 120, heightMm: 40, currentRotationDeg: 0, lockOrientation: false },
    { id: 'bar-2', widthMm: 120, heightMm: 40, currentRotationDeg: 0, lockOrientation: false },
  ];

  const res = packStickersMultiStart(items, A4_CONFIG);
  assert.equal(res.pageCount, 1);
  const bars = res.placements.filter((p) => p.id.startsWith('bar-'));
  assert.ok(bars.every((p) => p.rotationDeg === 90 || p.rotationDeg === 270));

  const cols = computeStickerCollisions(
    res.placements,
    A4_CONFIG.pageWidthMm,
    A4_CONFIG.pageHeightMm,
    A4_CONFIG.marginMm,
  );
  for (const p of res.placements) {
    assert.deepEqual(cols[p.id], { overlapping: false, outOfMargin: false });
  }
});

test('lockOrientation strictly preserves original sticker rotation including arbitrary angles', () => {
  const items: PackItemInput[] = [
    { id: 'locked-0', widthMm: 195, heightMm: 45, currentRotationDeg: 0, lockOrientation: true },
    { id: 'locked-180', widthMm: 195, heightMm: 45, currentRotationDeg: 180, lockOrientation: true },
    { id: 'locked-45', widthMm: 50, heightMm: 30, currentRotationDeg: 45, lockOrientation: true },
  ];

  const res = packStickersMultiStart(items, A4_CONFIG);
  const p0 = res.placements.find((p) => p.id === 'locked-0')!;
  const p1 = res.placements.find((p) => p.id === 'locked-180')!;
  const p2 = res.placements.find((p) => p.id === 'locked-45')!;
  assert.equal(p0.rotationDeg, 0);
  assert.equal(p1.rotationDeg, 180);
  assert.equal(p2.rotationDeg, 45);

  const cols = computeStickerCollisions(
    res.placements,
    A4_CONFIG.pageWidthMm,
    A4_CONFIG.pageHeightMm,
    A4_CONFIG.marginMm,
  );
  for (const p of res.placements) {
    assert.deepEqual(cols[p.id], { overlapping: false, outOfMargin: false });
  }
});

test('packStickersMultiStart spills to minimum pages and optimizes emptiest last page', () => {
  const items: PackItemInput[] = Array.from({ length: 12 }, (_, i) => ({
    id: `big-${i}`,
    widthMm: 95,
    heightMm: 90,
    currentRotationDeg: 0,
    lockOrientation: false,
  }));

  const res = packStickersMultiStart(items, A4_CONFIG);
  // 6 fit per A4 page (2 cols x 3 rows), so 12 fit in 2 pages cleanly!
  assert.equal(res.pageCount, 2);

  for (let page = 0; page < res.pageCount; page += 1) {
    const pagePlacements = res.placements.filter((p) => p.pageIndex === page);
    const cols = computeStickerCollisions(
      pagePlacements,
      A4_CONFIG.pageWidthMm,
      A4_CONFIG.pageHeightMm,
      A4_CONFIG.marginMm,
    );
    for (const p of pagePlacements) {
      assert.deepEqual(cols[p.id], { overlapping: false, outOfMargin: false });
    }
  }
});

test('computeSheetFillStats reports exact fill percentage', () => {
  const stats = computeSheetFillStats(
    [{ widthMm: 100, heightMm: 100 }],
    { pageWidthMm: 210, pageHeightMm: 297, marginMm: 5, gapMm: 3 },
  );
  // Usable = 200 * 287 = 57400; 10000 / 57400 = 17.4%
  assert.equal(stats.fillPct, 17.4);
});

test('computeLivePaperStats computes per-page fill %, paper used %, and saved %', () => {
  const live = computeLivePaperStats([
    {
      placements: [{ id: 'a', xMm: 5, yMm: 5, widthMm: 100, heightMm: 100, rotationDeg: 0 }],
      pageWidthMm: 210,
      pageHeightMm: 297,
      marginMm: 5,
      gapMm: 3,
    },
    {
      placements: [],
      pageWidthMm: 210,
      pageHeightMm: 297,
      marginMm: 5,
      gapMm: 3,
    },
  ]);
  assert.deepEqual(live.perPageFillPct, [17.4, 0]);
  assert.equal(live.paperUsedPct, 8.7);
  assert.equal(live.paperSavedPct, 0);
});

test('packStickersMultiStart avoids partially-used sheet obstacles while spilling cleanly to blank pages', () => {
  const topHalfUsed = [{ xMm: 5, yMm: 5, widthMm: 200, heightMm: 140 }];
  const items: PackItemInput[] = Array.from({ length: 8 }, (_, i) => ({
    id: `obs-stk-${i}`,
    widthMm: 55,
    heightMm: 55,
    currentRotationDeg: 0,
    lockOrientation: false,
  }));

  const res = packStickersMultiStart(items, {
    ...A4_CONFIG,
    obstaclesByPageIndex: { 0: topHalfUsed },
  });

  // Page 0 items must start cleanly below y = 5 + 140 + 3 = 148
  const p0 = res.placements.filter((p) => p.pageIndex === 0);
  assert.ok(p0.length > 0);
  for (const p of p0) {
    assert.ok(p.yMm >= 147.9, `Expected yMm below top obstacle, got ${p.yMm}`);
  }
  // Spilled page 1 items can start right at top margin 5mm
  const p1 = res.placements.filter((p) => p.pageIndex === 1);
  if (p1.length > 0) {
    assert.ok(p1.some((p) => p.yMm <= 10));
  }
});

