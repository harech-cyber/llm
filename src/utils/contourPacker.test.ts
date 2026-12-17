import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PackCancelledError,
  computeContourCollisions,
  growPlacementToFill,
  packStickersContourAsync,
  planSheetWithPriorityStickerAsync,
  scaleAllPlacementsToFillSheet,
  type ContourMaskInput,
  type ContourPackItemInput,
} from './contourPacker';
import type { PackConfig } from './packer';

const A4_CONFIG: PackConfig = {
  pageWidthMm: 210,
  pageHeightMm: 297,
  marginMm: 5,
  gapMm: 3,
};

function makeLShapeMask(size: number = 64): ContourMaskInput {
  const alpha = new Uint8Array(size * size);
  const arm = Math.round(size * 0.34);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (x < arm || y >= size - arm) {
        alpha[y * size + x] = 255;
      }
    }
  }
  return { width: size, height: size, alpha, isTransparent: true };
}

test('packStickersContourAsync interlocks L-shapes tighter than rectangle bounding boxes', async () => {
  const lMask = makeLShapeMask(64);
  // Two 120x120 L-shapes cannot fit side-by-side as bounding rectangles on A4 (200x287 usable),
  // AND stacked as rectangles: 120 + 3 + 120 = 243mm height.
  // When interlocked at 0deg + 180deg, the second L nests into the notch of the first L,
  // saving ~40mm+ of vertical paper height!
  const items: ContourPackItemInput[] = [
    {
      id: 'l1',
      inboxId: 'l-shape',
      widthMm: 120,
      heightMm: 120,
      currentRotationDeg: 0,
      lockOrientation: false,
      contourMask: lMask,
    },
    {
      id: 'l2',
      inboxId: 'l-shape',
      widthMm: 120,
      heightMm: 120,
      currentRotationDeg: 0,
      lockOrientation: false,
      contourMask: lMask,
    },
  ];

  const res = await packStickersContourAsync(items, A4_CONFIG, { effort: 'balanced' });
  assert.equal(res.pageCount, 1);
  assert.equal(res.placements.length, 2);

  // Interlocked L-shapes should use far less vertical height than 243mm stacked rects
  const maxY = Math.max(...res.placements.map((p) => p.yMm + p.heightMm));
  assert.ok(maxY < 220, `Expected interlocked maxY < 220mm, got ${maxY}`);

  // Contour collision check must confirm zero contour overlap!
  const masks = new Map([['l-shape', lMask]]);
  const cols = computeContourCollisions(
    res.placements.map((p) => ({ ...p, inboxId: 'l-shape' })),
    masks,
    A4_CONFIG.pageWidthMm,
    A4_CONFIG.pageHeightMm,
    A4_CONFIG.marginMm,
  );
  for (const p of res.placements) {
    assert.deepEqual(cols[p.id], { overlapping: false, outOfMargin: false });
  }
});

test('packStickersContourAsync falls back cleanly to rectangle packing for opaque shapes', async () => {
  const items: ContourPackItemInput[] = Array.from({ length: 10 }, (_, i) => ({
    id: `rect-${i}`,
    widthMm: 60,
    heightMm: 40,
    currentRotationDeg: 0,
    lockOrientation: false,
  }));

  const res = await packStickersContourAsync(items, A4_CONFIG, { effort: 'instant' });
  assert.equal(res.pageCount, 1);
  assert.equal(res.placements.length, 10);
});

test('packStickersContourAsync aborts cleanly when cancelled', async () => {
  const lMask = makeLShapeMask(48);
  const items: ContourPackItemInput[] = Array.from({ length: 6 }, (_, i) => ({
    id: `s-${i}`,
    inboxId: 'l-shape',
    widthMm: 60,
    heightMm: 60,
    currentRotationDeg: 0,
    lockOrientation: false,
    contourMask: lMask,
  }));

  await assert.rejects(
    packStickersContourAsync(items, A4_CONFIG, {
      effort: 'maximum',
      isCancelled: () => true,
    }),
    (err: unknown) => err instanceof PackCancelledError,
  );
});

