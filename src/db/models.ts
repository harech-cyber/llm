import type { StudioTab } from '../i18n/types';
import type { PackEffortLevel } from '../utils/contourPacker';
import type { ExifOrientation } from '../utils/exif';
import {
  DEFAULT_GAP_MM,
  DEFAULT_MARGIN_MM,
  type PageOrientation,
  type PaperSizeId,
} from '../utils/sheetGeometry';

export type InboxItemState = 'processing' | 'ready' | 'cutout_done' | 'error';

export type CutoutShapeMaskId = 'none' | 'circle' | 'rounded-square' | 'heart' | 'star';

export interface UsedSheetAreaRect {
  readonly id: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

export interface LeftoverPaperPreset {
  readonly id: string;
  readonly name: string;
  readonly paperSize: PaperSizeId;
  readonly orientation: PageOrientation;
  readonly marginMm: number;
  readonly usedAreas: readonly UsedSheetAreaRect[];
  readonly createdAt: number;
}

export interface InboxRecord {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly originalBlob: Blob;
  readonly orientedBlob: Blob | null;
  readonly thumbnailBlob: Blob | null;
  readonly width: number;
  readonly height: number;
  readonly exifOrientation: ExifOrientation;
  readonly state: InboxItemState;
  readonly whiteBorderMm?: number;
  readonly shapeMask?: CutoutShapeMaskId;
  readonly errorMessage?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CutoutCropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
}

export interface StickerRecord {
  readonly id: string;
  readonly projectId: string;
  readonly inboxId: string;
  readonly name: string;
  readonly cutoutBlob: Blob;
  readonly rawCutoutBlob?: Blob;
  readonly thumbnailBlob: Blob;
  readonly pixelWidth?: number;
  readonly pixelHeight?: number;
  readonly cropRect?: CutoutCropRect;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly whiteBorderMm?: number;
  readonly shapeMask?: CutoutShapeMaskId;
  readonly updatedAt: number;
}

export interface SheetStickerPlacement {
  readonly id: string;
  readonly inboxId: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly rotationDeg: number;
  readonly locked: boolean;
  readonly aspectLocked: boolean;
  readonly lockOrientation: boolean;
  readonly whiteBorderMm?: number;
}

export interface SheetPageRecord {
  readonly id: string;
  readonly name: string;
  readonly paperSize: PaperSizeId;
  readonly orientation: PageOrientation;
  readonly marginMm: number;
  readonly gapMm: number;
  readonly cutGuides?: boolean;
  readonly usedAreas?: readonly UsedSheetAreaRect[];
  readonly placements: readonly SheetStickerPlacement[];
}

export interface SheetSettingsSnapshot {
  readonly paperFormat: PaperSizeId;
  readonly pageWidthMm: number;
  readonly pageHeightMm: number;
  readonly marginMm: number;
  readonly gapMm: number;
}

export interface PackStatsSnapshot {
  readonly paperUsedPct: number;
  readonly paperSavedPct: number;
}

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly activeInboxId: string | null;
  readonly activeTab: StudioTab;
  readonly activeSheetId: string;
  readonly sheets: readonly SheetPageRecord[];
  readonly leftoverPresets?: readonly LeftoverPaperPreset[];
  readonly sheetSettings: SheetSettingsSnapshot;
  readonly stableMode: boolean;
  readonly packEffort?: PackEffortLevel;
  readonly packStats?: PackStatsSnapshot;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SettingRecord {
  readonly key: string;
  readonly value: string | number | boolean | null;
  readonly updatedAt: number;
}

export const DEFAULT_PROJECT_ID = 'default-project';
export const DEFAULT_SHEET_ID = 'sheet-1';

export function createDefaultSheet(
  id: string = DEFAULT_SHEET_ID,
  name: string = 'Sheet 1',
  paperSize: PaperSizeId = 'A4',
  orientation: PageOrientation = 'portrait',
  marginMm: number = DEFAULT_MARGIN_MM,
  gapMm: number = DEFAULT_GAP_MM,
  cutGuides: boolean = true,
  usedAreas: readonly UsedSheetAreaRect[] = [],
): SheetPageRecord {
  return {
    id,
    name,
    paperSize,
    orientation,
    marginMm,
    gapMm,
    cutGuides,
    usedAreas: [...usedAreas],
    placements: [],
  };
}

export function createDefaultProject(now: number = Date.now()): ProjectRecord {
  const firstSheet = createDefaultSheet();
  return {
    id: DEFAULT_PROJECT_ID,
    name: 'stikers',
    activeInboxId: null,
    activeTab: 'cutout',
    activeSheetId: firstSheet.id,
    sheets: [firstSheet],
    leftoverPresets: [],
    sheetSettings: {
      paperFormat: 'A4',
      pageWidthMm: 210,
      pageHeightMm: 297,
      marginMm: DEFAULT_MARGIN_MM,
      gapMm: DEFAULT_GAP_MM,
    },
    stableMode: true,
    packEffort: 'balanced',
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeUsedArea(raw: Partial<UsedSheetAreaRect>): UsedSheetAreaRect | null {
  if (
    typeof raw.xMm !== 'number' ||
    typeof raw.yMm !== 'number' ||
    typeof raw.widthMm !== 'number' ||
    typeof raw.heightMm !== 'number'
  ) {
    return null;
  }
  const w = Math.max(1, Math.round(raw.widthMm * 10) / 10);
  const h = Math.max(1, Math.round(raw.heightMm * 10) / 10);
  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : `used-${Math.random().toString(36).slice(2, 8)}`,
    xMm: Math.round(raw.xMm * 10) / 10,
    yMm: Math.round(raw.yMm * 10) / 10,
    widthMm: w,
    heightMm: h,
  };
}

export function normalizeProjectRecord(raw: Partial<ProjectRecord> & { readonly id?: string }): ProjectRecord {
  const fallback = createDefaultProject();
  const rawSheets =
    Array.isArray(raw.sheets) && raw.sheets.length > 0
      ? raw.sheets
      : [
          createDefaultSheet(
            DEFAULT_SHEET_ID,
            'Sheet 1',
            raw.sheetSettings?.paperFormat ?? 'A4',
            'portrait',
            DEFAULT_MARGIN_MM,
            raw.sheetSettings?.gapMm ?? DEFAULT_GAP_MM,
          ),
        ];

  const sheets: SheetPageRecord[] = rawSheets.map((s: SheetPageRecord) => ({
    ...s,
    cutGuides: s.cutGuides !== undefined ? Boolean(s.cutGuides) : true,
    usedAreas: Array.isArray(s.usedAreas)
      ? s.usedAreas
          .map((u) => normalizeUsedArea(u))
          .filter((u): u is UsedSheetAreaRect => u !== null)
      : [],
    placements: Array.isArray(s.placements)
      ? s.placements.map((p: SheetStickerPlacement) => ({
          ...p,
          lockOrientation: Boolean((p as Partial<SheetStickerPlacement>).lockOrientation),
        }))
      : [],
  }));

  const leftoverPresets: LeftoverPaperPreset[] = Array.isArray(raw.leftoverPresets)
    ? raw.leftoverPresets
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .map((p) => ({
          id: p.id,
          name: p.name,
          paperSize: p.paperSize ?? 'A4',
          orientation: p.orientation ?? 'portrait',
          marginMm: typeof p.marginMm === 'number' ? p.marginMm : DEFAULT_MARGIN_MM,
          usedAreas: Array.isArray(p.usedAreas)
            ? p.usedAreas
                .map((u: Partial<UsedSheetAreaRect>) => normalizeUsedArea(u))
                .filter((u: UsedSheetAreaRect | null): u is UsedSheetAreaRect => u !== null)
            : [],
          createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
        }))
    : [];

  const activeSheetId =
    raw.activeSheetId && sheets.some((s) => s.id === raw.activeSheetId)
      ? raw.activeSheetId
      : sheets[0].id;

  const packEffort: PackEffortLevel =
    raw.packEffort === 'instant' || raw.packEffort === 'balanced' || raw.packEffort === 'maximum'
      ? raw.packEffort
      : 'balanced';

  return {
    ...fallback,
    ...raw,
    id: raw.id ?? fallback.id,
    stableMode: raw.stableMode !== undefined ? Boolean(raw.stableMode) : true,
    packEffort,
    sheets,
    leftoverPresets,
    activeSheetId,
  };
}

export function resolveNextSelectionAfterRemoval(
  items: readonly { readonly id: string }[],
  removedId: string,
  currentSelectedId: string | null,
): string | null {
  const remaining = items.filter((item) => item.id !== removedId);
  if (remaining.length === 0) return null;
  if (currentSelectedId && currentSelectedId !== removedId) {
    return currentSelectedId;
  }
  const removedIndex = items.findIndex((item) => item.id === removedId);
  const fallbackIndex = Math.min(Math.max(removedIndex, 0), remaining.length - 1);
  return remaining[fallbackIndex]?.id ?? null;
}

export interface DebouncedController {
  readonly schedule: () => void;
  readonly flush: () => Promise<void>;
  readonly cancel: () => void;
}

export function createDebouncedTask(
  task: () => Promise<void> | void,
  delayMs: number = 450,
): DebouncedController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    dirty = false;
  };

  const flush = async () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty) return;
    dirty = false;
    await task();
  };

  const schedule = () => {
    dirty = true;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (dirty) {
        dirty = false;
        void task();
      }
    }, delayMs);
  };

  return { schedule, flush, cancel };
}
