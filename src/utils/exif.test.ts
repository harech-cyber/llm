import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeThumbnailSize,
  getOrientedDimensions,
  parseJpegExifOrientation,
  type ExifOrientation,
} from './exif';

function buildMinimalExifJpeg(orientation: ExifOrientation, littleEndian: boolean): ArrayBuffer {
  const buf = new ArrayBuffer(64);
  const view = new DataView(buf);
  // SOI
  view.setUint16(0, 0xffd8, false);
  // APP1 marker + length
  view.setUint16(2, 0xffe1, false);
  view.setUint16(4, 34, false);
  // "Exif\0\0"
  view.setUint32(6, 0x45786966, false);
  view.setUint16(10, 0x0000, false);
  // TIFF header at byte 12
  view.setUint16(12, littleEndian ? 0x4949 : 0x4d4d, false);
  view.setUint16(14, 0x002a, littleEndian);
  view.setUint32(16, 8, littleEndian);
  // IFD0 at byte 20
  view.setUint16(20, 1, littleEndian);
  // Entry: Tag 0x0112 (Orientation), Type SHORT (3), Count 1, Value orientation
  view.setUint16(22, 0x0112, littleEndian);
  view.setUint16(24, 3, littleEndian);
  view.setUint32(26, 1, littleEndian);
  view.setUint16(30, orientation, littleEndian);
  // End of IFD0
  view.setUint32(34, 0, littleEndian);
  // EOI
  view.setUint16(38, 0xffd9, false);
  return buf;
}

test('parseJpegExifOrientation reads little-endian and big-endian EXIF orientations', () => {
  assert.equal(parseJpegExifOrientation(buildMinimalExifJpeg(6, true)), 6);
  assert.equal(parseJpegExifOrientation(buildMinimalExifJpeg(8, false)), 8);
  assert.equal(parseJpegExifOrientation(buildMinimalExifJpeg(3, true)), 3);
});

test('parseJpegExifOrientation returns 1 for non-JPEG or empty buffers', () => {
  assert.equal(parseJpegExifOrientation(new ArrayBuffer(0)), 1);
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
  assert.equal(parseJpegExifOrientation(pngHeader), 1);
});

test('getOrientedDimensions swaps width and height for orientations 5-8', () => {
  assert.deepEqual(getOrientedDimensions(800, 600, 1), { width: 800, height: 600 });
  assert.deepEqual(getOrientedDimensions(800, 600, 3), { width: 800, height: 600 });
  assert.deepEqual(getOrientedDimensions(800, 600, 6), { width: 600, height: 800 });
  assert.deepEqual(getOrientedDimensions(800, 600, 8), { width: 600, height: 800 });
});

test('computeThumbnailSize preserves aspect ratio within maxEdge', () => {
  assert.deepEqual(computeThumbnailSize(1600, 800, 192), { width: 192, height: 96 });
  assert.deepEqual(computeThumbnailSize(120, 90, 192), { width: 120, height: 90 });
});