test('growPlacementToFill expands sticker to fill available sheet space without colliding', () => {
  const masks = new Map<string, ContourMaskInput>();
  const target = {
    id: 't1',
    inboxId: 'rect',
    xMm: 50,
    yMm: 50,
    widthMm: 30,
    heightMm: 30,
    rotationDeg: 0,
  };
  const neighbor = {
    id: 'n1',
    inboxId: 'rect',
    xMm: 120,
    yMm: 50,
    widthMm: 40,
    heightMm: 40,
    rotationDeg: 0,
  };

  const grown = growPlacementToFill(
    target,
    [neighbor],
    masks,
    A4_CONFIG.pageWidthMm,
    A4_CONFIG.pageHeightMm,
    A4_CONFIG.marginMm,
    A4_CONFIG.gapMm,
  );
  assert.equal(grown.grew, true);
  assert.ok(grown.widthMm > 80);
  // Must stay at least gapMm (3mm) away from neighbor at x=120
  assert.ok(grown.xMm + grown.widthMm <= 120 - A4_CONFIG.gapMm + 0.15);
  // Must stay inside 5mm left/top margin
  assert.ok(grown.xMm >= A4_CONFIG.marginMm - 0.1);
  assert.ok(grown.yMm >= A4_CONFIG.marginMm - 0.1);
});

test('scaleAllPlacementsToFillSheet scales stickers up uniformly while staying on 1 page', async () => {
  const items: ContourPackItemInput[] = [
    { id: 'a', widthMm: 30, heightMm: 30, currentRotationDeg: 0, lockOrientation: false },
    { id: 'b', widthMm: 30, heightMm: 30, currentRotationDeg: 0, lockOrientation: false },
    { id: 'c', widthMm: 30, heightMm: 30, currentRotationDeg: 0, lockOrientation: false },
    { id: 'd', widthMm: 30, heightMm: 30, currentRotationDeg: 0, lockOrientation: false },
  ];

  const { result, scaleFactor } = await scaleAllPlacementsToFillSheet(items, A4_CONFIG, 'instant');
  assert.equal(result.pageCount, 1);
  assert.ok(scaleFactor > 2.5, `Expected scaleFactor > 2.5, got ${scaleFactor}`);
  assert.ok(result.paperUsedPct > 55, `Expected high paper fill, got ${result.paperUsedPct}%`);
});

test('packStickersContourAsync and computeContourCollisions respect partially-used obstacles', async () => {
  const lMask = makeLShapeMask(48);
  const topObstacle = [{ xMm: 5, yMm: 5, widthMm: 200, heightMm: 120 }];
  const items: ContourPackItemInput[] = [
    {
      id: 'c1',
      inboxId: 'l-shape',
      widthMm: 65,
      heightMm: 65,
      currentRotationDeg: 0,
      lockOrientation: false,
      contourMask: lMask,
    },
    {
      id: 'c2',
      inboxId: 'l-shape',
      widthMm: 65,
      heightMm: 65,
      currentRotationDeg: 0,
      lockOrientation: false,
      contourMask: lMask,
    },
  ];

  const res = await packStickersContourAsync(
    items,
    { ...A4_CONFIG, obstacles: topObstacle },
    { effort: 'instant' },
  );
  assert.equal(res.pageCount, 1);
  for (const p of res.placements) {
    assert.ok(p.yMm >= 127.5, `Expected placement below obstacle, got ${p.yMm}`);
  }

  // Direct overlap against obstacle triggers collision flag
  const cols = computeContourCollisions(
    [
      {
        id: 'bad',
        inboxId: 'l-shape',
        xMm: 10,
        yMm: 10,
        widthMm: 50,
        heightMm: 50,
        rotationDeg: 0,
      },
    ],
    new Map([['l-shape', lMask]]),
    A4_CONFIG.pageWidthMm,
    A4_CONFIG.pageHeightMm,
    A4_CONFIG.marginMm,
    0.5,
    topObstacle,
  );
  assert.equal(cols.bad.overlapping, true);
});

