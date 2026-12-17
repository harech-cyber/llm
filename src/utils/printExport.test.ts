import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultSheet, type InboxRecord, type StickerRecord } from '../db/models';
import {
  CALIBRATION_RULER_MM,
  CALIBRATION_TEST_SQUARES,
  collectDistinctStickerSpecs,
  computeJsPdfPlacementArgs,
  computeSafePageCanvasSize,
  estimateExportSize,
  resolveFullResPrintBlob,
} from './printExport';

test('computeJsPdfPlacementArgs aligns 0, 90, 180, and 270 degree rotated corners identically', () => {
  const base = { xMm: 20, yMm: 30, widthMm: 40, heightMm: 20, rotationDeg: 0 };

  const r0 = computeJsPdfPlacementArgs(base);
  assert.equal(r0.xArgMm, 20);
  assert.equal(r0.yArgMm, 30);
  assert.equal(r0.pdfRotationDeg, 0);

  // At 90 deg CW around center (40, 40):
  // Sticker spans X: [30, 50], Y: [20, 60].
  // Local bottom-left (-20, +10) maps to screen (30, 20) -> pivot (xArg, yArg + h) = (30, 20)
  const r90 = computeJsPdfPlacementArgs({ ...base, rotationDeg: 90 });
  assert.ok(Math.abs(r90.xArgMm - 30) < 1e-6);
  assert.ok(Math.abs(r90.yArgMm + r90.heightMm - 20) < 1e-6);
  assert.equal(r90.pdfRotationDeg, -90);

  // At 180 deg around center (40, 40):
  // Local bottom-left (-20, +10) maps to screen (60, 30) -> pivot (60, 30)
  const r180 = computeJsPdfPlacementArgs({ ...base, rotationDeg: 180 });
  assert.ok(Math.abs(r180.xArgMm - 60) < 1e-6);
  assert.ok(Math.abs(r180.yArgMm + r180.heightMm - 30) < 1e-6);
  assert.equal(r180.pdfRotationDeg, -180);

  // At 270 deg CW around center (40, 40):
  // Local bottom-left (-20, +10) maps to screen (50, 60) -> pivot (50, 60)
  const r270 = computeJsPdfPlacementArgs({ ...base, rotationDeg: 270 });
  assert.ok(Math.abs(r270.xArgMm - 50) < 1e-6);
  assert.ok(Math.abs(r270.yArgMm + r270.heightMm - 60) < 1e-6);
  assert.equal(r270.pdfRotationDeg, -270);
});

test('collectDistinctStickerSpecs deduplicates multiple rotated copies to one asset at chosen DPI', () => {
  const sheet = {
    ...createDefaultSheet(),
    placements: [
      { id: 'p1', inboxId: 'img-a', xMm: 5, yMm: 5, widthMm: 50.8, heightMm: 25.4, rotationDeg: 0, locked: false, aspectLocked: true, lockOrientation: false },
      { id: 'p2', inboxId: 'img-a', xMm: 60, yMm: 5, widthMm: 50.8, heightMm: 25.4, rotationDeg: 90, locked: false, aspectLocked: true, lockOrientation: false },
      { id: 'p3', inboxId: 'img-a', xMm: 5, yMm: 60, widthMm: 50.8, heightMm: 25.4, rotationDeg: 180, locked: false, aspectLocked: true, lockOrientation: false },
      { id: 'p4', inboxId: 'img-b', xMm: 80, yMm: 60, widthMm: 25.4, heightMm: 25.4, rotationDeg: 0, locked: false, aspectLocked: true, lockOrientation: false },
    ],
  };

  const specs300 = collectDistinctStickerSpecs([sheet], 300);
  assert.equal(specs300.length, 2);
  assert.equal(specs300[0].targetWidthPx, 600);
  assert.equal(specs300[0].targetHeightPx, 300);
  assert.equal(specs300[1].targetWidthPx, 300);

  const specs600 = collectDistinctStickerSpecs([sheet], 600);
  assert.equal(specs600[0].targetWidthPx, 1200);

  const borderedSheet = {
    ...createDefaultSheet(),
    placements: [
      { id: 'b1', inboxId: 'img-a', xMm: 5, yMm: 5, widthMm: 50, heightMm: 50, rotationDeg: 0, locked: false, aspectLocked: true, lockOrientation: false, whiteBorderMm: 0 },
      { id: 'b2', inboxId: 'img-a', xMm: 60, yMm: 5, widthMm: 50, heightMm: 50, rotationDeg: 90, locked: false, aspectLocked: true, lockOrientation: false, whiteBorderMm: 3 },
      { id: 'b3', inboxId: 'img-a', xMm: 120, yMm: 5, widthMm: 50, heightMm: 50, rotationDeg: 180, locked: false, aspectLocked: true, lockOrientation: false, whiteBorderMm: 3 },
    ],
  };
  const borderedSpecs = collectDistinctStickerSpecs([borderedSheet], 300);
  assert.equal(borderedSpecs.length, 2);
});

