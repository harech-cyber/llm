import {
  PackCancelledError,
  packStickersContourAsync,
  scaleAllPlacementsToFillSheet,
  type ContourPackItemInput,
  type PackEffortLevel,
} from './contourPacker';
import {
  packStickersMultiStart,
  type PackConfig,
  type PackResult,
} from './packer';
import type { PackerWorkerRequest, PackerWorkerResponse } from '../workers/packer.worker';

let packerWorker: Worker | null = null;
const pending = new Map<
  string,
  {
    resolve: (res: PackResult, scaleFactor?: number) => void;
    reject: (err: Error) => void;
    onProgress?: (pct: number) => void;
  }
>();

function getPackerWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!packerWorker) {
    try {
      packerWorker = new Worker(new URL('../workers/packer.worker.ts', import.meta.url), {
        type: 'module',
      });
      packerWorker.onmessage = (event: MessageEvent<PackerWorkerResponse>) => {
        const data = event.data;
        const job = pending.get(data.requestId);
        if (!job) return;
        if (data.type === 'progress') {
          job.onProgress?.(data.progress);
          return;
        }
        pending.delete(data.requestId);
        if (data.ok && data.result) {
          job.resolve(data.result, data.scaleFactor);
        } else if (data.cancelled) {
          job.reject(new PackCancelledError());
        } else {
          job.reject(new Error(data.error || 'Packing worker failed'));
        }
      };
      packerWorker.onerror = () => {
        for (const [id, job] of pending.entries()) {
          job.reject(new Error('Packing worker error'));
          pending.delete(id);
        }
        packerWorker?.terminate();
        packerWorker = null;
      };
    } catch {
      return null;
    }
  }
  return packerWorker;
}

export interface PackWorkerJobHandle {
  readonly requestId: string;
  readonly promise: Promise<PackResult>;
  readonly cancel: () => void;
}

export function startPackInWorker(
  items: readonly ContourPackItemInput[],
  config: PackConfig,
  options: {
    readonly effort?: PackEffortLevel;
    readonly priorityIds?: readonly string[];
    readonly onProgress?: (pct: number) => void;
  } = {},
): PackWorkerJobHandle {
  const effort = options.effort ?? 'balanced';
  const priorityIds = options.priorityIds;
  const requestId = `pack-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const worker = getPackerWorker();

  if (!worker) {
    let cancelled = false;
    const promise = packStickersContourAsync(items, config, {
      effort,
      priorityIds,
      isCancelled: () => cancelled,
      onProgress: options.onProgress,
    }).catch((err) => {
      if (err instanceof PackCancelledError) throw err;
      return packStickersMultiStart(items, config);
    });
    return {
      requestId,
      promise,
      cancel: () => {
        cancelled = true;
      },
    };
  }

  let settled = false;
  const cancel = () => {
    if (settled) return;
    settled = true;
    const job = pending.get(requestId);
    if (job) {
      pending.delete(requestId);
      job.reject(new PackCancelledError());
    }
    try {
      const cancelMsg: PackerWorkerRequest = { type: 'cancel', requestId };
      packerWorker?.postMessage(cancelMsg);
      // Terminate and reset worker for instant cancellation even inside heavy inner loops
      packerWorker?.terminate();
      packerWorker = null;
    } catch {
      // Ignore cancel cleanup errors
    }
  };

  const promise = new Promise<PackResult>((resolve, reject) => {
    pending.set(requestId, {
      resolve: (res) => {
        settled = true;
        resolve(res);
      },
      reject: (err) => {
        settled = true;
        reject(err);
      },
      onProgress: options.onProgress,
    });
    const req: PackerWorkerRequest = {
      type: 'pack',
      requestId,
      items,
      config,
      effort,
      priorityIds,
    };
    worker.postMessage(req);
  }).catch((err) => {
    if (err instanceof PackCancelledError) throw err;
    return packStickersMultiStart(items, config);
  });

  return { requestId, promise, cancel };
}

export async function runPackInWorker(
  items: readonly ContourPackItemInput[],
  config: PackConfig,
  effort: PackEffortLevel = 'balanced',
): Promise<PackResult> {
  return startPackInWorker(items, config, { effort }).promise;
}

export interface ScaleWorkerJobHandle {
  readonly requestId: string;
  readonly promise: Promise<{ readonly result: PackResult; readonly scaleFactor: number }>;
  readonly cancel: () => void;
}

export function startScaleToFillInWorker(
  items: readonly ContourPackItemInput[],
  config: PackConfig,
  effort: PackEffortLevel = 'balanced',
  options?: { readonly maxScale?: number },
): ScaleWorkerJobHandle {
  const requestId = `scale-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const worker = getPackerWorker();
  if (!worker) {
    let cancelled = false;
    const promise = scaleAllPlacementsToFillSheet(items, config, effort, {
      isCancelled: () => cancelled,
      maxScale: options?.maxScale,
    });
    return {
      requestId,
      promise,
      cancel: () => {
        cancelled = true;
      },
    };
  }

  let settled = false;
  const cancel = () => {
    if (settled) return;
    settled = true;
    const job = pending.get(requestId);
    if (job) {
      pending.delete(requestId);
      job.reject(new PackCancelledError());
    }
    try {
      const cancelMsg: PackerWorkerRequest = { type: 'cancel', requestId };
      packerWorker?.postMessage(cancelMsg);
      packerWorker?.terminate();
      packerWorker = null;
    } catch {
      // Ignore cancel cleanup errors
    }
  };

  const promise = new Promise<{ readonly result: PackResult; readonly scaleFactor: number }>(
    (resolve, reject) => {
      pending.set(requestId, {
        resolve: (result, scaleFactor = 1) => {
          settled = true;
          resolve({ result, scaleFactor });
        },
        reject: (err) => {
          settled = true;
          reject(err);
        },
      });
      const req: PackerWorkerRequest = {
        type: 'scale',
        requestId,
        items,
        config,
        effort,
        maxScale: options?.maxScale,
      };
      worker.postMessage(req);
    },
  ).catch((err) => {
    if (err instanceof PackCancelledError) throw err;
    return scaleAllPlacementsToFillSheet(items, config, effort, {
      maxScale: options?.maxScale,
    });
  });

  return { requestId, promise, cancel };
}

export async function runScaleToFillInWorker(
  items: readonly ContourPackItemInput[],
  config: PackConfig,
  effort: PackEffortLevel = 'balanced',
  options?: { readonly maxScale?: number },
): Promise<{ readonly result: PackResult; readonly scaleFactor: number }> {
  return startScaleToFillInWorker(items, config, effort, options).promise;
}
