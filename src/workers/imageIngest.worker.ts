import {
  computeThumbnailSize,
  parseJpegExifOrientation,
  type ExifOrientation,
} from '../utils/exif';

export interface IngestWorkerRequest {
  readonly id: string;
  readonly file: Blob;
  readonly maxOrientedEdge: number;
  readonly maxThumbEdge: number;
}

export interface IngestWorkerResponse {
  readonly id: string;
  readonly ok: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly exifOrientation?: ExifOrientation;
  readonly orientedBlob?: Blob;
  readonly thumbnailBlob?: Blob;
  readonly error?: string;
}

async function encodeCanvas(canvas: OffscreenCanvas, mimeType: string, quality: number): Promise<Blob> {
  try {
    return await canvas.convertToBlob({ type: mimeType, quality });
  } catch {
    return canvas.convertToBlob({ type: 'image/png' });
  }
}

async function decodeUprightBitmap(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return createImageBitmap(file);
  }
}

self.onmessage = async (event: MessageEvent<IngestWorkerRequest>) => {
  const { id, file, maxOrientedEdge, maxThumbEdge } = event.data;

  try {
    const headerSlice = await file.slice(0, 131072).arrayBuffer();
    const exifOrientation = parseJpegExifOrientation(headerSlice);
    const bitmap = await decodeUprightBitmap(file);

    try {
      const uprightWidth = bitmap.width;
      const uprightHeight = bitmap.height;
      const target = computeThumbnailSize(uprightWidth, uprightHeight, maxOrientedEdge);

      const orientedCanvas = new OffscreenCanvas(target.width, target.height);
      const orientedCtx = orientedCanvas.getContext('2d');
      if (!orientedCtx) {
        throw new Error('Could not initialize OffscreenCanvas 2D context');
      }
      orientedCtx.drawImage(bitmap, 0, 0, target.width, target.height);

      const thumbSize = computeThumbnailSize(target.width, target.height, maxThumbEdge);
      const thumbCanvas = new OffscreenCanvas(thumbSize.width, thumbSize.height);
      const thumbCtx = thumbCanvas.getContext('2d');
      if (!thumbCtx) {
        throw new Error('Could not initialize thumbnail OffscreenCanvas 2D context');
      }
      thumbCtx.drawImage(orientedCanvas, 0, 0, thumbSize.width, thumbSize.height);

      const preferredType =
        file.type === 'image/png'
          ? 'image/png'
          : file.type === 'image/webp'
            ? 'image/webp'
            : 'image/jpeg';
      const [orientedBlob, thumbnailBlob] = await Promise.all([
        encodeCanvas(orientedCanvas, preferredType, 0.96),
        encodeCanvas(thumbCanvas, 'image/webp', 0.85),
      ]);

      const response: IngestWorkerResponse = {
        id,
        ok: true,
        width: target.width,
        height: target.height,
        exifOrientation,
        orientedBlob,
        thumbnailBlob,
      };
      self.postMessage(response);
    } finally {
      bitmap.close();
    }
  } catch (err) {
    const response: IngestWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to process image',
    };
    self.postMessage(response);
  }
};