test('planSheetWithPriorityStickerAsync keeps enlarged sticker exact size and rearranges neighbors on 1 sheet', async () => {
  const items: ContourPackItemInput[] = [
    { id: 'big', widthMm: 120, heightMm: 120, currentRotationDeg: 0, lockOrientation: false },
    { id: 's1', widthMm: 45, heightMm: 45, currentRotationDeg: 0, lockOrientation: false },
    { id: 's2', widthMm: 45, heightMm: 45, currentRotationDeg: 0, lockOrientation: false },
    { id: 's3', widthMm: 45, heightMm: 45, currentRotationDeg: 0, lockOrientation: false },
  ];

  const plan = await planSheetWithPriorityStickerAsync(items, 'big', A4_CONFIG, 'instant');
  assert.equal(plan.fitsOnOnePage, true);
  assert.equal(plan.overflowReport, null);
  const packedBig = plan.result.placements.find((p) => p.id === 'big');
  assert.ok(packedBig !== undefined);
  assert.equal(packedBig.widthMm, 120);
  assert.equal(packedBig.heightMm, 120);
});

test('planSheetWithPriorityStickerAsync shrinks neighbors proportionally so enlarged sticker + all items stay on 1 sheet', async () => {
  const items: ContourPackItemInput[] = [
    { id: 'giant', widthMm: 185, heightMm: 200, currentRotationDeg: 0, lockOrientation: false },
    { id: 'n1', widthMm: 70, heightMm: 70, currentRotationDeg: 0, lockOrientation: false },
    { id: 'n2', widthMm: 70, heightMm: 70, currentRotationDeg: 0, lockOrientation: false },
    { id: 'n3', widthMm: 70, heightMm: 70, currentRotationDeg: 0, lockOrientation: false },
    { id: 'n4', widthMm: 70, heightMm: 70, currentRotationDeg: 0, lockOrientation: false },
  ];

  const plan = await planSheetWithPriorityStickerAsync(items, 'giant', A4_CONFIG, 'instant');
  assert.equal(plan.fitsOnOnePage, true);
  assert.equal(plan.overflowReport, null);
  assert.equal(plan.result.pageCount, 1);
  assert.equal(plan.result.placements.length, 5);
  // Enlarged sticker keeps exact requested dimensions while neighbors shrink to stay on 1 sheet
  const packedGiant = plan.result.placements.find((p) => p.id === 'giant');
  assert.ok(packedGiant !== undefined);
  assert.equal(packedGiant.widthMm, 185);
  assert.equal(packedGiant.heightMm, 200);
  const packedN1 = plan.result.placements.find((p) => p.id === 'n1');
  assert.ok(packedN1 !== undefined && packedN1.widthMm < 70);
});

test('planSheetWithPriorityStickerAsync still reports overflow diagnostics when target fills entire usable sheet', async () => {
  const items: ContourPackItemInput[] = [
    { id: 'giant', widthMm: 198, heightMm: 282, currentRotationDeg: 0, lockOrientation: false },
    { id: 'n1', widthMm: 70, heightMm: 70, currentRotationDeg: 0, lockOrientation: false },
    { id: 'n2', widthMm: 70, heightMm: 70, currentRotationDeg: 0, lockOrientation: false },
  ];

  const plan = await planSheetWithPriorityStickerAsync(items, 'giant', A4_CONFIG, 'instant');
  assert.equal(plan.fitsOnOnePage, false);
  assert.ok(plan.overflowReport !== null);
  assert.equal(plan.overflowReport.requestedWidthMm, 198);
  assert.equal(plan.overflowReport.requestedHeightMm, 282);
  assert.ok(plan.overflowReport.maxFitWidthMm > 10 && plan.overflowReport.maxFitWidthMm < 198);
  assert.ok(plan.overflowReport.maxFitHeightMm > 10 && plan.overflowReport.maxFitHeightMm < 282);
  assert.equal(plan.overflowReport.fitsSingleSheetWithRemoval, true);
  assert.ok(plan.overflowReport.smallestRemovalIds.length >= 1);
});

