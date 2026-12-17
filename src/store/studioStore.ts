import { create } from 'zustand';
import {
  deleteInboxItem,
  getOrCreateProject,
  listInboxByProject,
  listStickersByProject,
  putInboxItem,
  putSticker,
  replaceProjectSnapshot,
  saveProject,
} from '../db/database';
import {
  DEFAULT_PROJECT_ID,
  createDebouncedTask,
  createDefaultProject,
  createDefaultSheet,
  resolveNextSelectionAfterRemoval,
  type CutoutCropRect,
  type CutoutShapeMaskId,
  type InboxRecord,
  type ProjectRecord,
  type SheetPageRecord,
  type SheetStickerPlacement,
  type StickerRecord,
  type UsedSheetAreaRect,
} from '../db/models';
import type { SupportedLocale } from '../config';
import type { StudioIntent, StudioTab } from '../i18n/types';
import { createWorkspaceBackupZipBlob, restoreWorkspaceFromBackupZip } from '../utils/backupZip';
import { runBgRemovalInWorker, type CutoutRemovalMode } from '../utils/bgRemoveClient';
import { filterValidImageFiles, processImageFile } from '../utils/imageIngest';
import {
  PackCancelledError,
  computeContourCollisions,
  growPlacementToFill,
  planSheetWithPriorityStickerAsync,
  type ContourMaskInput,
  type ContourPackItemInput,
  type PackEffortLevel,
} from '../utils/contourPacker';
import { triggerBlobDownload } from '../utils/exportPipeline';
import type { FreeSpaceChipSuggestion } from '../utils/freeSpaceAnalyzer';
import { buildLeftoverPresetFromSheet } from '../utils/leftoverPaper';
import type { PackResult, SheetObstacleMm } from '../utils/packer';
import {
  startPackInWorker,
  startScaleToFillInWorker,
  type PackWorkerJobHandle,
  type ScaleWorkerJobHandle,
} from '../utils/packerClient';
import { applyShapeMaskAndTrimBlob } from '../utils/shapeMasks';
import {
  buildStarterTemplateWorkspace,
  type StarterTemplateId,
} from '../utils/starterTemplates';
import {
  DEFAULT_CUTOUT_WHITE_BORDER_MM,
  extractContourMaskFromBlob,
  invalidateStickerRenderCaches,
  resolveDefaultWhiteBorderMm,
  resolveStickerPixelDims,
  resolveStickerSourceBlob,
} from '../utils/stickerRenderCache';
import type { RenderedLabelAsset } from '../utils/textLabelGenerator';
import type { CutoutEngineId } from '../workers/bgRemove.worker';
import {
  MIN_STICKER_MM,
  computeBestFitSingleStickerMm,
  computeDefaultStickerSizeMm,
  doesPlacementFitCleanly,
  findNextFreePlacementMm,
  getPageDimensionsMm,
  getRotatedBoundsMm,
  normalizeAngleDeg,
  tryFindFreePlacementMm,
  type PageOrientation,
  type PaperSizeId,
  type RectMm,
} from '../utils/sheetGeometry';

interface SheetSetupPatch {
  readonly paperSize?: PaperSizeId;
  readonly orientation?: PageOrientation;
  readonly marginMm?: number;
  readonly gapMm?: number;
  readonly cutGuides?: boolean;
}

interface PackActionOptions {
  readonly sheetPrefix?: string;
  readonly onRepacked?: () => void;
}

export interface CutoutJobState {
  readonly status: 'running' | 'error';
  readonly stage: 'downloading' | 'processing';
  readonly progress: number | null;
  readonly engine?: CutoutEngineId;
  readonly errorMessage?: string;
}

export interface SheetOverflowReport {
  readonly sheetId: string;
  readonly placementId: string;
  readonly stickerName: string;
  readonly requestedWidthMm: number;
  readonly requestedHeightMm: number;
  readonly maxFitWidthMm: number;
  readonly maxFitHeightMm: number;
  readonly maxPageWidthMm: number;
  readonly maxPageHeightMm: number;
  readonly fitsSingleSheetWithRemoval: boolean;
  readonly smallestRemovalIds: readonly string[];
  readonly overflowCount: number;
  readonly multiPagePreview: PackResult;
}

interface StudioStoreState {
  readonly project: ProjectRecord;
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers: readonly StickerRecord[];
  readonly cutoutJobs: Readonly<Record<string, CutoutJobState>>;
  readonly batchCutoutProgress: { readonly completed: number; readonly total: number } | null;
  readonly selectedInboxId: string | null;
  readonly selectedPlacementId: string | null;
  readonly selectedPlacementIds: readonly string[];
  readonly activeTab: StudioTab;
  readonly activeIntent: StudioIntent;
  readonly isHydrating: boolean;
  readonly isHydrated: boolean;
  readonly isPacking: boolean;
  readonly packProgress: number | null;
  readonly storageError: string | null;
  readonly userEnlargedIds: readonly string[];
  readonly sheetOverflowReport: SheetOverflowReport | null;

  readonly hydrate: () => Promise<void>;
  readonly setActiveTab: (tab: StudioTab) => void;
  readonly setActiveIntent: (intent: StudioIntent, tabOverride?: StudioTab) => void;
  readonly selectInboxItem: (id: string, switchToCutout?: boolean) => void;
  readonly ingestFiles: (
    files: FileList | readonly File[],
    options?: { readonly onError?: (message: string) => void },
  ) => Promise<number>;
  readonly removeInboxItem: (id: string) => Promise<void>;
  readonly flushAutosave: () => Promise<void>;

  // Background removal actions (Phase 5)
  readonly runBackgroundRemoval: (
    inboxId: string,
    options?: {
      readonly mode?: CutoutRemovalMode;
      readonly onSuccess?: (engine: CutoutEngineId) => void;
      readonly onError?: (message: string) => void;
    },
  ) => Promise<boolean>;
  readonly runAllBackgroundRemoval: (options?: {
    readonly mode?: CutoutRemovalMode;
    readonly onComplete?: (stats: {
      readonly succeeded: number;
      readonly failed: number;
      readonly total: number;
    }) => void;
  }) => Promise<{
    readonly succeeded: number;
    readonly failed: number;
    readonly total: number;
  }>;
  readonly sendCutoutAndNext: (
    inboxId: string,
    options?: PackActionOptions,
  ) => { readonly added: boolean; readonly nextInboxId: string | null };

  // Multi-sheet & page setup actions
  readonly setActiveSheet: (sheetId: string) => void;
  readonly createSheet: (namePrefix?: string) => void;
  readonly deleteSheet: (sheetId: string) => void;
  readonly updateActiveSheetSetup: (patch: SheetSetupPatch) => void;

  // Sheet sticker placement actions
  readonly addInboxItemToSheet: (
    inboxId: string,
    options?: { readonly switchToSheet?: boolean } & PackActionOptions,
  ) => void;
  readonly addAllReadyToSheet: (options?: PackActionOptions) => void;
  readonly selectPlacement: (
    placementId: string | null,
    options?: { readonly additive?: boolean },
  ) => void;
  readonly selectPlacementsGroup: (placementIds: readonly string[]) => void;
  readonly updatePlacement: (
    placementId: string,
    patch: Partial<Omit<SheetStickerPlacement, 'id' | 'inboxId'>>,
  ) => void;
  readonly updatePlacementsBatch: (
    patches: ReadonlyArray<
      { readonly id: string } & Partial<Omit<SheetStickerPlacement, 'id' | 'inboxId'>>
    >,
  ) => void;
  readonly rotatePlacement: (placementId: string, deltaDeg: number) => void;
  readonly rotatePlacements: (placementIds: readonly string[], deltaDeg: number) => void;
  readonly duplicatePlacement: (placementId: string, options?: PackActionOptions) => void;
  readonly duplicatePlacements: (
    placementIds: readonly string[],
    options?: PackActionOptions,
  ) => void;
  readonly deletePlacement: (placementId: string) => void;
  readonly deletePlacements: (placementIds: readonly string[]) => void;
  readonly toggleLockPlacement: (placementId: string) => void;
  readonly toggleLockPlacements: (placementIds: readonly string[]) => void;
  readonly toggleLockOrientation: (placementId: string) => void;
  readonly setPlacementsWhiteBorder: (
    placementIds: readonly string[],
    borderMm: number,
  ) => void;
  readonly setStickerCopies: (
    inboxId: string,
    targetCount: number,
    options?: PackActionOptions,
  ) => void;

  // Packing & Stable mode actions (Phase 4 & Phase 7)
  readonly toggleStableMode: () => void;
  readonly setPackEffort: (effort: PackEffortLevel) => void;
  readonly cancelPacking: () => void;
  readonly toggleSheetCutGuides: () => void;
  readonly setCutoutWhiteBorder: (inboxId: string, borderMm: number) => Promise<void>;
  readonly placeFreeSpaceSuggestion: (suggestion: FreeSpaceChipSuggestion) => void;
  readonly growSelectedToFill: (placementId: string) => Promise<boolean>;
  readonly fitSheetPlacementsToMaxFill: (
    options?: PackActionOptions & { readonly sheetId?: string; readonly maxScale?: number },
  ) => Promise<void>;
  readonly scaleAllToFillSheet: (options?: PackActionOptions) => Promise<number>;
  readonly autoArrange: (options?: PackActionOptions) => Promise<boolean>;
  readonly rearrangeEverything: (options?: PackActionOptions) => Promise<boolean>;
  readonly fitOrRepackAfterEnlarge: (
    placementId: string,
    options?: PackActionOptions,
  ) => Promise<'in_place' | 'moved_self' | 'repacked' | 'overflow'>;
  readonly clearOverflowReport: () => void;
  readonly applyOverflowFitSize: (options?: PackActionOptions) => Promise<void>;
  readonly moveOverflowToNextSheet: (options?: PackActionOptions) => void;
  readonly removeSmallestToFit: (options?: PackActionOptions) => Promise<void>;

  // Phase 8 & Phase 9 actions
  readonly applyPrecisionCutoutResult: (params: {
    readonly inboxId: string;
    readonly cutoutBlob: Blob;
    readonly thumbnailBlob: Blob;
    readonly width: number;
    readonly height: number;
    readonly cropRect?: CutoutCropRect;
  }) => Promise<void>;
  readonly applyShapeMaskToInbox: (
    inboxId: string,
    shapeMask: CutoutShapeMaskId,
  ) => Promise<void>;
  readonly addUsedArea: (rect: Omit<UsedSheetAreaRect, 'id'>) => void;
  readonly removeUsedArea: (areaId: string) => void;
  readonly clearUsedAreas: () => void;
  readonly saveRemainingPaperPreset: (presetName: string) => void;
  readonly applyLeftoverPreset: (presetId: string) => void;
  readonly deleteLeftoverPreset: (presetId: string) => void;
  readonly addGeneratedLabels: (params: {
    readonly assets: readonly RenderedLabelAsset[];
    readonly addToSheet: boolean;
    readonly sheetPrefix?: string;
  }) => Promise<number>;
  readonly applyStarterTemplate: (params: {
    readonly templateId: StarterTemplateId;
    readonly lang: SupportedLocale;
  }) => Promise<void>;
  readonly exportBackupZip: () => Promise<void>;
  readonly importBackupZip: (file: File) => Promise<void>;
}

let activePackHandle: PackWorkerJobHandle | null = null;
let activeScaleHandle: ScaleWorkerJobHandle | null = null;
let autoFitGeneration = 0;

function cancelActiveScaleJob(): void {
  if (activeScaleHandle) {
    activeScaleHandle.cancel();
    activeScaleHandle = null;
  }
}

function usedAreasToRects(usedAreas: readonly UsedSheetAreaRect[] | undefined): RectMm[] {
  if (!usedAreas || usedAreas.length === 0) return [];
  return usedAreas.map((u) => ({
    xMm: u.xMm,
    yMm: u.yMm,
    widthMm: u.widthMm,
    heightMm: u.heightMm,
    rotationDeg: 0,
  }));
}

function sheetObstaclesByPage(
  sheets: readonly SheetPageRecord[],
): Record<number, readonly SheetObstacleMm[]> {
  const map: Record<number, readonly SheetObstacleMm[]> = {};
  for (let i = 0; i < sheets.length; i += 1) {
    const areas = sheets[i].usedAreas;
    if (areas && areas.length > 0) {
      map[i] = areas;
    }
  }
  return map;
}