test('resolveFullResPrintBlob never selects thumbnailBlob over cutoutBlob or orientedBlob', () => {
  const thumb = new Blob(['thumb'], { type: 'image/jpeg' });
  const oriented = new Blob(['oriented'], { type: 'image/png' });
  const original = new Blob(['orig'], { type: 'image/jpeg' });
  const cutout = new Blob(['cutout'], { type: 'image/png' });

  const inbox: InboxRecord = {
    id: 'i1',
    projectId: 'p1',
    name: 'test.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 100,
    originalBlob: original,
    orientedBlob: oriented,
    thumbnailBlob: thumb,
    width: 1000,
    height: 1000,
    exifOrientation: 1,
    state: 'ready',
    createdAt: 1,
    updatedAt: 1,
  };

  assert.equal(resolveFullResPrintBlob(inbox, undefined), oriented);

  const sticker: StickerRecord = {
    id: 's1',
    projectId: 'p1',
    inboxId: 'i1',
    name: 'test.jpg',
    cutoutBlob: cutout,
    thumbnailBlob: thumb,
    widthMm: 40,
    heightMm: 40,
    updatedAt: 2,
  };

  assert.equal(resolveFullResPrintBlob(inbox, sticker), cutout);
});

test('estimateExportSize reflects PDF deduplication across copies and DPI scaling', () => {
  const oneCopySheet = {
    ...createDefaultSheet(),
    placements: [
      { id: 'p1', inboxId: 'img-a', xMm: 5, yMm: 5, widthMm: 50, heightMm: 50, rotationDeg: 0, locked: false, aspectLocked: true, lockOrientation: false },
    ],
  };
  const twentyCopiesSheet = {
    ...createDefaultSheet(),
    placements: Array.from({ length: 20 }, (_, i) => ({
      id: `p-${i}`,
      inboxId: 'img-a',
      xMm: 5,
      yMm: 5,
      widthMm: 50,
      heightMm: 50,
      rotationDeg: (i % 4) * 90,
      locked: false,
      aspectLocked: true,
      lockOrientation: false,
    })),
  };

  const est1 = estimateExportSize({
    format: 'pdf',
    sheets: [oneCopySheet],
    activeSheet: oneCopySheet,
    dpi: 300,
  });
  const est20 = estimateExportSize({
    format: 'pdf',
    sheets: [twentyCopiesSheet],
    activeSheet: twentyCopiesSheet,
    dpi: 300,
  });

  // 20 copies of the same sticker should stay almost the same PDF size (only tiny placement overhead)
  assert.equal(est1.distinctStickerCount, 1);
  assert.equal(est20.distinctStickerCount, 1);
  assert.equal(est20.totalPlacementCount, 20);
  assert.ok(est20.bytes - est1.bytes < 5000);

  const est600 = estimateExportSize({
    format: 'pdf',
    sheets: [oneCopySheet],
    activeSheet: oneCopySheet,
    dpi: 600,
  });
  assert.ok(est600.bytes > est1.bytes * 2);

  assert.equal(CALIBRATION_RULER_MM, 100);
  assert.equal(CALIBRATION_TEST_SQUARES.length, 3);
  const safe1200Mobile = computeSafePageCanvasSize(210, 297, 1200, true);
  assert.ok(safe1200Mobile.widthPx * safe1200Mobile.heightPx <= 16_000_000);
});
