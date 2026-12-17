import {
  applyExifCanvasTransform,
  computeThumbnailSize,
  getOrientedDimensions,
  parseJpegExifOrientation,
  type ExifOrientation,
} from './exif';
import type { IngestWorkerRequest, IngestWorkerResponse } from '../workers/imageIngest.worker';

export interface ProcessedImageResult {
  readonly width: number;
  readonly height: number;
  readonly exifOrientation: ExifOrientation;
  readonly orientedBlob: Blob;
  readonly thumbnailBlob: Blob;
}

const MAX_ORIENTED_EDGE = 3072;
const MAX_THUMB_EDGE = 192;

let sharedWorker: Worker | null = null;
const pendingJobs = new Map<
  string,
  {
    resolve: (res: ProcessedImageResult) => void;
    reject: (err: Error) => void;
  }
>();

function getOrCreateWorker(): Worker | null {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL('../workers/imageIngest.worker.ts', import.meta.url), {
        type: 'module',
      });
      sharedWorker.onmessage = (event: MessageEvent<IngestWorkerResponse>) => {
        const data = event.data;
        const job = pendingJobs.get(data.id);
        if (!job) return;
        pendingJobs.delete(data.id);
        if (
          data.ok &&
          data.orientedBlob &&
          data.thumbnailBlob &&
          data.width &&
          data.height &&
          data.exifOrientation
        ) {
          job.resolve({
            width: data.width,
            height: data.height,
            exifOrientation: data.exifOrientation,
            orientedBlob: data.orientedBlob,
            thumbnailBlob: data.thumbnailBlob,
          });
        } else {
          job.reject(new Error(data.error || 'Image processing failed'));
        }
      };
      sharedWorker.onerror = () => {
        for (const [jobId, job] of pendingJobs.entries()) {
          job.reject(new Error('Worker execution failed'));
          pendingJobs.delete(jobId);
        }
        sharedWorker?.terminate();
        sharedWorker = null;
      };
    } catch {
      return null;
    }
  }
  return sharedWorker;
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        canvas.toBlob(
          (fallback) => {
            if (fallback) resolve(fallback);
            else reject(new Error('Canvas encoding returned empty blob'));
          },
          'image/png',
        );
      },
      mimeType,
      quality,
    );
  });
}

async function processImageOnMainThread(file: Blob): Promise<ProcessedImageResult> {
  const headerSlice = await file.slice(0, 131072).arrayBuffer();
  const exifOrientation = parseJpegExifOrientation(headerSlice);

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        bitmap = await createImageBitmap(file);
      }
      const target = computeThumbnailSize(bitmap.width, bitmap.height, MAX_ORIENTED_EDGE);
      const canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not initialize 2D canvas context');
      ctx.drawImage(bitmap, 0, 0, target.width, target.height);

      const thumbSize = computeThumbnailSize(target.width, target.height, MAX_THUMB_EDGE);
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = thumbSize.width;
      thumbCanvas.height = thumbSize.height;
      const thumbCtx = thumbCanvas.getContext('2d');
      if (!thumbCtx) throw new Error('Could not initialize thumbnail 2D canvas context');
      thumbCtx.drawImage(canvas, 0, 0, thumbSize.width, thumbSize.height);

      const preferredType =
        file.type === 'image/png'
          ? 'image/png'
          : file.type === 'image/webp'
            ? 'image/webp'
            : 'image/jpeg';
      const [orientedBlob, thumbnailBlob] = await Promise.all([
        canvasToBlob(canvas, preferredType, 0.96),
        canvasToBlob(thumbCanvas, 'image/webp', 0.85),
      ]);

      return {
        width: target.width,
        height: target.height,
        exifOrientation,
        orientedBlob,
        thumbnailBlob,
      };
    } finally {
      bitmap?.close();
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file'));
      el.src = objectUrl;
    });

    const rawWidth = img.naturalWidth || img.width;
    const rawHeight = img.naturalHeight || img.height;
    const upright = getOrientedDimensions(rawWidth, rawHeight, exifOrientation);
    const target = computeThumbnailSize(upright.width, upright.height, MAX_ORIENTED_EDGE);
    const scale = target.width / Math.max(1, upright.width);

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }

    ctx.save();
    ctx.scale(scale, scale);
    applyExifCanvasTransform(ctx, rawWidth, rawHeight, exifOrientation);
    ctx.drawImage(img, 0, 0);
    ctx.restore();

    const thumbSize = computeThumbnailSize(target.width, target.height, MAX_THUMB_EDGE);
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = thumbSize.width;
    thumbCanvas.height = thumbSize.height;
    const thumbCtx = thumbCanvas.getContext('2d');
    if (!thumbCtx) {
      throw new Error('Could not initialize thumbnail 2D canvas context');
    }
    thumbCtx.drawImage(canvas, 0, 0, thumbSize.width, thumbSize.height);

    const preferredType =
      file.type === 'image/png'
        ? 'image/png'
        : file.type === 'image/webp'
          ? 'image/webp'
          : 'image/jpeg';
    const [orientedBlob, thumbnailBlob] = await Promise.all([
      canvasToBlob(canvas, preferredType, 0.96),
      canvasToBlob(thumbCanvas, 'image/webp', 0.85),
    ]);

    return {
      width: target.width,
      height: target.height,
      exifOrientation,
      orientedBlob,
      thumbnailBlob,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function processImageFile(id: string, file: Blob): Promise<ProcessedImageResult> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return processImageOnMainThread(file);
  }

  try {
    return await new Promise<ProcessedImageResult>((resolve, reject) => {
      pendingJobs.set(id, { resolve, reject });
      const request: IngestWorkerRequest = {
        id,
        file,
        maxOrientedEdge: MAX_ORIENTED_EDGE,
        maxThumbEdge: MAX_THUMB_EDGE,
      };
      worker.postMessage(request);
    });
  } catch {
    return processImageOnMainThread(file);
  }
}

export function extractImageFilesFromClipboard(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) return [];
  const files: File[] = [];

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }

  if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (file.type.startsWith('image/')) {
        files.push(file);
      }
    }
  }

  return files;
}

export function filterValidImageFiles(input: FileList | readonly File[] | null | undefined): File[] {
  if (!input) return [];
  const result: File[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const file = input[i];
    if (!file) continue;
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(file.name)) {
      result.push(file);
    }
  }
  return result;
}
