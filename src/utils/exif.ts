export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface OrientedSize {
  readonly width: number;
  readonly height: number;
}

export function isExifRotated90Or270(orientation: ExifOrientation): boolean {
  return orientation >= 5 && orientation <= 8;
}

export function getOrientedDimensions(
  rawWidth: number,
  rawHeight: number,
  orientation: ExifOrientation,
): OrientedSize {
  if (isExifRotated90Or270(orientation)) {
    return { width: rawHeight, height: rawWidth };
  }
  return { width: rawWidth, height: rawHeight };
}

export function computeThumbnailSize(
  width: number,
  height: number,
  maxEdge: number,
): OrientedSize {
  if (width <= 0 || height <= 0 || maxEdge <= 0) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Parses JPEG APP1 EXIF Orientation tag (0x0112).
 * Returns 1 when not a JPEG or when no orientation tag is present.
 */
export function parseJpegExifOrientation(buffer: ArrayBuffer): ExifOrientation {
  try {
    const view = new DataView(buffer);
    if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) {
      return 1;
    }

    let offset = 2;
    const length = view.byteLength;

    while (offset + 4 <= length) {
      const marker = view.getUint16(offset, false);
      offset += 2;

      if (marker === 0xffd9 || marker === 0xffda) {
        break;
      }

      if ((marker & 0xff00) !== 0xff00) {
        break;
      }

      // Standalone markers without length
      if (marker === 0xff01 || (marker >= 0xffd0 && marker <= 0xffd7)) {
        continue;
      }

      if (offset + 2 > length) break;
      const segmentSize = view.getUint16(offset, false);
      if (segmentSize < 2 || offset + segmentSize > length) break;

      if (marker === 0xffe1 && segmentSize >= 14) {
        // Check "Exif\0\0"
        if (view.getUint32(offset + 2, false) === 0x45786966 && view.getUint16(offset + 6, false) === 0x0000) {
          const tiffStart = offset + 8;
          if (tiffStart + 8 > length) break;

          const endianMarker = view.getUint16(tiffStart, false);
          const littleEndian = endianMarker === 0x4949;
          if (!littleEndian && endianMarker !== 0x4d4d) {
            return 1;
          }

          const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
          const ifdStart = tiffStart + firstIfdOffset;
          if (ifdStart + 2 > length) return 1;

          const entryCount = view.getUint16(ifdStart, littleEndian);
          for (let i = 0; i < entryCount; i += 1) {
            const entryOffset = ifdStart + 2 + i * 12;
            if (entryOffset + 12 > length) break;
            const tag = view.getUint16(entryOffset, littleEndian);
            if (tag === 0x0112) {
              const value = view.getUint16(entryOffset + 8, littleEndian);
              if (value >= 1 && value <= 8) {
                return value as ExifOrientation;
              }
              return 1;
            }
          }
          return 1;
        }
      }

      offset += segmentSize;
    }
  } catch {
    return 1;
  }

  return 1;
}

export function applyExifCanvasTransform(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  rawWidth: number,
  rawHeight: number,
  orientation: ExifOrientation,
): void {
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, rawWidth, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, rawWidth, rawHeight);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, rawHeight);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, rawHeight, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, rawHeight, rawWidth);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, rawWidth);
      break;
    case 1:
    default:
      break;
  }
}