test('scaleAllPlacementsToFillSheet shrinks oversized/crowded stickers so all fit cleanly on 1 page and honors maxScale=1', async () => {
  const items: ContourPackItemInput[] = [
    { id: 'big1', widthMm: 160, heightMm: 220, currentRotationDeg: 0, lockOrientation: false },
    { id: 'big2', widthMm: 160, heightMm: 220, currentRotationDeg: 0, lockOrientation: false },
    { id: 'big3', widthMm: 160, heightMm: 220, currentRotationDeg: 0, lockOrientation: false },
  ];

  const { result, scaleFactor } = await scaleAllPlacementsToFillSheet(items, A4_CONFIG, 'balanced');
  assert.equal(result.pageCount, 1);
  assert.equal(result.placements.length, 3);
  assert.ok(scaleFactor < 1, `Expected scaleFactor < 1, got ${scaleFactor}`);
  assert.ok(scaleFactor > 0.4, `Expected scaleFactor > 0.4, got ${scaleFactor}`);

  // When items already fit, maxScale: 1 preserves current sizes without inflating
  const smallItems: ContourPackItemInput[] = [
    { id: 's1', widthMm: 40, heightMm: 30, currentRotationDeg: 0, lockOrientation: false },
    { id: 's2', widthMm: 40, heightMm: 30, currentRotationDeg: 0, lockOrientation: false },
  ];
  const shrinkOnly = await scaleAllPlacementsToFillSheet(smallItems, A4_CONFIG, 'instant', {
    maxScale: 1,
  });
  assert.equal(shrinkOnly.result.pageCount, 1);
  assert.equal(shrinkOnly.scaleFactor, 1);
  assert.equal(shrinkOnly.result.placements.find((p) => p.id === 's1')?.widthMm, 40);

  // Even a dense crowd on a small A5-like page shrinks smoothly below 10mm so everything fits on 1 page
  const crowded: ContourPackItemInput[] = Array.from({ length: 30 }, (_, idx) => ({
    id: `c-${idx}`,
    widthMm: 45,
    heightMm: 25,
    currentRotationDeg: 0,
    lockOrientation: false,
  }));
  const a5Config: PackConfig = {
    pageWidthMm: 148,
    pageHeightMm: 210,
    marginMm: 5,
    gapMm: 2,
  };
  const crowdedRes = await scaleAllPlacementsToFillSheet(crowded, a5Config, 'instant', {
    maxScale: 1,
  });
  assert.equal(crowdedRes.result.pageCount, 1);
  assert.equal(crowdedRes.result.placements.length, 30);
});

test('packStickersContourAsync supports non-90 arbitrary angles when effort is balanced or maximum', async () => {
  // Narrow bar 245mm x 20mm cannot fit orthogonally inside A4 portrait usable 200x287 unless rotated,
  // and wait: rotated 90deg is height 245 which fits vertically, so let's make a diagonal bar of 295mm?
  // Wait: diagonal of 200x287 is 349.8mm. A 305mm x 18mm bar CANNOT fit at 0° (305 > 200)
  // AND CANNOT fit at 90° (305 > 287), ONLY fits at diagonal angles (~30°-60°)!
  const bar: ContourPackItemInput[] = [
    { id: 'diag', widthMm: 305, heightMm: 18, currentRotationDeg: 0, lockOrientation: false },
  ];
  const res = await packStickersContourAsync(bar, A4_CONFIG, { effort: 'maximum' });
  assert.equal(res.pageCount, 1);
  assert.equal(res.placements.length, 1);
  const rot = Math.round(res.placements[0].rotationDeg) % 90;
  assert.notEqual(rot, 0, `Expected non-90 diagonal rotation, got ${res.placements[0].rotationDeg}`);
});

test('computeContourCollisions uses contour pixels so rotating a transparent circle near margins does not trigger false outOfMargin', () => {
  const size = 100;
  const alpha = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x - 49.5;
      const dy = y - 49.5;
      if (dx * dx + dy * dy <= 47 * 47) {
        alpha[y * size + x] = 255;
      }
    }
  }
  const mask: ContourMaskInput = { width: size, height: size, alpha, isTransparent: true };
  const masks = new Map<string, ContourMaskInput>([['c1', mask]]);

  const safeRotated = computeContourCollisions(
    [{ id: 'p1', inboxId: 'c1', xMm: 5, yMm: 5, widthMm: 100, heightMm: 100, rotationDeg: 15, whiteBorderMm: 0 }],
    masks,
    210,
    297,
    5,
  );
  assert.equal(safeRotated.p1.outOfMargin, false);

  const realOutside = computeContourCollisions(
    [{ id: 'p1', inboxId: 'c1', xMm: 0, yMm: 5, widthMm: 100, heightMm: 100, rotationDeg: 15, whiteBorderMm: 0 }],
    masks,
    210,
    297,
    5,
  );
  assert.equal(realOutside.p1.outOfMargin, true);
});

