import { detectIsPhoneClient } from './cutoutMask';
import type {
  BgRemoveWorkerRequest,
  BgRemoveWorkerResponse,
  CutoutEngineId,
  CutoutRemovalMode,
} from '../workers/bgRemove.worker';

export type { CutoutRemovalMode };

export interface BgRemoveProgressEvent {
  readonly stage: 'downloading' | 'processing';
  readonly engine: CutoutEngineId;
  readonly progress: number | null;
  readonly file?: string;
}

import type { CutoutCropRect } from '../db/models';

export interface BgRemoveSuccessResult {
  readonly engine: CutoutEngineId;
  readonly cutoutBlob: Blob;
  readonly thumbnailBlob: Blob;
  readonly width: number;
  readonly height: number;
  readonly cropRect?: CutoutCropRect;
}

let bgWorker: Worker | null = null;
let fastBgWorker: Worker | null = null;
let requestCounter = 0;
let warmTriggered = false;

interface PendingJob {
  readonly onProgress?: (event: BgRemoveProgressEvent) => void;
  readonly resolve: (result: BgRemoveSuccessResult) => void;
  readonly reject: (err: Error) => void;
}

const pendingJobs = new Map<string, PendingJob>();

function attachWorkerHandlers(worker: Worker, onReset: () => void): void {
  worker.addEventListener('message', (event: MessageEvent<BgRemoveWorkerResponse>) => {
    const data = event.data;
    if (data.type === 'warmed') {
      return;
    }

    const pending = pendingJobs.get(data.requestId);
    if (!pending) return;

    if (data.type === 'progress') {
      pending.onProgress?.({
        stage: data.stage,
        engine: data.engine,
        progress: data.progress,
        file: data.file,
      });
      return;
    }

    pendingJobs.delete(data.requestId);

    if (data.type === 'success') {
      pending.resolve({
        engine: data.engine,
        cutoutBlob: data.cutoutBlob,
        thumbnailBlob: data.thumbnailBlob,
        width: data.width,
        height: data.height,
        cropRect: data.cropRect,
      });
    } else {
      pending.reject(new Error(data.message));
    }
  });

  worker.addEventListener('error', (err) => {
    const message = err.message || 'Background removal worker error';
    for (const [id, job] of pendingJobs.entries()) {
      pendingJobs.delete(id);
      job.reject(new Error(message));
    }
    worker.terminate();
    onReset();
  });
}

function getBgRemoveWorker(): Worker {
  if (!bgWorker) {
    bgWorker = new Worker(new URL('../workers/bgRemove.worker.ts', import.meta.url), {
      type: 'module',
    });
    attachWorkerHandlers(bgWorker, () => {
      bgWorker = null;
    });
  }
  return bgWorker;
}

function getFastBgRemoveWorker(): Worker {
  if (!fastBgWorker) {
    fastBgWorker = new Worker(new URL('../workers/bgRemove.worker.ts', import.meta.url), {
      type: 'module',
    });
    attachWorkerHandlers(fastBgWorker, () => {
      fastBgWorker = null;
    });
  }
  return fastBgWorker;
}

export function warmBgRemovalInWorker(): void {
  if (warmTriggered || typeof Worker === 'undefined') return;
  warmTriggered = true;
  try {
    const worker = getBgRemoveWorker();
    const payload: BgRemoveWorkerRequest = {
      kind: 'warm',
      requestId: `warm-${Date.now()}`,
      isPhone: detectIsPhoneClient(),
    };
    worker.postMessage(payload);
  } catch {
    // Silent warm failure is fine; active removal will surface errors if needed
  }
}

export function runBgRemovalInWorker(
  blob: Blob,
  options?: {
    readonly isPhone?: boolean;
    readonly mode?: CutoutRemovalMode;
    readonly onProgress?: (event: BgRemoveProgressEvent) => void;
  },
): Promise<BgRemoveSuccessResult> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new Error('Web Workers are unavailable in this browser'));
  }

  requestCounter += 1;
  const requestId = `bg-${Date.now()}-${requestCounter}`;
  const mode: CutoutRemovalMode = options?.mode ?? 'auto';
  const worker = mode === 'solid' ? getFastBgRemoveWorker() : getBgRemoveWorker();

  return new Promise<BgRemoveSuccessResult>((resolve, reject) => {
    pendingJobs.set(requestId, {
      onProgress: options?.onProgress,
      resolve,
      reject,
    });

    const payload: BgRemoveWorkerRequest = {
      kind: 'remove',
      requestId,
      blob,
      isPhone: options?.isPhone ?? detectIsPhoneClient(),
      mode,
    };

    try {
      worker.postMessage(payload);
    } catch (err) {
      pendingJobs.delete(requestId);
      reject(err instanceof Error ? err : new Error('Failed to post job to worker'));
    }
  });
}