async function createThumbFromBlob(blob: Blob): Promise<Blob> {
  if (typeof createImageBitmap === 'undefined' || typeof document === 'undefined') {
    return blob;
  }
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, 256 / Math.max(1, bmp.width, bmp.height));
    const tw = Math.max(16, Math.round(bmp.width * scale));
    const th = Math.max(16, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.drawImage(bmp, 0, 0, tw, th);
    return await new Promise<Blob>((resolve) => {
      canvas.toBlob((b) => resolve(b ?? blob), 'image/png');
    });
  } finally {
    bmp.close();
  }
}

async function collectMasksForInboxIds(
  inboxIds: readonly string[],
  inboxItems: readonly InboxRecord[],
  stickers: readonly StickerRecord[],
): Promise<Map<string, ContourMaskInput>> {
  const uniqueIds = Array.from(new Set(inboxIds));
  const inboxMap = new Map(inboxItems.map((i) => [i.id, i]));
  const stickerMap = new Map(stickers.map((s) => [s.inboxId, s]));
  const result = new Map<string, ContourMaskInput>();

  await Promise.all(
    uniqueIds.map(async (id) => {
      const blob = resolveStickerSourceBlob(inboxMap.get(id), stickerMap.get(id));
      if (!blob) return;
      try {
        const mask = await extractContourMaskFromBlob(blob, 140);
        result.set(id, mask);
      } catch {
        // Fallback to bounding-box rect if bitmap decode fails
      }
    }),
  );

  return result;
}

function createId(prefix: string = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

let getStoreState: (() => StudioStoreState) | null = null;

const autosaveController = createDebouncedTask(async () => {
  if (!getStoreState) return;
  const state = getStoreState();
  if (!state.isHydrated) return;

  const activeSheet =
    state.project.sheets.find((s) => s.id === state.project.activeSheetId) ?? state.project.sheets[0];
  const dims = getPageDimensionsMm(activeSheet.paperSize, activeSheet.orientation);

  const updatedProject: ProjectRecord = {
    ...state.project,
    activeInboxId: state.selectedInboxId,
    activeTab: state.activeTab,
    sheetSettings: {
      paperFormat: activeSheet.paperSize,
      pageWidthMm: dims.widthMm,
      pageHeightMm: dims.heightMm,
      marginMm: activeSheet.marginMm,
      gapMm: activeSheet.gapMm,
    },
    updatedAt: Date.now(),
  };

  try {
    await saveProject(updatedProject);
  } catch (err) {
    console.error('Autosave failed:', err);
  }
}, 400);

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next !== undefined) {
        await worker(next);
      }
    }
  });
  await Promise.all(workers);
}

function mapActiveSheet(
  project: ProjectRecord,
  updater: (sheet: SheetPageRecord) => SheetPageRecord,
): ProjectRecord {
  return {
    ...project,
    sheets: project.sheets.map((sheet) =>
      sheet.id === project.activeSheetId ? updater(sheet) : sheet,
    ),
    updatedAt: Date.now(),
  };
}

function computePeerInitialMaxEdgeMm(
  sheet: SheetPageRecord,
  usableWidthMm: number,
  usableHeightMm: number,
): number {
  const unlocked = sheet.placements.filter((p) => !p.locked);
  if (unlocked.length === 0) {
    return Math.max(48, Math.min(usableWidthMm, usableHeightMm));
  }
  const total = unlocked.reduce((sum, p) => sum + Math.max(p.widthMm, p.heightMm), 0);
  return Math.max(20, Math.round((total / unlocked.length) * 10) / 10);
}

function buildLockedPlacementObstacles(
  sheet: SheetPageRecord,
): readonly SheetObstacleMm[] {
  const base: SheetObstacleMm[] = [...(sheet.usedAreas ?? [])];
  for (const p of sheet.placements) {
    if (!p.locked) continue;
    const b = getRotatedBoundsMm(p);
    base.push({
      xMm: Math.max(0, b.minX),
      yMm: Math.max(0, b.minY),
      widthMm: Math.max(1, b.maxX - b.minX),
      heightMm: Math.max(1, b.maxY - b.minY),
    });
  }
  return base;
}

export const useStudioStore = create<StudioStoreState>((set, get) => {
  getStoreState = get;

  return {
    project: createDefaultProject(),
    inboxItems: [],
    stickers: [],
    cutoutJobs: {},
    batchCutoutProgress: null,
    selectedInboxId: null,
    selectedPlacementId: null,
    selectedPlacementIds: [],
    activeTab: 'cutout',
    activeIntent: 'cutout',
    isHydrating: false,
    isHydrated: false,
    isPacking: false,
    packProgress: null,
    storageError: null,
    userEnlargedIds: [],
    sheetOverflowReport: null,

    hydrate: async () => {
      if (get().isHydrating || get().isHydrated) return;
      set({ isHydrating: true, storageError: null });

      try {
        const [project, inboxItems, stickers] = await Promise.all([
          getOrCreateProject(DEFAULT_PROJECT_ID),
          listInboxByProject(DEFAULT_PROJECT_ID),
          listStickersByProject(DEFAULT_PROJECT_ID),
        ]);

        const validSelection =
          project.activeInboxId && inboxItems.some((item) => item.id === project.activeInboxId)
            ? project.activeInboxId
            : inboxItems[0]?.id ?? null;

        const activeSheet =
          project.sheets.find((s) => s.id === project.activeSheetId) ?? project.sheets[0];
        const firstPlacementId = activeSheet?.placements[0]?.id ?? null;

        set({
          project,
          inboxItems,
          stickers,
          selectedInboxId: validSelection,
          selectedPlacementId: firstPlacementId,
          selectedPlacementIds: firstPlacementId ? [firstPlacementId] : [],
          activeTab: project.activeTab,
          isHydrating: false,
          isHydrated: true,
        });

        const pendingItems = inboxItems.filter((item) => item.state === 'processing');
        if (pendingItems.length > 0) {
          void runWithConcurrency(pendingItems, 2, async (item) => {
            try {
              const processed = await processImageFile(item.id, item.originalBlob);
              const updated: InboxRecord = {
                ...item,
                orientedBlob: processed.orientedBlob,
                thumbnailBlob: processed.thumbnailBlob,
                width: processed.width,
                height: processed.height,
                exifOrientation: processed.exifOrientation,
                state: 'ready',
                updatedAt: Date.now(),
              };
              await putInboxItem(updated);
              set((state) => ({
                inboxItems: state.inboxItems.map((entry) =>
                  entry.id === updated.id ? updated : entry,
                ),
              }));
            } catch (err) {
              const failed: InboxRecord = {
                ...item,
                state: 'error',
                errorMessage: err instanceof Error ? err.message : 'Processing failed',
                updatedAt: Date.now(),
              };
              await putInboxItem(failed);
              set((state) => ({
                inboxItems: state.inboxItems.map((entry) =>
                  entry.id === failed.id ? failed : entry,
                ),
              }));
            }
          });
        }
      } catch (err) {
        console.error('Failed to hydrate IndexedDB state:', err);
        set({
          isHydrating: false,
          isHydrated: true,
          storageError: err instanceof Error ? err.message : 'IndexedDB unavailable',
        });
      }
    },

    setActiveTab: (tab) => {
      set({ activeTab: tab });
      autosaveController.schedule();
    },

    setActiveIntent: (intent, tabOverride) => {
      set((state) => ({
        activeIntent: intent,
        activeTab: tabOverride ?? state.activeTab,
      }));
      if (tabOverride) {
        autosaveController.schedule();
      }
    },

    selectInboxItem: (id, switchToCutout = true) => {
      set((state) => ({
        selectedInboxId: id,
        activeTab: switchToCutout ? 'cutout' : state.activeTab,
      }));
      autosaveController.schedule();
    },

    ingestFiles: async (rawFiles, options) => {
      const files = filterValidImageFiles(rawFiles);
      if (files.length === 0) return 0;

      if (!get().isHydrated) {
        await get().hydrate();
      }

      const now = Date.now();
      const projectId = get().project.id;

      const createdRecords: InboxRecord[] = files.map((file, idx) => ({
        id: createId('img'),
        projectId,
        name: file.name || `photo-${now + idx}.jpg`,
        mimeType: file.type || 'image/jpeg',
        sizeBytes: file.size,
        originalBlob: file,
        orientedBlob: null,
        thumbnailBlob: null,
        width: 0,
        height: 0,
        exifOrientation: 1,
        state: 'processing',
        createdAt: now + idx,
        updatedAt: now + idx,
      }));

      try {
        await Promise.all(createdRecords.map((record) => putInboxItem(record)));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not save images locally';
        options?.onError?.(msg);
      }

      set((state) => ({
        inboxItems: [...state.inboxItems, ...createdRecords],
        selectedInboxId: state.selectedInboxId ?? createdRecords[0]?.id ?? null,
      }));
      autosaveController.schedule();

      await runWithConcurrency(createdRecords, 2, async (record) => {
        try {
          const processed = await processImageFile(record.id, record.originalBlob);
          const latestEntry = get().inboxItems.find((entry) => entry.id === record.id);
          const updated: InboxRecord = {
            ...(latestEntry ?? record),
            orientedBlob: processed.orientedBlob,
            thumbnailBlob: processed.thumbnailBlob,
            width: processed.width,
            height: processed.height,
            exifOrientation: processed.exifOrientation,
            state: 'ready',
            updatedAt: Date.now(),
          };
          await putInboxItem(updated).catch(() => undefined);
          set((state) => ({
            inboxItems: state.inboxItems.map((entry) =>
              entry.id === updated.id
                ? { ...updated, whiteBorderMm: entry.whiteBorderMm ?? updated.whiteBorderMm }
                : entry,
            ),
          }));
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Unsupported image file';
          const failed: InboxRecord = {
            ...record,
            state: 'error',
            errorMessage: message,
            updatedAt: Date.now(),
          };
          await putInboxItem(failed).catch(() => undefined);
          set((state) => ({
            inboxItems: state.inboxItems.map((entry) =>
              entry.id === failed.id ? failed : entry,
            ),
          }));
          options?.onError?.(message);
        }
      });

      return createdRecords.length;
    },

    removeInboxItem: async (id) => {
      const currentItems = get().inboxItems;
      const nextSelected = resolveNextSelectionAfterRemoval(
        currentItems,
        id,
        get().selectedInboxId,
      );

      set((state) => {
        const cleanedSheets = state.project.sheets.map((sheet) => ({
          ...sheet,
          placements: sheet.placements.filter((p) => p.inboxId !== id),
        }));
        const activeSheet =
          cleanedSheets.find((s) => s.id === state.project.activeSheetId) ?? cleanedSheets[0];
        const stillSelectedIds = activeSheet
          ? state.selectedPlacementIds.filter((pid) =>
              activeSheet.placements.some((p) => p.id === pid),
            )
          : [];
        const stillSelectedPlacement =
          state.selectedPlacementId &&
          activeSheet?.placements.some((p) => p.id === state.selectedPlacementId)
            ? state.selectedPlacementId
            : activeSheet?.placements[0]?.id ?? null;
        const nextSelectedIds =
          stillSelectedIds.length > 0
            ? stillSelectedIds
            : stillSelectedPlacement
              ? [stillSelectedPlacement]
              : [];

        const nextCutoutJobs = { ...state.cutoutJobs };
        delete nextCutoutJobs[id];

        return {
          inboxItems: currentItems.filter((item) => item.id !== id),
          stickers: state.stickers.filter((s) => s.inboxId !== id),
          cutoutJobs: nextCutoutJobs,
          selectedInboxId: nextSelected,
          selectedPlacementId: stillSelectedPlacement,
          selectedPlacementIds: nextSelectedIds,
          project: {
            ...state.project,
            packStats: undefined,
            sheets: cleanedSheets,
            updatedAt: Date.now(),
          },
        };
      });
      autosaveController.schedule();

      try {
        await deleteInboxItem(id);
      } catch (err) {
        console.error('Failed to delete inbox item:', err);
      }
    },

    flushAutosave: async () => {
      await autosaveController.flush();
    },

    runBackgroundRemoval: async (inboxId, options) => {
      const state = get();
      const inbox = state.inboxItems.find((item) => item.id === inboxId);
      if (!inbox || inbox.state === 'processing' || inbox.state === 'error') {
        return false;
      }
      if (state.cutoutJobs[inboxId]?.status === 'running') {
        return false;
      }

      const sourceBlob = inbox.originalBlob ?? inbox.orientedBlob;

      set((prev) => ({
        cutoutJobs: {
          ...prev.cutoutJobs,
          [inboxId]: {
            status: 'running',
            stage: options?.mode === 'solid' ? 'processing' : 'downloading',
            progress: options?.mode === 'solid' ? 60 : 0,
            engine: 'transformers-rmbg-1.4',
          },
        },
      }));

      try {
        const result = await runBgRemovalInWorker(sourceBlob, {
          mode: options?.mode ?? 'auto',
          onProgress: (ev) => {
            set((prev) => {
              const existing = prev.cutoutJobs[inboxId];
              if (
                existing &&
                existing.status === 'running' &&
                existing.stage === ev.stage &&
                existing.progress === ev.progress &&
                existing.engine === ev.engine
              ) {
                return prev;
              }
              return {
                cutoutJobs: {
                  ...prev.cutoutJobs,
                  [inboxId]: {
                    status: 'running',
                    stage: ev.stage,
                    progress: ev.progress,
                    engine: ev.engine,
                  },
                },
              };
            });
          },
        });

        const latestState = get();
        const currentInbox = latestState.inboxItems.find((item) => item.id === inboxId);
        if (!currentInbox) {
          return false;
        }

        const existingSticker = latestState.stickers.find((s) => s.inboxId === inboxId);
        const targetWidth = Math.max(1, result.width || currentInbox.width || 100);
        const targetHeight = Math.max(1, result.height || currentInbox.height || 100);
        const sizeMm = computeDefaultStickerSizeMm(targetWidth, targetHeight, 48);

        const stickerRecord: StickerRecord = {
          id: existingSticker?.id ?? createId('sticker'),
          projectId: currentInbox.projectId,
          inboxId: currentInbox.id,
          name: currentInbox.name,
          cutoutBlob: result.cutoutBlob,
          rawCutoutBlob: result.cutoutBlob,
          thumbnailBlob: result.thumbnailBlob,
          pixelWidth: targetWidth,
          pixelHeight: targetHeight,
          cropRect: result.cropRect,
          widthMm: sizeMm.widthMm,
          heightMm: sizeMm.heightMm,
          whiteBorderMm:
            existingSticker?.whiteBorderMm ??
            currentInbox.whiteBorderMm ??
            DEFAULT_CUTOUT_WHITE_BORDER_MM,
          shapeMask: 'none',
          updatedAt: Date.now(),
        };

        const updatedInbox: InboxRecord = {
          ...currentInbox,
          state: 'cutout_done',
          shapeMask: 'none',
          updatedAt: Date.now(),
        };

        invalidateStickerRenderCaches();
        await Promise.all([putSticker(stickerRecord), putInboxItem(updatedInbox)]);

        const affectedSheetIds: string[] = [];
        set((prev) => {
          const nextJobs = { ...prev.cutoutJobs };
          delete nextJobs[inboxId];
          const hasSticker = prev.stickers.some((s) => s.inboxId === inboxId);
          const nextSheets = prev.project.sheets.map((sheet) => {
            if (!sheet.placements.some((p) => p.inboxId === inboxId)) return sheet;
            affectedSheetIds.push(sheet.id);
            return {
              ...sheet,
              placements: sheet.placements.map((p) => {
                if (p.inboxId !== inboxId || p.locked) return p;
                const refEdge = Math.max(p.widthMm, p.heightMm);
                const nextDims = computeDefaultStickerSizeMm(targetWidth, targetHeight, refEdge);
                return {
                  ...p,
                  widthMm: nextDims.widthMm,
                  heightMm: nextDims.heightMm,
                  whiteBorderMm: p.whiteBorderMm ?? stickerRecord.whiteBorderMm,
                };
              }),
            };
          });
          return {
            cutoutJobs: nextJobs,
            stickers: hasSticker
              ? prev.stickers.map((s) => (s.inboxId === inboxId ? stickerRecord : s))
              : [...prev.stickers, stickerRecord],
            inboxItems: prev.inboxItems.map((entry) =>
              entry.id === inboxId ? updatedInbox : entry,
            ),
            project: {
              ...prev.project,
              sheets: nextSheets,
              packStats: affectedSheetIds.length > 0 ? undefined : prev.project.packStats,
              updatedAt: Date.now(),
            },
          };
        });

        for (const sid of affectedSheetIds) {
          void get().fitSheetPlacementsToMaxFill({ sheetId: sid });
        }

        options?.onSuccess?.(result.engine);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Background removal failed';
        set((prev) => ({
          cutoutJobs: {
            ...prev.cutoutJobs,
            [inboxId]: {
              status: 'error',
              stage: 'processing',
              progress: null,
              errorMessage: message,
            },
          },
        }));
        options?.onError?.(message);
        return false;
      }
    },

    runAllBackgroundRemoval: async (options) => {
      const state = get();
      if (state.batchCutoutProgress !== null) {
        return { succeeded: 0, failed: 0, total: 0 };
      }

      const eligible = state.inboxItems.filter(
        (item) =>
          item.state !== 'processing' &&
          item.state !== 'error' &&
          state.cutoutJobs[item.id]?.status !== 'running',
      );
      if (eligible.length === 0) {
        return { succeeded: 0, failed: 0, total: 0 };
      }

      const pending = eligible.filter((item) => item.state === 'ready');
      const targets = pending.length > 0 ? pending : eligible;
      const mode: CutoutRemovalMode = options?.mode ?? 'auto';
      const total = targets.length;
      let completed = 0;
      let succeeded = 0;
      let failed = 0;

      set({ batchCutoutProgress: { completed: 0, total } });

      const concurrency = mode === 'solid' ? 4 : 3;
      let cursor = 0;
      const workerTask = async () => {
        while (cursor < targets.length) {
          const item = targets[cursor];
          cursor += 1;
          const ok = await get().runBackgroundRemoval(item.id, { mode });
          completed += 1;
          if (ok) succeeded += 1;
          else failed += 1;
          set({ batchCutoutProgress: { completed, total } });
        }
      };

      const runners = Array.from({ length: Math.min(concurrency, total) }, () => workerTask());
      await Promise.all(runners);

      set({ batchCutoutProgress: null });
      const summary = { succeeded, failed, total };
      options?.onComplete?.(summary);
      return summary;
    },

    sendCutoutAndNext: (inboxId, options) => {
      const state = get();
      const target = state.inboxItems.find((item) => item.id === inboxId);
      if (!target || target.state === 'error' || target.state === 'processing') {
        return { added: false, nextInboxId: state.selectedInboxId };
      }

      get().addInboxItemToSheet(inboxId, { switchToSheet: false, ...options });

      const currentItems = get().inboxItems;
      const idx = currentItems.findIndex((item) => item.id === inboxId);
      let nextInboxId: string | null = inboxId;
      if (currentItems.length > 1 && idx >= 0) {
        for (let offset = 1; offset < currentItems.length; offset += 1) {
          const candidate = currentItems[(idx + offset) % currentItems.length];
          if (candidate && candidate.state !== 'error') {
            nextInboxId = candidate.id;
            break;
          }
        }
      }

      if (nextInboxId && nextInboxId !== inboxId) {
        set({ selectedInboxId: nextInboxId, activeTab: 'cutout' });
        autosaveController.schedule();
      }

      return { added: true, nextInboxId };
    },

    setActiveSheet: (sheetId) => {
      set((state) => {
        const target = state.project.sheets.find((s) => s.id === sheetId);
        if (!target) return state;
        const firstId = target.placements[0]?.id ?? null;
        return {
          project: {
            ...state.project,
            activeSheetId: target.id,
            updatedAt: Date.now(),
          },
          selectedPlacementId: firstId,
          selectedPlacementIds: firstId ? [firstId] : [],
        };
      });
      autosaveController.schedule();
    },

    createSheet: (namePrefix = 'Sheet') => {
      set((state) => {
        const activeSheet =
          state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
          state.project.sheets[0];
        const nextNum = state.project.sheets.length + 1;
        const newSheet = createDefaultSheet(
          createId('sheet'),
          `${namePrefix} ${nextNum}`,
          activeSheet?.paperSize ?? 'A4',
          activeSheet?.orientation ?? 'portrait',
          activeSheet?.marginMm ?? 5,
          activeSheet?.gapMm ?? 3,
        );
        return {
          project: {
            ...state.project,
            packStats: undefined,
            sheets: [...state.project.sheets, newSheet],
            activeSheetId: newSheet.id,
            updatedAt: Date.now(),
          },
          selectedPlacementId: null,
          selectedPlacementIds: [],
        };
      });
      autosaveController.schedule();
    },

    deleteSheet: (sheetId) => {
      set((state) => {
        if (state.project.sheets.length <= 1) return state;
        const nextActiveId =
          resolveNextSelectionAfterRemoval(
            state.project.sheets,
            sheetId,
            state.project.activeSheetId,
          ) ?? state.project.sheets[0].id;
        const remainingSheets = state.project.sheets.filter((s) => s.id !== sheetId);
        const nextSheet =
          remainingSheets.find((s) => s.id === nextActiveId) ?? remainingSheets[0];
        const firstId = nextSheet.placements[0]?.id ?? null;

        return {
          project: {
            ...state.project,
            packStats: undefined,
            sheets: remainingSheets,
            activeSheetId: nextSheet.id,
            updatedAt: Date.now(),
          },
          selectedPlacementId: firstId,
          selectedPlacementIds: firstId ? [firstId] : [],
        };
      });
      autosaveController.schedule();
    },

    updateActiveSheetSetup: (patch) => {
      const prevState = get();
      const activeSheet =
        prevState.project.sheets.find((s) => s.id === prevState.project.activeSheetId) ??
        prevState.project.sheets[0];

      set((state) => ({
        sheetOverflowReport: null,
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            paperSize: patch.paperSize ?? sheet.paperSize,
            orientation: patch.orientation ?? sheet.orientation,
            cutGuides: patch.cutGuides !== undefined ? patch.cutGuides : sheet.cutGuides,
            marginMm:
              patch.marginMm !== undefined
                ? Math.max(0, Math.min(35, Math.round(patch.marginMm * 10) / 10))
                : sheet.marginMm,
            gapMm:
              patch.gapMm !== undefined
                ? Math.max(0, Math.min(30, Math.round(patch.gapMm * 10) / 10))
                : sheet.gapMm,
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();

      const layoutChanged =
        patch.paperSize !== undefined ||
        patch.orientation !== undefined ||
        patch.marginMm !== undefined ||
        patch.gapMm !== undefined;
      if (layoutChanged && activeSheet && activeSheet.placements.length > 0) {
        void get().fitSheetPlacementsToMaxFill({
          sheetId: activeSheet.id,
          maxScale: 1,
        });
      }
    },

    addInboxItemToSheet: (inboxId, options) => {
      const state = get();
      const inbox = state.inboxItems.find((item) => item.id === inboxId);
      if (!inbox || inbox.state === 'error') return;

      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!sheet) return;

      const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
      const usableW = Math.max(10, page.widthMm - sheet.marginMm * 2);
      const usableH = Math.max(10, page.heightMm - sheet.marginMm * 2);
      const sticker = state.stickers.find((s) => s.inboxId === inbox.id);
      const pix = resolveStickerPixelDims(inbox, sticker);

      const isEmptySheet = sheet.placements.length === 0 && (sheet.usedAreas?.length ?? 0) === 0;
      const bestSingle = isEmptySheet
        ? computeBestFitSingleStickerMm(pix.width, pix.height, usableW, usableH, MIN_STICKER_MM)
        : null;
      const peerMaxEdge = isEmptySheet
        ? Math.max(bestSingle!.widthMm, bestSingle!.heightMm)
        : computePeerInitialMaxEdgeMm(sheet, usableW, usableH);
      const size = bestSingle
        ? { widthMm: bestSingle.widthMm, heightMm: bestSingle.heightMm }
        : computeDefaultStickerSizeMm(pix.width, pix.height, peerMaxEdge);
      const initialRot = bestSingle ? bestSingle.rotationDeg : 0;

      const occupiedWithUsed: readonly RectMm[] = [
        ...sheet.placements,
        ...usedAreasToRects(sheet.usedAreas),
      ];

      const cleanSpot = isEmptySheet
        ? {
            xMm:
              Math.round(
                (sheet.marginMm +
                  (usableW -
                    (initialRot === 90 ? size.heightMm : size.widthMm)) /
                    2 +
                  ((initialRot === 90 ? size.heightMm - size.widthMm : 0) / 2)) *
                  10,
              ) / 10,
            yMm:
              Math.round(
                (sheet.marginMm +
                  (usableH -
                    (initialRot === 90 ? size.widthMm : size.heightMm)) /
                    2 +
                  ((initialRot === 90 ? size.widthMm - size.heightMm : 0) / 2)) *
                  10,
              ) / 10,
            rotationDeg: initialRot,
          }
        : tryFindFreePlacementMm(
            occupiedWithUsed,
            size.widthMm,
            size.heightMm,
            initialRot,
            true,
            page.widthMm,
            page.heightMm,
            sheet.marginMm,
            sheet.gapMm,
          );

      const fallbackPos =
        cleanSpot ??
        findNextFreePlacementMm(
          occupiedWithUsed,
          size.widthMm,
          size.heightMm,
          initialRot,
          page.widthMm,
          page.heightMm,
          sheet.marginMm,
          sheet.gapMm,
        );

      const defaultBorder = resolveDefaultWhiteBorderMm(inbox, sticker);

      const newPlacement: SheetStickerPlacement = {
        id: createId('stk'),
        inboxId: inbox.id,
        xMm: fallbackPos.xMm,
        yMm: fallbackPos.yMm,
        widthMm: size.widthMm,
        heightMm: size.heightMm,
        rotationDeg: cleanSpot ? cleanSpot.rotationDeg : initialRot,
        locked: false,
        aspectLocked: true,
        lockOrientation: false,
        whiteBorderMm: defaultBorder,
      };

      set((prev) => ({
        activeTab: options?.switchToSheet ? 'sheet' : prev.activeTab,
        selectedPlacementId: newPlacement.id,
        selectedPlacementIds: [newPlacement.id],
        project: {
          ...mapActiveSheet(prev.project, (s) => ({
            ...s,
            placements: [...s.placements, newPlacement],
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();

      if (!isEmptySheet || (sheet.usedAreas?.length ?? 0) > 0) {
        void get().fitSheetPlacementsToMaxFill({
          sheetId: sheet.id,
          sheetPrefix: options?.sheetPrefix,
          onRepacked:
            state.project.stableMode && cleanSpot === null ? options?.onRepacked : undefined,
        });
      }
    },

    addAllReadyToSheet: (options) => {
      const state = get();
      const ready = state.inboxItems.filter(
        (item) => item.state === 'ready' || item.state === 'cutout_done',
      );
      if (ready.length === 0) return;

      let targetSheetId = state.project.activeSheetId;
      let hadOverflow = false;

      set((prev) => {
        const sheet =
          prev.project.sheets.find((s) => s.id === prev.project.activeSheetId) ??
          prev.project.sheets[0];
        if (!sheet) return prev;
        targetSheetId = sheet.id;
        const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
        const usableW = Math.max(10, page.widthMm - sheet.marginMm * 2);
        const usableH = Math.max(10, page.heightMm - sheet.marginMm * 2);
        const peerEdge =
          sheet.placements.length > 0
            ? computePeerInitialMaxEdgeMm(sheet, usableW, usableH)
            : ready.length === 1
              ? Math.max(usableW, usableH)
              : 64;
        const working = [...sheet.placements];
        const obstacleRects = usedAreasToRects(sheet.usedAreas);
        let lastAddedId: string | null = prev.selectedPlacementId;

        for (const item of ready) {
          const sticker = prev.stickers.find((s) => s.inboxId === item.id);
          const pix = resolveStickerPixelDims(item, sticker);
          const singleBest =
            working.length === 0 && ready.length === 1 && obstacleRects.length === 0
              ? computeBestFitSingleStickerMm(pix.width, pix.height, usableW, usableH, MIN_STICKER_MM)
              : null;
          const size = singleBest
            ? { widthMm: singleBest.widthMm, heightMm: singleBest.heightMm }
            : computeDefaultStickerSizeMm(pix.width, pix.height, peerEdge);
          const initRot = singleBest ? singleBest.rotationDeg : 0;
          const occupied: readonly RectMm[] = [...working, ...obstacleRects];
          const cleanSpot = tryFindFreePlacementMm(
            occupied,
            size.widthMm,
            size.heightMm,
            initRot,
            true,
            page.widthMm,
            page.heightMm,
            sheet.marginMm,
            sheet.gapMm,
          );
          if (!cleanSpot) {
            hadOverflow = true;
          }
          const pos =
            cleanSpot ??
            findNextFreePlacementMm(
              occupied,
              size.widthMm,
              size.heightMm,
              initRot,
              page.widthMm,
              page.heightMm,
              sheet.marginMm,
              sheet.gapMm,
            );
          const added: SheetStickerPlacement = {
            id: createId('stk'),
            inboxId: item.id,
            xMm: pos.xMm,
            yMm: pos.yMm,
            widthMm: size.widthMm,
            heightMm: size.heightMm,
            rotationDeg: cleanSpot ? cleanSpot.rotationDeg : initRot,
            locked: false,
            aspectLocked: true,
            lockOrientation: false,
            whiteBorderMm: resolveDefaultWhiteBorderMm(item, sticker),
          };
          working.push(added);
          lastAddedId = added.id;
        }

        return {
          selectedPlacementId: lastAddedId,
          selectedPlacementIds: lastAddedId ? [lastAddedId] : [],
          project: {
            ...mapActiveSheet(prev.project, (s) => ({
              ...s,
              placements: working,
            })),
            packStats: undefined,
          },
        };
      });
      autosaveController.schedule();

      void get().fitSheetPlacementsToMaxFill({
        sheetId: targetSheetId,
        sheetPrefix: options?.sheetPrefix,
        onRepacked:
          state.project.stableMode && hadOverflow ? options?.onRepacked : undefined,
      });
    },

    selectPlacement: (placementId, options) => {
      if (placementId === null) {
        set({ selectedPlacementId: null, selectedPlacementIds: [] });
        return;
      }
      if (options?.additive) {
        set((state) => {
          const exists = state.selectedPlacementIds.includes(placementId);
          const nextIds = exists
            ? state.selectedPlacementIds.filter((id) => id !== placementId)
            : [...state.selectedPlacementIds, placementId];
          const nextPrimary =
            nextIds.length === 0
              ? null
              : nextIds.includes(state.selectedPlacementId ?? '')
                ? state.selectedPlacementId
                : nextIds[nextIds.length - 1];
          return {
            selectedPlacementIds: nextIds,
            selectedPlacementId: nextPrimary,
          };
        });
        return;
      }
      set({
        selectedPlacementId: placementId,
        selectedPlacementIds: [placementId],
      });
    },

    selectPlacementsGroup: (placementIds) => {
      const state = get();
      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      const validSet = new Set(sheet?.placements.map((p) => p.id) ?? []);
      const nextIds = Array.from(new Set(placementIds)).filter((id) => validSet.has(id));
      set({
        selectedPlacementIds: nextIds,
        selectedPlacementId: nextIds.length > 0 ? nextIds[nextIds.length - 1] : null,
      });
    },

    updatePlacement: (placementId, patch) => {
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            placements: sheet.placements.map((p) => {
              if (p.id !== placementId) return p;
              if (p.locked && patch.locked === undefined) {
                return p;
              }
              const nextWidth =
                patch.widthMm !== undefined
                  ? Math.max(MIN_STICKER_MM, Math.round(patch.widthMm * 10) / 10)
                  : p.widthMm;
              const nextHeight =
                patch.heightMm !== undefined
                  ? Math.max(MIN_STICKER_MM, Math.round(patch.heightMm * 10) / 10)
                  : p.heightMm;
              const nextRot =
                patch.rotationDeg !== undefined
                  ? normalizeAngleDeg(patch.rotationDeg)
                  : p.rotationDeg;

              return {
                ...p,
                ...patch,
                widthMm: nextWidth,
                heightMm: nextHeight,
                rotationDeg: nextRot,
              };
            }),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    updatePlacementsBatch: (patches) => {
      if (patches.length === 0) return;
      const patchMap = new Map(patches.map((entry) => [entry.id, entry]));
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            placements: sheet.placements.map((p) => {
              const patch = patchMap.get(p.id);
              if (!patch) return p;
              if (p.locked && patch.locked === undefined) {
                return p;
              }
              const nextWidth =
                patch.widthMm !== undefined
                  ? Math.max(MIN_STICKER_MM, Math.round(patch.widthMm * 10) / 10)
                  : p.widthMm;
              const nextHeight =
                patch.heightMm !== undefined
                  ? Math.max(MIN_STICKER_MM, Math.round(patch.heightMm * 10) / 10)
                  : p.heightMm;
              const nextRot =
                patch.rotationDeg !== undefined
                  ? normalizeAngleDeg(patch.rotationDeg)
                  : p.rotationDeg;
              return {
                ...p,
                ...patch,
                id: p.id,
                inboxId: p.inboxId,
                widthMm: nextWidth,
                heightMm: nextHeight,
                rotationDeg: nextRot,
              };
            }),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    rotatePlacement: (placementId, deltaDeg) => {
      get().rotatePlacements([placementId], deltaDeg);
    },

    rotatePlacements: (placementIds, deltaDeg) => {
      if (placementIds.length === 0) return;
      const idSet = new Set(placementIds);
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            placements: sheet.placements.map((p) => {
              if (!idSet.has(p.id) || p.locked) return p;
              return {
                ...p,
                rotationDeg: normalizeAngleDeg(p.rotationDeg + deltaDeg),
              };
            }),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    duplicatePlacement: (placementId, options) => {
      get().duplicatePlacements([placementId], options);
    },

    duplicatePlacements: (placementIds, options) => {
      const state = get();
      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!sheet || placementIds.length === 0) return;

      const idSet = new Set(placementIds);
      const sources = sheet.placements.filter((p) => idSet.has(p.id));
      if (sources.length === 0) return;

      const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
      const working = [...sheet.placements];
      const obstacleRects = usedAreasToRects(sheet.usedAreas);
      const addedIds: string[] = [];

      for (const source of sources) {
        const occupied: readonly RectMm[] = [...working, ...obstacleRects];
        const cleanSpot = tryFindFreePlacementMm(
          occupied,
          source.widthMm,
          source.heightMm,
          source.rotationDeg,
          !source.lockOrientation,
          page.widthMm,
          page.heightMm,
          sheet.marginMm,
          sheet.gapMm,
        );
        const pos =
          cleanSpot ??
          findNextFreePlacementMm(
            occupied,
            source.widthMm,
            source.heightMm,
            source.rotationDeg,
            page.widthMm,
            page.heightMm,
            sheet.marginMm,
            sheet.gapMm,
          );
        const copy: SheetStickerPlacement = {
          ...source,
          id: createId('stk'),
          xMm: pos.xMm,
          yMm: pos.yMm,
          rotationDeg: cleanSpot ? cleanSpot.rotationDeg : source.rotationDeg,
          locked: false,
        };
        working.push(copy);
        addedIds.push(copy.id);
      }

      set((prev) => ({
        selectedPlacementId: addedIds[addedIds.length - 1] ?? prev.selectedPlacementId,
        selectedPlacementIds: addedIds,
        project: {
          ...mapActiveSheet(prev.project, (s) => ({
            ...s,
            placements: working,
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();

      void get().fitSheetPlacementsToMaxFill({
        sheetId: sheet.id,
        sheetPrefix: options?.sheetPrefix,
        onRepacked: state.project.stableMode ? options?.onRepacked : undefined,
      });
    },

    deletePlacement: (placementId) => {
      get().deletePlacements([placementId]);
    },

    deletePlacements: (placementIds) => {
      if (placementIds.length === 0) return;
      const dropSet = new Set(placementIds);
      let activeSheetId: string | undefined;
      let removedAny = false;

      set((state) => {
        const sheet =
          state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
          state.project.sheets[0];
        if (!sheet) return state;
        activeSheetId = sheet.id;

        const actualRemovedIds = new Set(
          sheet.placements
            .filter((p) => dropSet.has(p.id) && !p.locked)
            .map((p) => p.id),
        );
        if (actualRemovedIds.size === 0) return state;
        removedAny = true;

        const remainingPlacements = sheet.placements.filter((p) => !actualRemovedIds.has(p.id));
        const survivingSelected = state.selectedPlacementIds.filter(
          (id) => !actualRemovedIds.has(id) && remainingPlacements.some((p) => p.id === id),
        );
        const fallbackPrimary =
          survivingSelected[survivingSelected.length - 1] ??
          (state.selectedPlacementId && !actualRemovedIds.has(state.selectedPlacementId)
            ? state.selectedPlacementId
            : remainingPlacements[0]?.id ?? null);

        return {
          selectedPlacementId: fallbackPrimary,
          selectedPlacementIds:
            survivingSelected.length > 0
              ? survivingSelected
              : fallbackPrimary
                ? [fallbackPrimary]
                : [],
          project: {
            ...mapActiveSheet(state.project, (s) => ({
              ...s,
              placements: remainingPlacements,
            })),
            packStats: undefined,
          },
        };
      });
      autosaveController.schedule();

      if (removedAny && activeSheetId) {
        void get().fitSheetPlacementsToMaxFill({ sheetId: activeSheetId });
      }
    },

    toggleLockPlacement: (placementId) => {
      get().toggleLockPlacements([placementId]);
    },

    toggleLockPlacements: (placementIds) => {
      if (placementIds.length === 0) return;
      const idSet = new Set(placementIds);
      set((state) => {
        const sheet =
          state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
          state.project.sheets[0];
        if (!sheet) return state;
        const targets = sheet.placements.filter((p) => idSet.has(p.id));
        if (targets.length === 0) return state;
        const nextLocked = targets.some((p) => !p.locked);
        return {
          project: mapActiveSheet(state.project, (s) => ({
            ...s,
            placements: s.placements.map((p) =>
              idSet.has(p.id) ? { ...p, locked: nextLocked } : p,
            ),
          })),
        };
      });
      autosaveController.schedule();
    },

    toggleLockOrientation: (placementId) => {
      set((state) => ({
        project: mapActiveSheet(state.project, (sheet) => ({
          ...sheet,
          placements: sheet.placements.map((p) =>
            p.id === placementId ? { ...p, lockOrientation: !p.lockOrientation } : p,
          ),
        })),
      }));
      autosaveController.schedule();
    },

    setPlacementsWhiteBorder: (placementIds, borderMm) => {
      if (placementIds.length === 0) return;
      const idSet = new Set(placementIds);
      const clamped = Math.max(0, Math.min(8, Math.round(borderMm * 10) / 10));
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            placements: sheet.placements.map((p) =>
              idSet.has(p.id) && !p.locked ? { ...p, whiteBorderMm: clamped } : p,
            ),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    setStickerCopies: (inboxId, targetCount, options) => {
      const clampedTarget = Math.max(1, Math.min(200, Math.round(targetCount)));
      const prevState = get();
      let hadOverflow = false;
      let changedCount = false;
      let targetSheetId = prevState.project.activeSheetId;

      set((state) => {
        const sheet =
          state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
          state.project.sheets[0];
        if (!sheet) return state;
        targetSheetId = sheet.id;

        const matching = sheet.placements.filter((p) => p.inboxId === inboxId);
        if (matching.length === 0 || matching.length === clampedTarget) return state;
        changedCount = true;

        const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
        const obstacleRects = usedAreasToRects(sheet.usedAreas);
        let nextPlacements = [...sheet.placements];
        let nextSelectedId = state.selectedPlacementId;

        if (clampedTarget > matching.length) {
          const template =
            matching.find((p) => p.id === state.selectedPlacementId) ??
            matching[matching.length - 1];
          const toAdd = clampedTarget - matching.length;
          for (let i = 0; i < toAdd; i += 1) {
            const occupied: readonly RectMm[] = [...nextPlacements, ...obstacleRects];
            const cleanSpot = tryFindFreePlacementMm(
              occupied,
              template.widthMm,
              template.heightMm,
              template.rotationDeg,
              !template.lockOrientation,
              page.widthMm,
              page.heightMm,
              sheet.marginMm,
              sheet.gapMm,
            );
            if (!cleanSpot) {
              hadOverflow = true;
            }
            const pos =
              cleanSpot ??
              findNextFreePlacementMm(
                occupied,
                template.widthMm,
                template.heightMm,
                template.rotationDeg,
                page.widthMm,
                page.heightMm,
                sheet.marginMm,
                sheet.gapMm,
              );
            nextPlacements.push({
              ...template,
              id: createId('stk'),
              xMm: pos.xMm,
              yMm: pos.yMm,
              rotationDeg: cleanSpot ? cleanSpot.rotationDeg : template.rotationDeg,
              locked: false,
            });
          }
        } else {
          let toRemove = matching.length - clampedTarget;
          const removableIds = new Set<string>();
          for (let i = nextPlacements.length - 1; i >= 0 && toRemove > 0; i -= 1) {
            const p = nextPlacements[i];
            if (p.inboxId === inboxId && !p.locked) {
              removableIds.add(p.id);
              toRemove -= 1;
            }
          }
          nextPlacements = nextPlacements.filter((p) => !removableIds.has(p.id));
          if (nextSelectedId && removableIds.has(nextSelectedId)) {
            nextSelectedId =
              nextPlacements.find((p) => p.inboxId === inboxId)?.id ??
              nextPlacements[0]?.id ??
              null;
          }
        }

        const nextSelectedIds = state.selectedPlacementIds.filter((id) =>
          nextPlacements.some((p) => p.id === id),
        );

        return {
          selectedPlacementId: nextSelectedId,
          selectedPlacementIds:
            nextSelectedIds.length > 0
              ? nextSelectedIds
              : nextSelectedId
                ? [nextSelectedId]
                : [],
          project: {
            ...mapActiveSheet(state.project, (s) => ({
              ...s,
              placements: nextPlacements,
            })),
            packStats: undefined,
          },
        };
      });
      autosaveController.schedule();

      if (changedCount) {
        void get().fitSheetPlacementsToMaxFill({
          sheetId: targetSheetId,
          sheetPrefix: options?.sheetPrefix,
          onRepacked:
            prevState.project.stableMode && hadOverflow ? options?.onRepacked : undefined,
        });
      }
    },

    toggleStableMode: () => {
      set((state) => ({
        project: {
          ...state.project,
          stableMode: !state.project.stableMode,
          updatedAt: Date.now(),
        },
      }));
      autosaveController.schedule();
    },

    setPackEffort: (effort) => {
      set((state) => ({
        project: {
          ...state.project,
          packEffort: effort,
          updatedAt: Date.now(),
        },
      }));
      autosaveController.schedule();
    },

    cancelPacking: () => {
      ++autoFitGeneration;
      if (activePackHandle) {
        activePackHandle.cancel();
        activePackHandle = null;
      }
      cancelActiveScaleJob();
      set({ isPacking: false, packProgress: null });
    },

    toggleSheetCutGuides: () => {
      set((state) => ({
        project: mapActiveSheet(state.project, (sheet) => ({
          ...sheet,
          cutGuides: sheet.cutGuides === false,
        })),
      }));
      autosaveController.schedule();
    },

    setCutoutWhiteBorder: async (inboxId, borderMm) => {
      const clamped = Math.max(0, Math.min(8, Math.round(borderMm * 10) / 10));
      const now = Date.now();

      set((curr) => ({
        inboxItems: curr.inboxItems.map((i) =>
          i.id === inboxId ? { ...i, whiteBorderMm: clamped, updatedAt: now } : i,
        ),
        stickers: curr.stickers.map((s) =>
          s.inboxId === inboxId ? { ...s, whiteBorderMm: clamped, updatedAt: now } : s,
        ),
        project: {
          ...curr.project,
          sheets: curr.project.sheets.map((sheet) => ({
            ...sheet,
            placements: sheet.placements.map((p) =>
              p.inboxId === inboxId ? { ...p, whiteBorderMm: clamped } : p,
            ),
          })),
          updatedAt: now,
        },
      }));
      autosaveController.schedule();

      const latest = get();
      const existingInbox = latest.inboxItems.find((i) => i.id === inboxId);
      const existingSticker = latest.stickers.find((s) => s.inboxId === inboxId);
      if (existingSticker) {
        await putSticker(existingSticker).catch(() => undefined);
      }
      if (existingInbox) {
        await putInboxItem(existingInbox).catch(() => undefined);
      }
    },

    placeFreeSpaceSuggestion: (suggestion) => {
      const state = get();
      const inbox = state.inboxItems.find((i) => i.id === suggestion.inboxId);
      if (!inbox || inbox.state === 'error') return;
      const sticker = state.stickers.find((s) => s.inboxId === inbox.id);

      const placed: SheetStickerPlacement = {
        id: createId('stk'),
        inboxId: inbox.id,
        xMm: suggestion.xMm,
        yMm: suggestion.yMm,
        widthMm: suggestion.widthMm,
        heightMm: suggestion.heightMm,
        rotationDeg: suggestion.rotationDeg,
        locked: false,
        aspectLocked: true,
        lockOrientation: false,
        whiteBorderMm: resolveDefaultWhiteBorderMm(inbox, sticker),
      };

      set((curr) => ({
        selectedPlacementId: placed.id,
        selectedPlacementIds: [placed.id],
        project: {
          ...mapActiveSheet(curr.project, (sheet) => ({
            ...sheet,
            placements: [...sheet.placements, placed],
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    growSelectedToFill: async (placementId) => {
      const state = get();
      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!sheet) return false;

      const target = sheet.placements.find((p) => p.id === placementId);
      if (!target || target.locked) return false;

      const others = sheet.placements.filter((p) => p.id !== placementId);
      const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
      const masks = await collectMasksForInboxIds(
        sheet.placements.map((p) => p.inboxId),
        state.inboxItems,
        state.stickers,
      );

      const grown = growPlacementToFill(
        target,
        others,
        masks,
        page.widthMm,
        page.heightMm,
        sheet.marginMm,
        sheet.gapMm,
        sheet.usedAreas ?? [],
      );

      if (!grown.grew) {
        return false;
      }

      set((curr) => ({
        project: {
          ...mapActiveSheet(curr.project, (s) => ({
            ...s,
            placements: s.placements.map((p) =>
              p.id === placementId
                ? {
                    ...p,
                    xMm: grown.xMm,
                    yMm: grown.yMm,
                    widthMm: grown.widthMm,
                    heightMm: grown.heightMm,
                  }
                : p,
            ),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
      return true;
    },

    fitSheetPlacementsToMaxFill: async (options) => {
      const myGen = ++autoFitGeneration;
      cancelActiveScaleJob();

      // Coalesce rapid bursts (e.g. multiple duplicate clicks) before reading masks/packing
      await new Promise<void>((resolve) => setTimeout(resolve, 60));
      if (myGen !== autoFitGeneration) return;

      const state = get();
      const targetSheet =
        (options?.sheetId
          ? state.project.sheets.find((s) => s.id === options.sheetId)
          : state.project.sheets.find((s) => s.id === state.project.activeSheetId)) ??
        state.project.sheets[0];
      if (!targetSheet) return;

      const unlocked = targetSheet.placements.filter((p) => !p.locked);
      if (unlocked.length === 0) return;
      const locked = targetSheet.placements.filter((p) => p.locked);

      const page = getPageDimensionsMm(targetSheet.paperSize, targetSheet.orientation);
      const masks = await collectMasksForInboxIds(
        unlocked.map((p) => p.inboxId),
        state.inboxItems,
        state.stickers,
      );
      if (myGen !== autoFitGeneration) return;

      const stickerMap = new Map(state.stickers.map((s) => [s.inboxId, s]));
      const inboxMap = new Map(state.inboxItems.map((i) => [i.id, i]));
      const items: ContourPackItemInput[] = unlocked.map((p) => ({
        id: p.id,
        inboxId: p.inboxId,
        widthMm: p.widthMm,
        heightMm: p.heightMm,
        currentRotationDeg: p.rotationDeg,
        lockOrientation: p.lockOrientation,
        whiteBorderMm:
          p.whiteBorderMm ??
          resolveDefaultWhiteBorderMm(inboxMap.get(p.inboxId), stickerMap.get(p.inboxId)),
        contourMask: masks.get(p.inboxId),
      }));

      cancelActiveScaleJob();
      const obstacles = buildLockedPlacementObstacles(targetSheet);
      const handle = startScaleToFillInWorker(
        items,
        {
          pageWidthMm: page.widthMm,
          pageHeightMm: page.heightMm,
          marginMm: targetSheet.marginMm,
          gapMm: targetSheet.gapMm,
          obstacles,
        },
        'instant',
        options?.maxScale !== undefined ? { maxScale: options.maxScale } : undefined,
      );
      activeScaleHandle = handle;

      try {
        const { result, scaleFactor } = await handle.promise;
        if (activeScaleHandle?.requestId === handle.requestId) {
          activeScaleHandle = null;
        }
        if (myGen !== autoFitGeneration) return;

        const placementMeta = new Map(unlocked.map((p) => [p.id, p]));
        const nextUnlocked: SheetStickerPlacement[] = [];
        for (const packed of result.placements) {
          const orig = placementMeta.get(packed.id);
          if (!orig) continue;
          nextUnlocked.push({
            ...orig,
            xMm: packed.xMm,
            yMm: packed.yMm,
            widthMm: packed.widthMm,
            heightMm: packed.heightMm,
            rotationDeg: packed.rotationDeg,
          });
        }
        const mergedPlacements = [...locked, ...nextUnlocked];

        set((curr) => ({
          sheetOverflowReport: null,
          project: {
            ...curr.project,
            sheets: curr.project.sheets.map((s) =>
              s.id === targetSheet.id ? { ...s, placements: mergedPlacements } : s,
            ),
            packStats: {
              paperUsedPct: result.paperUsedPct,
              paperSavedPct: result.paperSavedPct,
            },
            updatedAt: Date.now(),
          },
        }));
        autosaveController.schedule();
        if (scaleFactor < 0.99 || scaleFactor > 1.01) {
          options?.onRepacked?.();
        }
      } catch (err) {
        if (activeScaleHandle?.requestId === handle.requestId) {
          activeScaleHandle = null;
        }
        if (!(err instanceof PackCancelledError)) {
          console.error('Auto max-fill scaling failed:', err);
        }
      }
    },

    scaleAllToFillSheet: async (options) => {
      ++autoFitGeneration;
      cancelActiveScaleJob();

      const state = get();
      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!sheet || sheet.placements.length === 0) return 1;

      const unlocked = sheet.placements.filter((p) => !p.locked);
      if (unlocked.length === 0) return 1;
      const locked = sheet.placements.filter((p) => p.locked);

      const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);
      const masks = await collectMasksForInboxIds(
        unlocked.map((p) => p.inboxId),
        state.inboxItems,
        state.stickers,
      );

      const stickerMap = new Map(state.stickers.map((s) => [s.inboxId, s]));
      const inboxMap = new Map(state.inboxItems.map((i) => [i.id, i]));
      const items: ContourPackItemInput[] = unlocked.map((p) => ({
        id: p.id,
        inboxId: p.inboxId,
        widthMm: p.widthMm,
        heightMm: p.heightMm,
        currentRotationDeg: p.rotationDeg,
        lockOrientation: p.lockOrientation,
        whiteBorderMm:
          p.whiteBorderMm ??
          resolveDefaultWhiteBorderMm(inboxMap.get(p.inboxId), stickerMap.get(p.inboxId)),
        contourMask: masks.get(p.inboxId),
      }));

      set({ isPacking: true, packProgress: 10 });
      const effort: PackEffortLevel = state.project.packEffort ?? 'balanced';
      const handle = startScaleToFillInWorker(
        items,
        {
          pageWidthMm: page.widthMm,
          pageHeightMm: page.heightMm,
          marginMm: sheet.marginMm,
          gapMm: sheet.gapMm,
          obstacles: buildLockedPlacementObstacles(sheet),
        },
        effort,
      );
      activeScaleHandle = handle;

      try {
        const { result, scaleFactor } = await handle.promise;
        if (activeScaleHandle?.requestId === handle.requestId) {
          activeScaleHandle = null;
        }

        const placementMeta = new Map(unlocked.map((p) => [p.id, p]));
        const nextUnlocked: SheetStickerPlacement[] = [];
        for (const packed of result.placements) {
          const orig = placementMeta.get(packed.id);
          if (!orig) continue;
          nextUnlocked.push({
            ...orig,
            xMm: packed.xMm,
            yMm: packed.yMm,
            widthMm: packed.widthMm,
            heightMm: packed.heightMm,
            rotationDeg: packed.rotationDeg,
          });
        }
        const nextPlacements = [...locked, ...nextUnlocked];

        set((curr) => ({
          isPacking: false,
          packProgress: null,
          project: {
            ...mapActiveSheet(curr.project, (s) => ({
              ...s,
              placements: nextPlacements,
            })),
            packStats: {
              paperUsedPct: result.paperUsedPct,
              paperSavedPct: result.paperSavedPct,
            },
            updatedAt: Date.now(),
          },
        }));
        autosaveController.schedule();
        options?.onRepacked?.();
        return scaleFactor;
      } catch (err) {
        if (activeScaleHandle?.requestId === handle.requestId) {
          activeScaleHandle = null;
        }
        if (!(err instanceof PackCancelledError)) {
          console.error('Scale all failed:', err);
        }
        set({ isPacking: false, packProgress: null });
        return 1;
      }
    },

    autoArrange: async (options) => {
      return get().rearrangeEverything(options);
    },

    rearrangeEverything: async (options) => {
      ++autoFitGeneration;
      cancelActiveScaleJob();

      const state = get();
      const allPlacements = state.project.sheets.flatMap((s) => s.placements);
      if (allPlacements.length === 0) return false;

      const templateSheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!templateSheet) return false;

      if (activePackHandle) {
        activePackHandle.cancel();
        activePackHandle = null;
      }

      const page = getPageDimensionsMm(templateSheet.paperSize, templateSheet.orientation);
      const isSingleSheetProject = state.project.sheets.length <= 1;
      const lockedOnTemplate = isSingleSheetProject
        ? templateSheet.placements.filter((p) => p.locked)
        : [];
      const packSourcePlacements = isSingleSheetProject
        ? templateSheet.placements.filter((p) => !p.locked)
        : allPlacements;

      if (packSourcePlacements.length === 0) {
        return true;
      }

      const placementMeta = new Map<string, SheetStickerPlacement>(
        packSourcePlacements.map((p) => [p.id, p]),
      );

      set({ isPacking: true, packProgress: 5 });

      const masks = await collectMasksForInboxIds(
        packSourcePlacements.map((p) => p.inboxId),
        state.inboxItems,
        state.stickers,
      );
      const stickerMap = new Map(state.stickers.map((s) => [s.inboxId, s]));
      const inboxMap = new Map(state.inboxItems.map((i) => [i.id, i]));

      const items: ContourPackItemInput[] = packSourcePlacements.map((p) => ({
        id: p.id,
        inboxId: p.inboxId,
        widthMm: p.widthMm,
        heightMm: p.heightMm,
        currentRotationDeg: p.rotationDeg,
        lockOrientation: p.lockOrientation,
        whiteBorderMm:
          p.whiteBorderMm ??
          resolveDefaultWhiteBorderMm(inboxMap.get(p.inboxId), stickerMap.get(p.inboxId)),
        contourMask: masks.get(p.inboxId),
      }));

      const effort: PackEffortLevel = state.project.packEffort ?? 'balanced';
      const singleSheetObstacles = buildLockedPlacementObstacles(templateSheet);

      const handle = startPackInWorker(
        items,
        isSingleSheetProject
          ? {
              pageWidthMm: page.widthMm,
              pageHeightMm: page.heightMm,
              marginMm: templateSheet.marginMm,
              gapMm: templateSheet.gapMm,
              obstacles: singleSheetObstacles,
            }
          : {
              pageWidthMm: page.widthMm,
              pageHeightMm: page.heightMm,
              marginMm: templateSheet.marginMm,
              gapMm: templateSheet.gapMm,
              obstaclesByPageIndex: sheetObstaclesByPage(state.project.sheets),
            },
        {
          effort,
          priorityIds: state.userEnlargedIds,
          onProgress: (pct) => {
            if (activePackHandle?.requestId === handle.requestId) {
              set({ packProgress: pct });
            }
          },
        },
      );
      activePackHandle = handle;

      try {
        let result = await handle.promise;
        if (activePackHandle?.requestId === handle.requestId) {
          activePackHandle = null;
        }
        set({ sheetOverflowReport: null });

        const existingSheets = get().project.sheets;
        if (result.pageCount > existingSheets.length) {
          const shrunkHandle = startScaleToFillInWorker(
            items,
            {
              pageWidthMm: page.widthMm,
              pageHeightMm: page.heightMm,
              marginMm: templateSheet.marginMm,
              gapMm: templateSheet.gapMm,
              obstacles: singleSheetObstacles,
            },
            effort,
            { maxScale: 1 },
          );
          activeScaleHandle = shrunkHandle;
          try {
            const shrunk = await shrunkHandle.promise;
            result = shrunk.result;
          } finally {
            if (activeScaleHandle?.requestId === shrunkHandle.requestId) {
              activeScaleHandle = null;
            }
          }
        }

        const prefix = options?.sheetPrefix ?? 'Sheet';
        const grouped: SheetStickerPlacement[][] = Array.from(
          { length: Math.max(1, result.pageCount) },
          () => [],
        );

        for (const packed of result.placements) {
          const orig = placementMeta.get(packed.id);
          if (!orig) continue;
          const bucketIdx = Math.min(grouped.length - 1, Math.max(0, packed.pageIndex));
          grouped[bucketIdx].push({
            ...orig,
            xMm: packed.xMm,
            yMm: packed.yMm,
            widthMm: packed.widthMm,
            heightMm: packed.heightMm,
            rotationDeg: packed.rotationDeg,
          });
        }

        const nextSheets: SheetPageRecord[] =
          isSingleSheetProject && grouped.length === 1
            ? [
                {
                  ...templateSheet,
                  placements: [...lockedOnTemplate, ...grouped[0]],
                },
              ]
            : grouped.map((placements, idx) => {
                const existing = existingSheets[idx];
                return {
                  id: existing?.id ?? createId('sheet'),
                  name: existing?.name ?? `${prefix} ${idx + 1}`,
                  paperSize: templateSheet.paperSize,
                  orientation: templateSheet.orientation,
                  marginMm: templateSheet.marginMm,
                  gapMm: templateSheet.gapMm,
                  cutGuides: existing?.cutGuides ?? templateSheet.cutGuides ?? true,
                  usedAreas: existing?.usedAreas ?? [],
                  placements: idx === 0 && isSingleSheetProject
                    ? [...lockedOnTemplate, ...placements]
                    : placements,
                };
              });

        set((curr) => {
          const selectedId = curr.selectedPlacementId;
          const sheetWithSelected = selectedId
            ? nextSheets.find((s) => s.placements.some((p) => p.id === selectedId))
            : undefined;
          const nextActiveSheetId =
            sheetWithSelected?.id ??
            (nextSheets.some((s) => s.id === curr.project.activeSheetId)
              ? curr.project.activeSheetId
              : nextSheets[0].id);

          return {
            isPacking: false,
            packProgress: null,
            project: {
              ...curr.project,
              activeSheetId: nextActiveSheetId,
              sheets: nextSheets,
              packStats: {
                paperUsedPct: result.paperUsedPct,
                paperSavedPct: result.paperSavedPct,
              },
              updatedAt: Date.now(),
            },
          };
        });
        autosaveController.schedule();
        return true;
      } catch (err) {
        if (activePackHandle?.requestId === handle.requestId) {
          activePackHandle = null;
        }
        if (err instanceof PackCancelledError) {
          set({ isPacking: false, packProgress: null });
          return false;
        }
        console.error('Packing failed:', err);
        set({ isPacking: false, packProgress: null });
        return false;
      }
    },

    fitOrRepackAfterEnlarge: async (placementId, options) => {
      const state = get();
      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!sheet) return 'in_place';

      const target = sheet.placements.find((p) => p.id === placementId);
      if (!target || target.locked) return 'in_place';

      // Remember this placement as explicitly enlarged by user so auto-arrange keeps it prioritized at exact size
      if (!state.userEnlargedIds.includes(placementId)) {
        set((curr) => ({
          userEnlargedIds: curr.userEnlargedIds.includes(placementId)
            ? curr.userEnlargedIds
            : [...curr.userEnlargedIds, placementId],
        }));
      }

      const others = sheet.placements.filter((p) => p.id !== placementId);
      const page = getPageDimensionsMm(sheet.paperSize, sheet.orientation);

      const masks = await collectMasksForInboxIds(
        sheet.placements.map((p) => p.inboxId),
        state.inboxItems,
        state.stickers,
      );
      const contourCols = computeContourCollisions(
        sheet.placements,
        masks,
        page.widthMm,
        page.heightMm,
        sheet.marginMm,
        0.5,
        sheet.usedAreas ?? [],
      );
      const targetCol = contourCols[placementId];
      const occupiedOthers: readonly RectMm[] = [
        ...others,
        ...usedAreasToRects(sheet.usedAreas),
      ];
      const fitsInPlace = targetCol
        ? !targetCol.overlapping && !targetCol.outOfMargin
        : doesPlacementFitCleanly(
            target,
            occupiedOthers,
            page.widthMm,
            page.heightMm,
            sheet.marginMm,
            sheet.gapMm,
          );

      if (fitsInPlace) {
        if (state.sheetOverflowReport?.placementId === placementId) {
          set({ sheetOverflowReport: null });
        }
        return 'in_place';
      }

      if (state.project.stableMode) {
        const cleanSpot = tryFindFreePlacementMm(
          occupiedOthers,
          target.widthMm,
          target.heightMm,
          target.rotationDeg,
          !target.lockOrientation,
          page.widthMm,
          page.heightMm,
          sheet.marginMm,
          sheet.gapMm,
        );

        if (cleanSpot) {
          set((curr) => ({
            sheetOverflowReport: null,
            project: {
              ...mapActiveSheet(curr.project, (s) => ({
                ...s,
                placements: s.placements.map((p) =>
                  p.id === placementId
                    ? {
                        ...p,
                        xMm: cleanSpot.xMm,
                        yMm: cleanSpot.yMm,
                        rotationDeg: cleanSpot.rotationDeg,
                      }
                    : p,
                ),
              })),
              packStats: undefined,
            },
          }));
          autosaveController.schedule();
          return 'moved_self';
        }
      }

      // Priority contour pack ONLY on the active sheet, strictly preserving the enlarged sticker's size!
      const inboxMap = new Map(state.inboxItems.map((i) => [i.id, i]));
      const stickerMap = new Map(state.stickers.map((s) => [s.inboxId, s]));
      const items: ContourPackItemInput[] = sheet.placements.map((p) => ({
        id: p.id,
        inboxId: p.inboxId,
        widthMm: p.widthMm,
        heightMm: p.heightMm,
        currentRotationDeg: p.rotationDeg,
        lockOrientation: p.lockOrientation,
        whiteBorderMm:
          p.whiteBorderMm ??
          resolveDefaultWhiteBorderMm(inboxMap.get(p.inboxId), stickerMap.get(p.inboxId)),
        contourMask: masks.get(p.inboxId),
      }));

      set({ isPacking: true, packProgress: 20 });
      try {
        const effort: PackEffortLevel = state.project.packEffort ?? 'balanced';
        const plan = await planSheetWithPriorityStickerAsync(
          items,
          placementId,
          {
            pageWidthMm: page.widthMm,
            pageHeightMm: page.heightMm,
            marginMm: sheet.marginMm,
            gapMm: sheet.gapMm,
            obstacles: sheet.usedAreas,
          },
          effort,
        );

        if (plan.fitsOnOnePage) {
          const packedMap = new Map(plan.result.placements.map((p) => [p.id, p]));
          set((curr) => ({
            isPacking: false,
            packProgress: null,
            sheetOverflowReport: null,
            project: {
              ...mapActiveSheet(curr.project, (s) => ({
                ...s,
                placements: s.placements.map((orig) => {
                  const packed = packedMap.get(orig.id);
                  if (!packed) return orig;
                  return {
                    ...orig,
                    xMm: packed.xMm,
                    yMm: packed.yMm,
                    widthMm: orig.id === placementId ? orig.widthMm : packed.widthMm,
                    heightMm: orig.id === placementId ? orig.heightMm : packed.heightMm,
                    rotationDeg: packed.rotationDeg,
                  };
                }),
              })),
              packStats: {
                paperUsedPct: plan.result.paperUsedPct,
                paperSavedPct: plan.result.paperSavedPct,
              },
              updatedAt: Date.now(),
            },
          }));
          autosaveController.schedule();
          options?.onRepacked?.();
          return 'repacked';
        }

        // Cannot fit ALL stickers on 1 sheet with the enlarged sticker at requested size:
        // NEVER silently shrink or split away! Keep all stickers on active sheet (placing Page-0 items cleanly)
        // and surface exact required vs max-fit dimensions via SheetOverflowReport.
        const pageZeroMap = new Map(
          plan.result.placements.filter((p) => p.pageIndex === 0).map((p) => [p.id, p]),
        );
        const overflowFallbackMap = new Map(plan.result.placements.map((p) => [p.id, p]));
        const inboxName = inboxMap.get(target.inboxId)?.name ?? 'Sticker';

        set((curr) => ({
          isPacking: false,
          packProgress: null,
          sheetOverflowReport: plan.overflowReport
            ? {
                sheetId: sheet.id,
                placementId,
                stickerName: inboxName,
                requestedWidthMm: plan.overflowReport.requestedWidthMm,
                requestedHeightMm: plan.overflowReport.requestedHeightMm,
                maxFitWidthMm: plan.overflowReport.maxFitWidthMm,
                maxFitHeightMm: plan.overflowReport.maxFitHeightMm,
                maxPageWidthMm: plan.overflowReport.maxPageWidthMm,
                maxPageHeightMm: plan.overflowReport.maxPageHeightMm,
                fitsSingleSheetWithRemoval: plan.overflowReport.fitsSingleSheetWithRemoval,
                smallestRemovalIds: plan.overflowReport.smallestRemovalIds,
                overflowCount: plan.overflowReport.overflowCount,
                multiPagePreview: plan.result,
              }
            : null,
          project: {
            ...mapActiveSheet(curr.project, (s) => ({
              ...s,
              placements: s.placements.map((orig) => {
                const p0 = pageZeroMap.get(orig.id) ?? overflowFallbackMap.get(orig.id);
                if (!p0) return orig;
                return {
                  ...orig,
                  xMm: p0.xMm,
                  yMm: p0.yMm,
                  widthMm: orig.widthMm,
                  heightMm: orig.heightMm,
                  rotationDeg: p0.rotationDeg,
                };
              }),
            })),
            updatedAt: Date.now(),
          },
        }));
        autosaveController.schedule();
        return 'overflow';
      } catch (err) {
        console.error('Priority enlarge fit failed:', err);
        set({ isPacking: false, packProgress: null });
        return 'in_place';
      }
    },

    clearOverflowReport: () => {
      set({ sheetOverflowReport: null });
    },

    applyOverflowFitSize: async (options) => {
      const report = get().sheetOverflowReport;
      if (!report) return;
      get().updatePlacement(report.placementId, {
        widthMm: report.maxFitWidthMm,
        heightMm: report.maxFitHeightMm,
      });
      set({ sheetOverflowReport: null });
      await get().fitOrRepackAfterEnlarge(report.placementId, options);
    },

    moveOverflowToNextSheet: (options) => {
      const state = get();
      const report = state.sheetOverflowReport;
      if (!report) return;
      const sourceSheet = state.project.sheets.find((s) => s.id === report.sheetId);
      if (!sourceSheet) {
        set({ sheetOverflowReport: null });
        return;
      }

      const prefix = options?.sheetPrefix ?? 'Sheet';
      const meta = new Map(sourceSheet.placements.map((p) => [p.id, p]));
      const buckets: SheetStickerPlacement[][] = Array.from(
        { length: Math.max(1, report.multiPagePreview.pageCount) },
        () => [],
      );
      for (const packed of report.multiPagePreview.placements) {
        const orig = meta.get(packed.id);
        if (!orig) continue;
        const targetBucket = buckets[packed.pageIndex] ?? buckets[0];
        targetBucket.push({
          ...orig,
          xMm: packed.xMm,
          yMm: packed.yMm,
          widthMm: packed.widthMm,
          heightMm: packed.heightMm,
          rotationDeg: packed.rotationDeg,
        });
      }

      const page0Placements = buckets[0] ?? [];
      const extraBuckets = buckets.slice(1).filter((b) => b.length > 0);
      const nextSheets: SheetPageRecord[] = [];
      for (const sh of state.project.sheets) {
        if (sh.id === sourceSheet.id) {
          nextSheets.push({ ...sh, placements: page0Placements });
          extraBuckets.forEach((b, idx) => {
            nextSheets.push({
              id: createId('sheet'),
              name: `${prefix} ${state.project.sheets.length + idx + 1}`,
              paperSize: sourceSheet.paperSize,
              orientation: sourceSheet.orientation,
              marginMm: sourceSheet.marginMm,
              gapMm: sourceSheet.gapMm,
              cutGuides: sourceSheet.cutGuides ?? true,
              usedAreas: [],
              placements: b,
            });
          });
        } else {
          nextSheets.push(sh);
        }
      }

      set((curr) => ({
        sheetOverflowReport: null,
        selectedPlacementId: report.placementId,
        selectedPlacementIds: [report.placementId],
        project: {
          ...curr.project,
          activeSheetId: sourceSheet.id,
          sheets: nextSheets,
          packStats: {
            paperUsedPct: report.multiPagePreview.paperUsedPct,
            paperSavedPct: report.multiPagePreview.paperSavedPct,
          },
          updatedAt: Date.now(),
        },
      }));
      autosaveController.schedule();
    },

    removeSmallestToFit: async (options) => {
      const report = get().sheetOverflowReport;
      if (!report || report.smallestRemovalIds.length === 0) return;
      const dropSet = new Set(report.smallestRemovalIds);
      set((curr) => ({
        sheetOverflowReport: null,
        selectedPlacementId: report.placementId,
        selectedPlacementIds: [report.placementId],
        project: {
          ...mapActiveSheet(curr.project, (s) => ({
            ...s,
            placements: s.placements.filter((p) => !dropSet.has(p.id)),
          })),
          packStats: undefined,
          updatedAt: Date.now(),
        },
      }));
      autosaveController.schedule();
      await get().fitOrRepackAfterEnlarge(report.placementId, options);
    },

    applyPrecisionCutoutResult: async ({
      inboxId,
      cutoutBlob,
      thumbnailBlob,
      width,
      height,
      cropRect,
    }) => {
      const state = get();
      const inbox = state.inboxItems.find((i) => i.id === inboxId);
      if (!inbox) return;

      const existingSticker = state.stickers.find((s) => s.inboxId === inboxId);
      const targetWidth = Math.max(1, width || inbox.width || 100);
      const targetHeight = Math.max(1, height || inbox.height || 100);
      const sizeMm = computeDefaultStickerSizeMm(targetWidth, targetHeight, 48);
      const now = Date.now();

      const stickerRecord: StickerRecord = {
        id: existingSticker?.id ?? createId('sticker'),
        projectId: inbox.projectId,
        inboxId: inbox.id,
        name: inbox.name,
        cutoutBlob,
        rawCutoutBlob: cutoutBlob,
        thumbnailBlob,
        pixelWidth: targetWidth,
        pixelHeight: targetHeight,
        cropRect,
        widthMm: sizeMm.widthMm,
        heightMm: sizeMm.heightMm,
        whiteBorderMm:
          existingSticker?.whiteBorderMm ??
          inbox.whiteBorderMm ??
          DEFAULT_CUTOUT_WHITE_BORDER_MM,
        shapeMask: 'none',
        updatedAt: now,
      };

      const updatedInbox: InboxRecord = {
        ...inbox,
        state: 'cutout_done',
        shapeMask: 'none',
        updatedAt: now,
      };

      invalidateStickerRenderCaches();
      await Promise.all([
        putSticker(stickerRecord).catch(() => undefined),
        putInboxItem(updatedInbox).catch(() => undefined),
      ]);

      const affectedSheetIds: string[] = [];
      set((curr) => {
        const nextSheets = curr.project.sheets.map((sheet) => {
          if (!sheet.placements.some((p) => p.inboxId === inboxId)) return sheet;
          affectedSheetIds.push(sheet.id);
          return {
            ...sheet,
            placements: sheet.placements.map((p) => {
              if (p.inboxId !== inboxId || p.locked) return p;
              const refEdge = Math.max(p.widthMm, p.heightMm);
              const nextDims = computeDefaultStickerSizeMm(targetWidth, targetHeight, refEdge);
              return {
                ...p,
                widthMm: nextDims.widthMm,
                heightMm: nextDims.heightMm,
              };
            }),
          };
        });
        return {
          inboxItems: curr.inboxItems.map((entry) =>
            entry.id === inboxId ? updatedInbox : entry,
          ),
          stickers: curr.stickers.some((s) => s.inboxId === inboxId)
            ? curr.stickers.map((s) => (s.inboxId === inboxId ? stickerRecord : s))
            : [...curr.stickers, stickerRecord],
          project: {
            ...curr.project,
            sheets: nextSheets,
            packStats: affectedSheetIds.length > 0 ? undefined : curr.project.packStats,
            updatedAt: now,
          },
        };
      });
      autosaveController.schedule();

      for (const sid of affectedSheetIds) {
        void get().fitSheetPlacementsToMaxFill({ sheetId: sid });
      }
    },

    applyShapeMaskToInbox: async (inboxId, shapeMask) => {
      const state = get();
      const inbox = state.inboxItems.find((i) => i.id === inboxId);
      if (!inbox || inbox.state === 'processing' || inbox.state === 'error') return;

      const existingSticker = state.stickers.find((s) => s.inboxId === inboxId);
      const baseBlob =
        existingSticker?.rawCutoutBlob ??
        existingSticker?.cutoutBlob ??
        inbox.orientedBlob ??
        inbox.originalBlob;

      const maskedResult = await applyShapeMaskAndTrimBlob(baseBlob, shapeMask);
      const thumbBlob = await createThumbFromBlob(maskedResult.blob);
      const now = Date.now();
      const targetWidth = Math.max(1, maskedResult.width || inbox.width || 100);
      const targetHeight = Math.max(1, maskedResult.height || inbox.height || 100);
      const sizeMm = computeDefaultStickerSizeMm(targetWidth, targetHeight, 48);

      const stickerRecord: StickerRecord = {
        id: existingSticker?.id ?? createId('sticker'),
        projectId: inbox.projectId,
        inboxId: inbox.id,
        name: inbox.name,
        cutoutBlob: maskedResult.blob,
        rawCutoutBlob: existingSticker?.rawCutoutBlob ?? baseBlob,
        thumbnailBlob: thumbBlob,
        pixelWidth: targetWidth,
        pixelHeight: targetHeight,
        cropRect: shapeMask === 'none' ? existingSticker?.cropRect : undefined,
        widthMm: sizeMm.widthMm,
        heightMm: sizeMm.heightMm,
        whiteBorderMm:
          existingSticker?.whiteBorderMm ??
          inbox.whiteBorderMm ??
          DEFAULT_CUTOUT_WHITE_BORDER_MM,
        shapeMask,
        updatedAt: now,
      };

      const updatedInbox: InboxRecord = {
        ...inbox,
        state: 'cutout_done',
        shapeMask,
        updatedAt: now,
      };

      invalidateStickerRenderCaches();
      await Promise.all([
        putSticker(stickerRecord).catch(() => undefined),
        putInboxItem(updatedInbox).catch(() => undefined),
      ]);

      const affectedSheetIds: string[] = [];
      set((curr) => {
        const nextSheets = curr.project.sheets.map((sheet) => {
          if (!sheet.placements.some((p) => p.inboxId === inboxId)) return sheet;
          affectedSheetIds.push(sheet.id);
          return {
            ...sheet,
            placements: sheet.placements.map((p) => {
              if (p.inboxId !== inboxId || p.locked) return p;
              const refEdge = Math.max(p.widthMm, p.heightMm);
              const nextDims = computeDefaultStickerSizeMm(targetWidth, targetHeight, refEdge);
              return {
                ...p,
                widthMm: nextDims.widthMm,
                heightMm: nextDims.heightMm,
              };
            }),
          };
        });
        return {
          inboxItems: curr.inboxItems.map((entry) =>
            entry.id === inboxId ? updatedInbox : entry,
          ),
          stickers: curr.stickers.some((s) => s.inboxId === inboxId)
            ? curr.stickers.map((s) => (s.inboxId === inboxId ? stickerRecord : s))
            : [...curr.stickers, stickerRecord],
          project: {
            ...curr.project,
            sheets: nextSheets,
            packStats: affectedSheetIds.length > 0 ? undefined : curr.project.packStats,
            updatedAt: now,
          },
        };
      });
      autosaveController.schedule();

      for (const sid of affectedSheetIds) {
        void get().fitSheetPlacementsToMaxFill({ sheetId: sid });
      }
    },

    addUsedArea: (rect) => {
      const area: UsedSheetAreaRect = {
        id: createId('used'),
        xMm: Math.round(rect.xMm * 10) / 10,
        yMm: Math.round(rect.yMm * 10) / 10,
        widthMm: Math.max(4, Math.round(rect.widthMm * 10) / 10),
        heightMm: Math.max(4, Math.round(rect.heightMm * 10) / 10),
      };
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            usedAreas: [...(sheet.usedAreas ?? []), area],
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    removeUsedArea: (areaId) => {
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            usedAreas: (sheet.usedAreas ?? []).filter((u) => u.id !== areaId),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    clearUsedAreas: () => {
      set((state) => ({
        project: {
          ...mapActiveSheet(state.project, (sheet) => ({
            ...sheet,
            usedAreas: [],
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    saveRemainingPaperPreset: (presetName) => {
      const state = get();
      const sheet =
        state.project.sheets.find((s) => s.id === state.project.activeSheetId) ??
        state.project.sheets[0];
      if (!sheet) return;
      const preset = buildLeftoverPresetFromSheet(sheet, presetName);
      set((curr) => ({
        project: {
          ...curr.project,
          leftoverPresets: [preset, ...(curr.project.leftoverPresets ?? [])].slice(0, 12),
          updatedAt: Date.now(),
        },
      }));
      autosaveController.schedule();
    },

    applyLeftoverPreset: (presetId) => {
      const state = get();
      const preset = (state.project.leftoverPresets ?? []).find((p) => p.id === presetId);
      if (!preset) return;
      set((curr) => ({
        project: {
          ...mapActiveSheet(curr.project, (sheet) => ({
            ...sheet,
            paperSize: preset.paperSize,
            orientation: preset.orientation,
            marginMm: preset.marginMm,
            usedAreas: preset.usedAreas.map((u) => ({ ...u, id: createId('used') })),
          })),
          packStats: undefined,
        },
      }));
      autosaveController.schedule();
    },

    deleteLeftoverPreset: (presetId) => {
      set((curr) => ({
        project: {
          ...curr.project,
          leftoverPresets: (curr.project.leftoverPresets ?? []).filter((p) => p.id !== presetId),
          updatedAt: Date.now(),
        },
      }));
      autosaveController.schedule();
    },

    addGeneratedLabels: async ({ assets, addToSheet, sheetPrefix }) => {
      if (assets.length === 0) return 0;
      if (!get().isHydrated) {
        await get().hydrate();
      }
      const now = Date.now();
      const projectId = get().project.id;
      const newInbox: InboxRecord[] = [];
      const newStickers: StickerRecord[] = [];

      for (let i = 0; i < assets.length; i += 1) {
        const asset = assets[i];
        const inboxId = createId('lbl');
        const safeName = `${asset.text.slice(0, 28)}.png`;

        newInbox.push({
          id: inboxId,
          projectId,
          name: safeName,
          mimeType: 'image/png',
          sizeBytes: asset.blob.size,
          originalBlob: asset.blob,
          orientedBlob: asset.blob,
          thumbnailBlob: asset.thumbnailBlob,
          width: asset.pixelWidth,
          height: asset.pixelHeight,
          exifOrientation: 1,
          state: 'cutout_done',
          whiteBorderMm: 0,
          shapeMask: 'none',
          createdAt: now + i,
          updatedAt: now + i,
        });

        newStickers.push({
          id: createId('sticker'),
          projectId,
          inboxId,
          name: safeName,
          cutoutBlob: asset.blob,
          rawCutoutBlob: asset.blob,
          thumbnailBlob: asset.thumbnailBlob,
          widthMm: asset.widthMm,
          heightMm: asset.heightMm,
          whiteBorderMm: 0,
          shapeMask: 'none',
          updatedAt: now + i,
        });
      }

      invalidateStickerRenderCaches();
      await Promise.all([
        ...newInbox.map((rec) => putInboxItem(rec).catch(() => undefined)),
        ...newStickers.map((stk) => putSticker(stk).catch(() => undefined)),
      ]);

      set((curr) => {
        if (!addToSheet) {
          return {
            inboxItems: [...curr.inboxItems, ...newInbox],
            stickers: [...curr.stickers, ...newStickers],
            selectedInboxId: newInbox[0]?.id ?? curr.selectedInboxId,
          };
        }

        const activeSheet =
          curr.project.sheets.find((s) => s.id === curr.project.activeSheetId) ??
          curr.project.sheets[0];
        if (!activeSheet) {
          return {
            inboxItems: [...curr.inboxItems, ...newInbox],
            stickers: [...curr.stickers, ...newStickers],
          };
        }
        const page = getPageDimensionsMm(activeSheet.paperSize, activeSheet.orientation);
        const working = [...activeSheet.placements];
        const obsRects = usedAreasToRects(activeSheet.usedAreas);
        let lastPlacementId = curr.selectedPlacementId;

        for (let i = 0; i < newStickers.length; i += 1) {
          const stk = newStickers[i];
          const occupied: readonly RectMm[] = [...working, ...obsRects];
          const cleanSpot = tryFindFreePlacementMm(
            occupied,
            stk.widthMm,
            stk.heightMm,
            0,
            true,
            page.widthMm,
            page.heightMm,
            activeSheet.marginMm,
            activeSheet.gapMm,
          );
          const pos =
            cleanSpot ??
            findNextFreePlacementMm(
              occupied,
              stk.widthMm,
              stk.heightMm,
              0,
              page.widthMm,
              page.heightMm,
              activeSheet.marginMm,
              activeSheet.gapMm,
            );
          const placement: SheetStickerPlacement = {
            id: createId('stk'),
            inboxId: stk.inboxId,
            xMm: pos.xMm,
            yMm: pos.yMm,
            widthMm: stk.widthMm,
            heightMm: stk.heightMm,
            rotationDeg: cleanSpot ? cleanSpot.rotationDeg : 0,
            locked: false,
            aspectLocked: true,
            lockOrientation: false,
            whiteBorderMm: 0,
          };
          working.push(placement);
          lastPlacementId = placement.id;
        }

        return {
          inboxItems: [...curr.inboxItems, ...newInbox],
          stickers: [...curr.stickers, ...newStickers],
          selectedInboxId: newInbox[0]?.id ?? curr.selectedInboxId,
          selectedPlacementId: lastPlacementId,
          selectedPlacementIds: lastPlacementId ? [lastPlacementId] : [],
          activeTab: 'sheet',
          project: {
            ...mapActiveSheet(curr.project, (s) => ({
              ...s,
              placements: working,
            })),
            packStats: undefined,
          },
        };
      });
      autosaveController.schedule();

      if (addToSheet) {
        await get().rearrangeEverything({ sheetPrefix });
      }
      return newInbox.length;
    },

    applyStarterTemplate: async ({ templateId, lang }) => {
      if (!get().isHydrated) {
        await get().hydrate();
      }
      const projectId = get().project.id;
      const built = await buildStarterTemplateWorkspace({
        templateId,
        projectId,
        lang,
      });

      const curr = get();
      const updatedProject: ProjectRecord = {
        ...curr.project,
        activeTab: 'sheet',
        activeSheetId: built.sheet.id,
        sheets: [built.sheet],
        activeInboxId: built.inboxItems[0]?.id ?? null,
        packStats: undefined,
        updatedAt: Date.now(),
      };
      const mergedInbox = [...curr.inboxItems, ...built.inboxItems];
      const mergedStickers = [...curr.stickers, ...built.stickers];

      invalidateStickerRenderCaches();
      await replaceProjectSnapshot({
        project: updatedProject,
        inboxItems: mergedInbox,
        stickers: mergedStickers,
      }).catch(() => undefined);

      const firstBuiltId = built.sheet.placements[0]?.id ?? null;
      set({
        project: updatedProject,
        inboxItems: mergedInbox,
        stickers: mergedStickers,
        selectedInboxId: built.inboxItems[0]?.id ?? null,
        selectedPlacementId: firstBuiltId,
        selectedPlacementIds: firstBuiltId ? [firstBuiltId] : [],
        activeTab: 'sheet',
      });
    },

    exportBackupZip: async () => {
      await get().flushAutosave();
      const state = get();
      const blob = await createWorkspaceBackupZipBlob({
        project: state.project,
        inboxItems: state.inboxItems,
        stickers: state.stickers,
      });
      const stamp = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(blob, `stikers-backup-${stamp}.zip`);
    },

    importBackupZip: async (file) => {
      const restored = await restoreWorkspaceFromBackupZip(file);
      const savedProject = await replaceProjectSnapshot({
        project: restored.project,
        inboxItems: restored.inboxItems,
        stickers: restored.stickers,
      });
      const activeSheet =
        savedProject.sheets.find((s) => s.id === savedProject.activeSheetId) ??
        savedProject.sheets[0];
      const firstRestoredId = activeSheet?.placements[0]?.id ?? null;

      invalidateStickerRenderCaches();
      set({
        project: savedProject,
        inboxItems: restored.inboxItems,
        stickers: restored.stickers,
        cutoutJobs: {},
        selectedInboxId:
          savedProject.activeInboxId &&
          restored.inboxItems.some((i) => i.id === savedProject.activeInboxId)
            ? savedProject.activeInboxId
            : restored.inboxItems[0]?.id ?? null,
        selectedPlacementId: firstRestoredId,
        selectedPlacementIds: firstRestoredId ? [firstRestoredId] : [],
        activeTab: savedProject.activeTab,
        isPacking: false,
        packProgress: null,
      });
    },
  };
});

