import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Circle, Heart, Square, Star, Zap } from 'lucide-react';
import { BlobImage } from '../components/BlobImage';
import { BrandLogo } from '../components/BrandLogo';
import { CutoutLabModal } from '../components/CutoutLabModal';
import { ExportModal } from '../components/ExportModal';
import { ImageStrip } from '../components/ImageStrip';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { MyStickersDrawer } from '../components/MyStickersDrawer';
import { SettingsModal } from '../components/SettingsModal';
import { SheetCanvas } from '../components/SheetCanvas';
import { StudioDock } from '../components/StudioDock';
import { TemplatesModal } from '../components/TemplatesModal';
import { TextLabelsModal } from '../components/TextLabelsModal';
import { ThemeToggle } from '../components/ThemeToggle';
import { useToast } from '../components/ToastContext';
import {
  Button,
  EmptyState,
  IconBackup,
  IconClose,
  IconDownload,
  IconGallery,
  IconHome,
  IconLabels,
  IconLibrary,
  IconMenu,
  IconPack,
  IconPlus,
  IconProjects,
  IconRedo,
  IconScissors,
  IconSettings,
  IconSheet,
  IconTrash,
  IconUndo,
  IconUpload,
  IconWand,
  ModalShell,
  ProgressBar,
  SegmentedControl,
  Tooltip,
} from '../components/ui';
import type { CutoutShapeMaskId, SheetPageRecord } from '../db/models';
import { useI18n } from '../i18n/I18nContext';
import type { StudioTab } from '../i18n/types';
import { getUiCopy } from '../i18n/uiCopy';
import { useStudioStore } from '../store/studioStore';
import { warmBgRemovalInWorker, type CutoutRemovalMode } from '../utils/bgRemoveClient';
import type { ContourMaskInput, PackEffortLevel } from '../utils/contourPacker';
import { analyzeFreeSpaceChips, type FreeSpaceChipSuggestion } from '../utils/freeSpaceAnalyzer';
import { extractImageFilesFromClipboard } from '../utils/imageIngest';
import { computeLivePaperStats } from '../utils/packer';
import { getPageDimensionsMm } from '../utils/sheetGeometry';
import {
  extractContourMaskFromBlob,
  getBorderedStickerCanvas,
  getCachedContourMaskSync,
  resolveDefaultWhiteBorderMm,
  resolveStickerPixelDims,
  resolveStickerSourceBlob,
} from '../utils/stickerRenderCache';

const QUICK_BORDER_PRESETS_MM = [0, 2, 3, 5] as const;

function CutoutStageImage({
  inboxId,
  blob,
  alt,
  widthMm,
  heightMm,
  whiteBorderMm,
}: {
  readonly inboxId: string;
  readonly blob: Blob;
  readonly alt: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly whiteBorderMm: number;
}) {
  const [borderedDataUrl, setBorderedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (whiteBorderMm <= 0.05) {
      setBorderedDataUrl(null);
      return;
    }

    let cancelled = false;
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const bordered = getBorderedStickerCanvas(
        `cutout-preview:${inboxId}`,
        blob,
        img,
        widthMm,
        heightMm,
        whiteBorderMm,
      );
      if (bordered && !cancelled) {
        setBorderedDataUrl(bordered.toDataURL('image/png'));
      }
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (!cancelled) setBorderedDataUrl(null);
    };
    img.src = url;

    return () => {
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [inboxId, blob, widthMm, heightMm, whiteBorderMm]);

  if (borderedDataUrl && whiteBorderMm > 0.05) {
    return (
      <img
        src={borderedDataUrl}
        alt={alt}
        data-testid="cutout-bordered-preview-img"
        className="max-w-full max-h-[38vh] object-contain rounded-[10px]"
      />
    );
  }

  return (
    <BlobImage
      blob={blob}
      alt={alt}
      className="max-w-full max-h-[38vh] object-contain rounded-[10px]"
    />
  );
}

interface SheetHistorySnapshot {
  readonly sheets: readonly SheetPageRecord[];
  readonly activeSheetId: string;
  readonly signature: string;
}

interface FlyParticleState {
  readonly id: number;
  readonly imageUrl: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly active: boolean;
}

function serializeSheetsSignature(sheets: readonly SheetPageRecord[], activeSheetId: string): string {
  return JSON.stringify({
    activeSheetId,
    sheets: sheets.map((s) => ({
      id: s.id,
      paperSize: s.paperSize,
      orientation: s.orientation,
      marginMm: s.marginMm,
      gapMm: s.gapMm,
      cutGuides: s.cutGuides,
      usedAreas: s.usedAreas,
      placements: s.placements.map((p) => ({
        id: p.id,
        inboxId: p.inboxId,
        x: Math.round(p.xMm * 10),
        y: Math.round(p.yMm * 10),
        w: Math.round(p.widthMm * 10),
        h: Math.round(p.heightMm * 10),
        r: Math.round(p.rotationDeg * 10),
        l: p.locked,
        lo: p.lockOrientation,
        wb: p.whiteBorderMm,
      })),
    })),
  });
}

interface StudioScreenProps {
  readonly onBackHome: () => void;
}

export function StudioScreen({ onBackHome }: StudioScreenProps) {
  const { locale, dir, t } = useI18n();
  const ui = getUiCopy(locale);
  const { showToast } = useToast();

  const project = useStudioStore((s) => s.project);
  const inboxItems = useStudioStore((s) => s.inboxItems);
  const stickers = useStudioStore((s) => s.stickers);
  const cutoutJobs = useStudioStore((s) => s.cutoutJobs);
  const batchCutoutProgress = useStudioStore((s) => s.batchCutoutProgress);
  const selectedInboxId = useStudioStore((s) => s.selectedInboxId);
  const selectedPlacementId = useStudioStore((s) => s.selectedPlacementId);
  const selectedPlacementIds = useStudioStore((s) => s.selectedPlacementIds);
  const activeTab = useStudioStore((s) => s.activeTab);
  const isPacking = useStudioStore((s) => s.isPacking);
  const packProgress = useStudioStore((s) => s.packProgress);

  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const selectInboxItem = useStudioStore((s) => s.selectInboxItem);
  const ingestFiles = useStudioStore((s) => s.ingestFiles);
  const removeInboxItem = useStudioStore((s) => s.removeInboxItem);
  const flushAutosave = useStudioStore((s) => s.flushAutosave);
  const runBackgroundRemoval = useStudioStore((s) => s.runBackgroundRemoval);
  const runAllBackgroundRemoval = useStudioStore((s) => s.runAllBackgroundRemoval);
  const sendCutoutAndNext = useStudioStore((s) => s.sendCutoutAndNext);

  const setActiveSheet = useStudioStore((s) => s.setActiveSheet);
  const createSheet = useStudioStore((s) => s.createSheet);
  const deleteSheet = useStudioStore((s) => s.deleteSheet);
  const addInboxItemToSheet = useStudioStore((s) => s.addInboxItemToSheet);
  const addAllReadyToSheet = useStudioStore((s) => s.addAllReadyToSheet);
  const selectPlacement = useStudioStore((s) => s.selectPlacement);
  const selectPlacementsGroup = useStudioStore((s) => s.selectPlacementsGroup);
  const updatePlacement = useStudioStore((s) => s.updatePlacement);
  const updatePlacementsBatch = useStudioStore((s) => s.updatePlacementsBatch);
  const deletePlacement = useStudioStore((s) => s.deletePlacement);
  const deletePlacements = useStudioStore((s) => s.deletePlacements);
  const clearUsedAreas = useStudioStore((s) => s.clearUsedAreas);
  const toggleStableMode = useStudioStore((s) => s.toggleStableMode);
  const setPackEffort = useStudioStore((s) => s.setPackEffort);
  const cancelPacking = useStudioStore((s) => s.cancelPacking);
  const placeFreeSpaceSuggestion = useStudioStore((s) => s.placeFreeSpaceSuggestion);
  const autoArrange = useStudioStore((s) => s.autoArrange);
  const rearrangeEverything = useStudioStore((s) => s.rearrangeEverything);
  const fitOrRepackAfterEnlarge = useStudioStore((s) => s.fitOrRepackAfterEnlarge);
  const sheetOverflowReport = useStudioStore((s) => s.sheetOverflowReport);
  const clearOverflowReport = useStudioStore((s) => s.clearOverflowReport);
  const applyOverflowFitSize = useStudioStore((s) => s.applyOverflowFitSize);
  const removeSmallestToFit = useStudioStore((s) => s.removeSmallestToFit);
  const rotatePlacement = useStudioStore((s) => s.rotatePlacement);
  const applyPrecisionCutoutResult = useStudioStore((s) => s.applyPrecisionCutoutResult);
  const setCutoutWhiteBorder = useStudioStore((s) => s.setCutoutWhiteBorder);
  const applyShapeMaskToInbox = useStudioStore((s) => s.applyShapeMaskToInbox);
  const addUsedArea = useStudioStore((s) => s.addUsedArea);
  const removeUsedArea = useStudioStore((s) => s.removeUsedArea);
  const exportBackupZip = useStudioStore((s) => s.exportBackupZip);
  const importBackupZip = useStudioStore((s) => s.importBackupZip);

  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [labInboxId, setLabInboxId] = useState<string | null>(null);
  const [isLabelsOpen, setIsLabelsOpen] = useState(false);
  const [isTemplatesOpen, setIsTemplatesOpen] = useState(false);
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [isBackupOpen, setIsBackupOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [markUsedAreaMode, setMarkUsedAreaMode] = useState(false);
  const [maskVersion, setMaskVersion] = useState(0);
  const [hoveredChipPocket, setHoveredChipPocket] = useState<{
    readonly xMm: number;
    readonly yMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
  } | null>(null);
  const [flyParticle, setFlyParticle] = useState<FlyParticleState | null>(null);

  const dragDepthRef = useRef(0);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const miniSheetRef = useRef<HTMLDivElement | null>(null);
  const cutoutPreviewBoxRef = useRef<HTMLDivElement | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  // Sheet Undo / Redo History (keeps store logic unmodified)
  const historyRef = useRef<{
    stack: SheetHistorySnapshot[];
    index: number;
    skipNext: boolean;
  }>({
    stack: [
      {
        sheets: project.sheets,
        activeSheetId: project.activeSheetId,
        signature: serializeSheetsSignature(project.sheets, project.activeSheetId),
      },
    ],
    index: 0,
    skipNext: false,
  });
  const [historyMeta, setHistoryMeta] = useState<{ canUndo: boolean; canRedo: boolean }>({
    canUndo: false,
    canRedo: false,
  });

  useEffect(() => {
    const sig = serializeSheetsSignature(project.sheets, project.activeSheetId);
    const h = historyRef.current;
    if (h.skipNext) {
      h.skipNext = false;
      setHistoryMeta({
        canUndo: h.index > 0,
        canRedo: h.index < h.stack.length - 1,
      });
      return;
    }
    const current = h.stack[h.index];
    if (current && current.signature === sig) return;

    const trimmed = h.stack.slice(0, h.index + 1);
    trimmed.push({
      sheets: project.sheets,
      activeSheetId: project.activeSheetId,
      signature: sig,
    });
    if (trimmed.length > 30) {
      trimmed.shift();
    }
    h.stack = trimmed;
    h.index = trimmed.length - 1;
    setHistoryMeta({
      canUndo: h.index > 0,
      canRedo: h.index < h.stack.length - 1,
    });
  }, [project.sheets, project.activeSheetId]);

  const handleUndo = useCallback(() => {
    const h = historyRef.current;
    if (h.index <= 0) return;
    h.index -= 1;
    h.skipNext = true;
    const target = h.stack[h.index];
    useStudioStore.setState((state) => ({
      project: {
        ...state.project,
        sheets: target.sheets,
        activeSheetId: target.activeSheetId,
        updatedAt: Date.now(),
      },
    }));
    setHistoryMeta({
      canUndo: h.index > 0,
      canRedo: h.index < h.stack.length - 1,
    });
  }, []);

  const handleRedo = useCallback(() => {
    const h = historyRef.current;
    if (h.index >= h.stack.length - 1) return;
    h.index += 1;
    h.skipNext = true;
    const target = h.stack[h.index];
    useStudioStore.setState((state) => ({
      project: {
        ...state.project,
        sheets: target.sheets,
        activeSheetId: target.activeSheetId,
        updatedAt: Date.now(),
      },
    }));
    setHistoryMeta({
      canUndo: h.index > 0,
      canRedo: h.index < h.stack.length - 1,
    });
  }, []);

  const selectedItem = inboxItems.find((item) => item.id === selectedInboxId) ?? null;
  const selectedSticker =
    (selectedItem && stickers.find((s) => s.inboxId === selectedItem.id)) ?? null;
  const labInboxItem = labInboxId ? inboxItems.find((i) => i.id === labInboxId) ?? null : null;
  const labSticker = labInboxItem ? stickers.find((s) => s.inboxId === labInboxItem.id) ?? null : null;
  const activeCutoutJob = selectedItem ? cutoutJobs[selectedItem.id] : undefined;
  const activeSheet =
    project.sheets.find((s) => s.id === project.activeSheetId) ?? project.sheets[0];
  const selectedPlacement =
    activeSheet?.placements.find((p) => p.id === selectedPlacementId) ?? null;

  const pageDims = useMemo(
    () =>
      activeSheet
        ? getPageDimensionsMm(activeSheet.paperSize, activeSheet.orientation)
        : { widthMm: 210, heightMm: 297 },
    [activeSheet],
  );

  const stickerMap = useMemo(() => new Map(stickers.map((s) => [s.inboxId, s])), [stickers]);

  // Idle background-removal model warm-up when user has photos awaiting cutout
  useEffect(() => {
    const needsCutout = inboxItems.some((item) => !stickerMap.has(item.id));
    if (!needsCutout) return;
    const timer = setTimeout(() => {
      warmBgRemovalInWorker();
    }, 900);
    return () => clearTimeout(timer);
  }, [inboxItems, stickerMap]);

  useEffect(() => {
    let cancelled = false;
    for (const item of inboxItems) {
      const blob = resolveStickerSourceBlob(item, stickerMap.get(item.id));
      if (!blob || getCachedContourMaskSync(blob)) continue;
      void extractContourMaskFromBlob(blob, 140)
        .then(() => {
          if (!cancelled) setMaskVersion((n) => n + 1);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [inboxItems, stickerMap]);

  const freeSpaceChips = useMemo((): readonly FreeSpaceChipSuggestion[] => {
    void maskVersion;
    if (activeTab !== 'sheet' || !activeSheet || activeSheet.placements.length === 0) {
      return [];
    }
    const masks = new Map<string, ContourMaskInput>();
    const candidates = inboxItems
      .filter((i) => i.state === 'ready' || i.state === 'cutout_done')
      .map((i) => {
        const sticker = stickerMap.get(i.id);
        const blob = resolveStickerSourceBlob(i, sticker);
        const cached = getCachedContourMaskSync(blob);
        if (cached) {
          masks.set(i.id, cached);
        }
        const pxDims = resolveStickerPixelDims(i, sticker);
        return {
          inboxId: i.id,
          name: i.name,
          pixelWidth: pxDims.width,
          pixelHeight: pxDims.height,
          whiteBorderMm: resolveDefaultWhiteBorderMm(i, sticker),
        };
      });

    if (candidates.length === 0) return [];

    return analyzeFreeSpaceChips({
      placements: activeSheet.placements,
      candidates,
      masksByInboxId: masks,
      usedAreas: activeSheet.usedAreas ?? [],
      paperSize: activeSheet.paperSize,
      orientation: activeSheet.orientation,
      marginMm: activeSheet.marginMm,
      gapMm: activeSheet.gapMm,
      preferredInboxId: selectedInboxId,
      maxSuggestions: 3,
    });
  }, [activeTab, activeSheet, inboxItems, stickerMap, selectedInboxId, maskVersion]);

  const paperStats = useMemo(() => {
    const pages = project.sheets.map((s) => {
      const dims = getPageDimensionsMm(s.paperSize, s.orientation);
      return {
        placements: s.placements,
        pageWidthMm: dims.widthMm,
        pageHeightMm: dims.heightMm,
        marginMm: s.marginMm,
        gapMm: s.gapMm,
      };
    });
    return computeLivePaperStats(pages, project.packStats?.paperSavedPct);
  }, [project.sheets, project.packStats]);

  const totalPlacementsCount = useMemo(
    () => project.sheets.reduce((sum, s) => sum + s.placements.length, 0),
    [project.sheets],
  );

  const readyCount = inboxItems.filter(
    (item) => item.state === 'ready' || item.state === 'cutout_done',
  ).length;

  const packCallbacks = useMemo(
    () => ({
      sheetPrefix: t.studio.sheetPrefix,
      onRepacked: () => showToast(t.system.stableRepackedNotice, 'info'),
    }),
    [t.studio.sheetPrefix, t.system.stableRepackedNotice, showToast],
  );

  const triggerFlyToDock = useCallback(
    (inboxId: string) => {
      if (
        typeof window === 'undefined' ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ) {
        return;
      }
      const item = inboxItems.find((i) => i.id === inboxId);
      const sticker = stickerMap.get(inboxId);
      const blob =
        sticker?.thumbnailBlob ?? sticker?.cutoutBlob ?? item?.thumbnailBlob ?? item?.orientedBlob;
      const targetRect = miniSheetRef.current?.getBoundingClientRect();
      if (!blob || !targetRect) return;

      const sourceRect = cutoutPreviewBoxRef.current?.getBoundingClientRect();
      const fromX = sourceRect
        ? sourceRect.left + sourceRect.width / 2
        : window.innerWidth / 2;
      const fromY = sourceRect
        ? sourceRect.top + sourceRect.height / 2
        : window.innerHeight * 0.4;
      const toX = targetRect.left + Math.min(28, targetRect.width / 4);
      const toY = targetRect.top + targetRect.height / 2;

      const url = URL.createObjectURL(blob);
      const particleId = Date.now();
      setFlyParticle({
        id: particleId,
        imageUrl: url,
        fromX,
        fromY,
        toX,
        toY,
        active: false,
      });

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setFlyParticle((prev) =>
            prev && prev.id === particleId ? { ...prev, active: true } : prev,
          );
        });
      });

      setTimeout(() => {
        setFlyParticle((prev) => (prev && prev.id === particleId ? null : prev));
        URL.revokeObjectURL(url);
      }, 360);
    },
    [inboxItems, stickerMap],
  );

  const handleAddFiles = useCallback(
    async (files: FileList | readonly File[]) => {
      const added = await ingestFiles(files, {
        onError: () => showToast(t.system.importErrorNotice, 'error'),
      });
      if (added > 0) {
        showToast(t.system.photosAddedNotice, 'success');
      }
    },
    [ingestFiles, showToast, t.system.importErrorNotice, t.system.photosAddedNotice],
  );

  const handleAddToSheet = useCallback(
    (inboxId: string) => {
      triggerFlyToDock(inboxId);
      addInboxItemToSheet(inboxId, { switchToSheet: true, ...packCallbacks });
      showToast(t.system.addedToSheetNotice, 'success');
    },
    [triggerFlyToDock, addInboxItemToSheet, packCallbacks, showToast, t.system.addedToSheetNotice],
  );

  const handleAutoArrange = useCallback(async () => {
    const packed = await autoArrange({ sheetPrefix: t.studio.sheetPrefix });
    if (packed) {
      showToast(t.system.packSuccessNotice, 'success');
    }
  }, [autoArrange, t.studio.sheetPrefix, showToast, t.system.packSuccessNotice]);

  const handleRearrangeEverything = useCallback(async () => {
    const packed = await rearrangeEverything({ sheetPrefix: t.studio.sheetPrefix });
    if (packed) {
      showToast(t.system.packSuccessNotice, 'success');
    }
  }, [rearrangeEverything, t.studio.sheetPrefix, showToast, t.system.packSuccessNotice]);

  const handleEnlargeFit = useCallback(
    (placementId: string) => {
      void fitOrRepackAfterEnlarge(placementId, { sheetPrefix: t.studio.sheetPrefix }).then(
        (outcome) => {
          if (outcome === 'repacked') {
            showToast(ui.enlargeSavedHint, 'info');
          }
        },
      );
    },
    [fitOrRepackAfterEnlarge, t.studio.sheetPrefix, showToast, ui.enlargeSavedHint],
  );

  const handleQuickResizeSelected = useCallback(
    (deltaMm: number) => {
      if (!selectedPlacement || selectedPlacement.locked) return;
      const nextW = Math.max(10, Math.round((selectedPlacement.widthMm + deltaMm) * 10) / 10);
      if (selectedPlacement.aspectLocked && selectedPlacement.widthMm > 0) {
        const ratio = selectedPlacement.heightMm / selectedPlacement.widthMm;
        const nextH = Math.max(10, Math.round(nextW * ratio * 10) / 10);
        updatePlacement(selectedPlacement.id, { widthMm: nextW, heightMm: nextH });
      } else {
        updatePlacement(selectedPlacement.id, { widthMm: nextW });
      }
      if (deltaMm > 0 || sheetOverflowReport?.placementId === selectedPlacement.id) {
        handleEnlargeFit(selectedPlacement.id);
      }
    },
    [selectedPlacement, updatePlacement, sheetOverflowReport?.placementId, handleEnlargeFit],
  );

  const handleRemoveBackground = useCallback(
    async (mode: CutoutRemovalMode = 'auto') => {
      if (!selectedItem) return;
      await runBackgroundRemoval(selectedItem.id, {
        mode,
        onSuccess: () => showToast(t.system.cutoutSuccessNotice, 'success'),
        onError: () => showToast(t.system.cutoutErrorNotice, 'error'),
      });
    },
    [
      selectedItem,
      runBackgroundRemoval,
      showToast,
      t.system.cutoutSuccessNotice,
      t.system.cutoutErrorNotice,
    ],
  );

  const handleRemoveAllBackground = useCallback(
    async (mode: CutoutRemovalMode = 'auto') => {
      await runAllBackgroundRemoval({
        mode,
        onComplete: ({ succeeded, failed }) => {
          if (succeeded > 0) {
            showToast(ui.batchCutoutDoneNotice.replace('{n}', String(succeeded)), 'success');
          } else if (failed > 0) {
            showToast(t.system.cutoutErrorNotice, 'error');
          }
        },
      });
    },
    [
      runAllBackgroundRemoval,
      showToast,
      ui.batchCutoutDoneNotice,
      t.system.cutoutErrorNotice,
    ],
  );

  const batchEligibleCount = useMemo(
    () => inboxItems.filter((item) => item.state !== 'processing' && item.state !== 'error').length,
    [inboxItems],
  );
  const batchPendingCount = useMemo(
    () => inboxItems.filter((item) => item.state === 'ready').length,
    [inboxItems],
  );
  const batchTargetCount = batchPendingCount > 0 ? batchPendingCount : batchEligibleCount;

  const handleSendSelectedToSheet = useCallback(() => {
    if (!selectedItem) return;
    handleAddToSheet(selectedItem.id);
  }, [selectedItem, handleAddToSheet]);

  const handleSendAndNext = useCallback(() => {
    if (!selectedItem) return;
    triggerFlyToDock(selectedItem.id);
    const res = sendCutoutAndNext(selectedItem.id, packCallbacks);
    if (res.added) {
      showToast(t.system.addedToSheetNotice, 'success');
    }
  }, [
    selectedItem,
    triggerFlyToDock,
    sendCutoutAndNext,
    packCallbacks,
    showToast,
    t.system.addedToSheetNotice,
  ]);

  const handleDeletePlacementWithUndo = useCallback(
    (placementId: string) => {
      deletePlacement(placementId);
      showToast(t.studio.deleteAction, 'info', {
        label: ui.undoToastButton,
        onUndo: handleUndo,
      });
    },
    [deletePlacement, showToast, t.studio.deleteAction, ui.undoToastButton, handleUndo],
  );

  const handleDeletePlacementsWithUndo = useCallback(
    (placementIds: readonly string[]) => {
      if (placementIds.length <= 1) {
        if (placementIds[0]) {
          handleDeletePlacementWithUndo(placementIds[0]);
        }
        return;
      }
      deletePlacements(placementIds);
      showToast(ui.batchDeleteAction, 'info', {
        label: ui.undoToastButton,
        onUndo: handleUndo,
      });
    },
    [
      handleDeletePlacementWithUndo,
      deletePlacements,
      showToast,
      ui.batchDeleteAction,
      ui.undoToastButton,
      handleUndo,
    ],
  );

  const handleClearUsedAreasWithUndo = useCallback(() => {
    clearUsedAreas();
    showToast(t.studio.clearUsedAreasAction, 'info', {
      label: ui.undoToastButton,
      onUndo: handleUndo,
    });
  }, [clearUsedAreas, showToast, t.studio.clearUsedAreasAction, ui.undoToastButton, handleUndo]);

  const handleDownloadCutoutPng = useCallback(async () => {
    if (!selectedItem || !selectedSticker) return;
    const baseName = selectedItem.name.replace(/\.[^/.]+$/, '') || 'sticker';
    const whiteBorderMm = resolveDefaultWhiteBorderMm(selectedItem, selectedSticker);

    let downloadBlob: Blob = selectedSticker.cutoutBlob;
    if (whiteBorderMm > 0.05) {
      try {
        const srcUrl = URL.createObjectURL(selectedSticker.cutoutBlob);
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load failed'));
          el.src = srcUrl;
        }).finally(() => URL.revokeObjectURL(srcUrl));

        const bordered = getBorderedStickerCanvas(
          `cutout-download:${selectedItem.id}`,
          selectedSticker.cutoutBlob,
          img,
          selectedSticker.widthMm,
          selectedSticker.heightMm,
          whiteBorderMm,
          4096,
        );
        if (bordered) {
          const rendered = await new Promise<Blob | null>((resolve) =>
            bordered.toBlob((b) => resolve(b), 'image/png'),
          );
          if (rendered) {
            downloadBlob = rendered;
          }
        }
      } catch {
        downloadBlob = selectedSticker.cutoutBlob;
      }
    }

    const url = URL.createObjectURL(downloadBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${baseName}-cutout.png`;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    showToast(t.system.pngDownloadedNotice, 'success');
  }, [selectedItem, selectedSticker, showToast, t.system.pngDownloadedNotice]);

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const files = extractImageFilesFromClipboard(e.clipboardData);
      if (files.length > 0) {
        e.preventDefault();
        void handleAddFiles(files);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handleAddFiles]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (
        activeTab === 'sheet' &&
        (selectedPlacementIds.length > 0 || selectedPlacementId) &&
        (e.key === 'Delete' || e.key === 'Backspace')
      ) {
        e.preventDefault();
        if (selectedPlacementIds.length > 1) {
          handleDeletePlacementsWithUndo(selectedPlacementIds);
        } else if (selectedPlacementId) {
          handleDeletePlacementWithUndo(selectedPlacementId);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeTab,
    selectedPlacementId,
    selectedPlacementIds,
    handleDeletePlacementWithUndo,
    handleDeletePlacementsWithUndo,
    handleUndo,
    handleRedo,
  ]);

  useEffect(() => {
    const handlePageHide = () => {
      void flushAutosave();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushAutosave();
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      void flushAutosave();
    };
  }, [flushAutosave]);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingOver(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingOver(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void handleAddFiles(e.dataTransfer.files);
    }
  };

  const handleSwitchTab = useCallback(
    (next: StudioTab) => {
      if (next === 'cutout') {
        setMarkUsedAreaMode(false);
      }
      setActiveTab(next);
    },
    [setActiveTab],
  );

  // Horizontal swipe gesture for switching between Cutout & Sheet on phone
  const handleSwipeStart = (e: ReactPointerEvent<HTMLElement>) => {
    swipeStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleSwipeEnd = (e: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    const isForward = dir === 'rtl' ? dx > 0 : dx < 0;
    if (isForward && activeTab === 'cutout') {
      handleSwitchTab('sheet');
    } else if (!isForward && activeTab === 'sheet') {
      handleSwitchTab('cutout');
    }
  };

  // Context-sensitive Phone Primary Action Bar above floating dock
  const phonePrimaryAction = useMemo(() => {
    if (activeTab === 'cutout') {
      if (!selectedItem) {
        return {
          label: ui.emptyStageAddAction,
          icon: <IconGallery size={17} />,
          disabled: false,
          loading: false,
          onClick: () => galleryInputRef.current?.click(),
        };
      }
      if (!selectedSticker) {
        return {
          label: t.studio.removeBackgroundAction,
          icon: <IconScissors size={17} />,
          disabled:
            selectedItem.state === 'processing' ||
            selectedItem.state === 'error' ||
            activeCutoutJob?.status === 'running',
          loading: activeCutoutJob?.status === 'running',
          onClick: () => void handleRemoveBackground(),
        };
      }
      return {
        label: t.studio.sendToSheetAction,
        icon: <IconSheet size={17} />,
        disabled: selectedItem.state === 'processing' || selectedItem.state === 'error',
        loading: false,
        onClick: handleSendSelectedToSheet,
      };
    }

    if ((activeSheet?.placements.length ?? 0) === 0 && readyCount > 0) {
      return {
        label: t.studio.addAllToSheet,
        icon: <IconPlus size={17} />,
        disabled: false,
        loading: false,
        onClick: () => addAllReadyToSheet(packCallbacks),
      };
    }
    if (totalPlacementsCount > 0) {
      return {
        label: isPacking
          ? `${t.studio.packingInProgress}${packProgress !== null ? ` ${packProgress}%` : ''}`
          : t.studio.autoArrangeAction,
        icon: <IconPack size={17} />,
        disabled: isPacking,
        loading: isPacking,
        onClick: () => void handleAutoArrange(),
      };
    }
    return {
      label: t.studio.dockExportAction,
      icon: <IconDownload size={17} />,
      disabled: false,
      loading: false,
      onClick: () => setIsExportOpen(true),
    };
  }, [
    activeTab,
    selectedItem,
    selectedSticker,
    activeCutoutJob?.status,
    activeSheet?.placements.length,
    readyCount,
    totalPlacementsCount,
    isPacking,
    packProgress,
    ui.emptyStageAddAction,
    t.studio,
    handleRemoveBackground,
    handleSendSelectedToSheet,
    addAllReadyToSheet,
    packCallbacks,
    handleAutoArrange,
  ]);

  const tabOptions = useMemo(
    () => [
      { id: 'cutout' as const, label: t.studio.tabCutout, testId: 'studio-tab-cutout' },
      { id: 'sheet' as const, label: t.studio.tabSheet, testId: 'studio-tab-sheet' },
    ],
    [t.studio.tabCutout, t.studio.tabSheet],
  );

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="h-screen flex bg-[var(--color-bg)] text-[var(--color-text)] overflow-hidden relative"
    >
      {/* Hidden Backup Restore File Input */}
      <input
        ref={restoreInputRef}
        type="file"
        accept=".zip,application/zip"
        data-testid="restore-backup-zip-input"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.currentTarget.value = '';
          if (!file) return;
          void importBackupZip(file)
            .then(() => {
              showToast(t.system.backupRestoredNotice, 'success');
              setIsBackupOpen(false);
            })
            .catch(() => {
              showToast(t.system.backupRestoreErrorNotice, 'error');
            });
        }}
      />

      {/* Drag & Drop Frosted Overlay */}
      {isDraggingOver && (
        <div
          aria-live="polite"
          data-testid="studio-drop-overlay"
          className="absolute inset-0 z-50 frosted-panel flex items-center justify-center p-6 pointer-events-none"
        >
          <div className="max-w-md w-full rounded-[28px] border-2 border-dashed border-[var(--color-primary)] bg-[var(--color-surface)] p-8 text-center shadow-[var(--shadow-elevated)]">
            <h2 className="font-heading text-lg font-bold text-[var(--color-text)] mb-1.5">
              {t.studio.dropOverlayTitle}
            </h2>
            <p className="text-sm text-[var(--color-text-muted)]">{t.studio.dropOverlayHint}</p>
          </div>
        </div>
      )}

      {/* Fly-to-Dock Sticker Particle */}
      {flyParticle && (
        <div
          aria-hidden="true"
          style={{
            left: `${flyParticle.active ? flyParticle.toX : flyParticle.fromX}px`,
            top: `${flyParticle.active ? flyParticle.toY : flyParticle.fromY}px`,
            transform: flyParticle.active
              ? 'translate(-50%, -50%) scale(0.32)'
              : 'translate(-50%, -50%) scale(1)',
            opacity: flyParticle.active ? 0.25 : 0.95,
            transition: 'all 320ms cubic-bezier(0.2, 0.8, 0.2, 1)',
          }}
          className="fixed z-50 pointer-events-none w-14 h-14 rounded-[14px] overflow-hidden border border-[var(--color-primary)] bg-[var(--color-surface)] shadow-[var(--shadow-elevated)]"
        >
          <img src={flyParticle.imageUrl} alt="" className="w-full h-full object-contain" />
        </div>
      )}

      {/* DESKTOP LEFT RAIL (72px, mirrors cleanly to right in RTL) */}
      <nav
        aria-label={ui.menuTitle}
        data-testid="desktop-left-rail"
        className="hidden lg:flex flex-col items-center justify-between w-[72px] shrink-0 border-e border-[var(--color-border)] bg-[var(--color-surface)] py-3 px-2 z-20"
      >
        <div className="flex flex-col items-center gap-1.5">
          <Tooltip label={ui.railHome} side="end">
            <button
              type="button"
              onClick={onBackHome}
              aria-label={t.nav.backToWelcome}
              data-testid="rail-home-button"
              className="touch-target w-12 h-12 rounded-[14px] inline-flex flex-col items-center justify-center gap-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
            >
              <IconHome size={20} />
              <span className="text-[10px] font-medium truncate max-w-full">{ui.railHome}</span>
            </button>
          </Tooltip>

          <span className="w-7 h-px bg-[var(--color-border)] my-0.5" aria-hidden="true" />

          <Tooltip label={`${ui.railLibrary}${stickers.length > 0 ? ` (${stickers.length})` : ''}`} side="end">
            <button
              type="button"
              onClick={() => setIsLibraryOpen(true)}
              aria-label={t.studio.libraryAction}
              data-testid="open-library-button"
              className="relative touch-target w-12 h-12 rounded-[14px] inline-flex flex-col items-center justify-center gap-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
            >
              <IconLibrary size={20} />
              <span className="text-[10px] font-medium truncate max-w-full">{ui.railLibrary}</span>
              {stickers.length > 0 && (
                <span className="absolute top-1 end-1 min-w-[16px] h-4 px-1 rounded-full bg-[var(--color-primary)] text-[var(--color-on-primary)] text-[9px] font-bold tabular-nums flex items-center justify-center">
                  {stickers.length}
                </span>
              )}
            </button>
          </Tooltip>

          <Tooltip label={ui.railProjects} side="end">
            <button
              type="button"
              onClick={() => setIsTemplatesOpen(true)}
              aria-label={t.studio.templatesAction}
              data-testid="open-templates-button"
              className="touch-target w-12 h-12 rounded-[14px] inline-flex flex-col items-center justify-center gap-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
            >
              <IconProjects size={20} />
              <span className="text-[10px] font-medium truncate max-w-full">{ui.railProjects}</span>
            </button>
          </Tooltip>

          <Tooltip label={ui.railLabels} side="end">
            <button
              type="button"
              onClick={() => setIsLabelsOpen(true)}
              aria-label={t.studio.textLabelsAction}
              data-testid="open-text-labels-button"
              className="touch-target w-12 h-12 rounded-[14px] inline-flex flex-col items-center justify-center gap-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
            >
              <IconLabels size={20} />
              <span className="text-[10px] font-medium truncate max-w-full">{ui.railLabels}</span>
            </button>
          </Tooltip>

          <Tooltip label={ui.railBackup} side="end">
            <button
              type="button"
              onClick={() => setIsBackupOpen(true)}
              aria-label={ui.backupTitle}
              data-testid="open-backup-button"
              className="touch-target w-12 h-12 rounded-[14px] inline-flex flex-col items-center justify-center gap-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:bg-[var(--color-accent-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
            >
              <IconBackup size={20} />
              <span className="text-[10px] font-medium truncate max-w-full">{ui.railBackup}</span>
            </button>
          </Tooltip>
        </div>

        <Tooltip label={ui.railSettings} side="end">
          <button
            type="button"
            onClick={() => setIsSettingsOpen(true)}
            aria-label={ui.settingsTitle}
            data-testid="open-settings-button"
            className="touch-target w-12 h-12 rounded-[14px] inline-flex flex-col items-center justify-center gap-0.5 text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
          >
            <IconSettings size={20} />
            <span className="text-[10px] font-medium truncate max-w-full">{ui.railSettings}</span>
          </button>
        </Tooltip>
      </nav>

      {/* MAIN COLUMN: TOP BAR + FILMSTRIP + STAGE + RIGHT DOCK */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* PHONE SLIM TOP BAR (logo, undo, redo, theme, menu) */}
        <header className="lg:hidden shrink-0 bg-[var(--color-surface)] border-b border-[var(--color-border)] pt-safe z-20">
          <div className="h-14 px-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBackHome}
            aria-label={t.nav.backToWelcome}
            className="touch-target inline-flex items-center rounded-[10px] active:scale-95 transition-transform cursor-pointer shrink-0"
          >
            <BrandLogo size="sm" showWordmark={false} />
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!historyMeta.canUndo}
              onClick={handleUndo}
              aria-label={ui.undoAction}
              data-testid="undo-button"
              className="touch-target inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-surface-2)] active:scale-95 disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-[background-color,transform]"
            >
              <IconUndo size={19} />
            </button>
            <button
              type="button"
              disabled={!historyMeta.canRedo}
              onClick={handleRedo}
              aria-label={ui.redoAction}
              data-testid="redo-button"
              className="touch-target inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-surface-2)] active:scale-95 disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-[background-color,transform]"
            >
              <IconRedo size={19} />
            </button>
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen(true)}
              aria-label={ui.menuTitle}
              data-testid="mobile-menu-button"
              className="touch-target inline-flex items-center justify-center rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)] active:scale-95 text-[var(--color-text)] cursor-pointer transition-[background-color,transform]"
            >
              <IconMenu size={19} />
            </button>
          </div>
          </div>
        </header>

        {/* DESKTOP TOP TOOLBAR */}
        <header className="hidden lg:flex h-14 shrink-0 bg-[var(--color-surface)] border-b border-[var(--color-border)] px-5 items-center justify-between gap-4 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <BrandLogo size="sm" />
            <span className="h-5 w-px bg-[var(--color-border)] shrink-0" aria-hidden="true" />
            <div className="w-[220px]">
              <SegmentedControl<StudioTab>
                ariaLabel={t.studio.workspaceTitle}
                value={activeTab}
                onChange={handleSwitchTab}
                options={tabOptions}
              />
            </div>
            <div className="flex items-center gap-1">
              <Tooltip label={ui.undoAction} side="bottom">
                <button
                  type="button"
                  disabled={!historyMeta.canUndo}
                  onClick={handleUndo}
                  aria-label={ui.undoAction}
                  data-testid="desktop-undo-button"
                  className="touch-target inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-surface-2)] active:scale-95 disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-[background-color,transform]"
                >
                  <IconUndo size={18} />
                </button>
              </Tooltip>
              <Tooltip label={ui.redoAction} side="bottom">
                <button
                  type="button"
                  disabled={!historyMeta.canRedo}
                  onClick={handleRedo}
                  aria-label={ui.redoAction}
                  data-testid="desktop-redo-button"
                  className="touch-target inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-surface-2)] active:scale-95 disabled:opacity-35 disabled:pointer-events-none cursor-pointer transition-[background-color,transform]"
                >
                  <IconRedo size={18} />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {activeTab === 'sheet' && activeSheet && (
              <span className="text-xs font-medium text-[var(--color-text-muted)] tabular-nums whitespace-nowrap">
                {activeSheet.paperSize} · {pageDims.widthMm} × {pageDims.heightMm} {t.studio.mmUnit}
              </span>
            )}
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </header>

        {/* PHONE HORIZONTAL FILMSTRIP + CUTOUT|SHEET SWITCH */}
        <div className="lg:hidden shrink-0">
          <ImageStrip
            layout="horizontal"
            items={inboxItems}
            stickers={stickers}
            selectedId={selectedInboxId}
            activeTab={activeTab}
            galleryInputRef={galleryInputRef}
            cameraInputRef={cameraInputRef}
            onSelect={(id) => selectInboxItem(id, true)}
            onAddToSheet={handleAddToSheet}
            onRemove={(id) => void removeInboxItem(id)}
            onAddFiles={(files) => void handleAddFiles(files)}
          />
          <div className="px-3 py-1.5 bg-[var(--color-surface)] border-b border-[var(--color-border)]">
            <SegmentedControl<StudioTab>
              ariaLabel={t.studio.workspaceTitle}
              size="sm"
              fullWidth
              value={activeTab}
              onChange={handleSwitchTab}
              options={tabOptions}
            />
          </div>
        </div>

        {/* STAGE + RIGHT DOCK */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          <main className="flex-1 flex min-w-0 min-h-0 stage-workspace pb-[calc(168px+env(safe-area-inset-bottom,0px))] lg:pb-0 relative">
            {/* DESKTOP VERTICAL FILMSTRIP AS LEFT COLUMN INSIDE STAGE */}
            <div className="hidden lg:flex h-full shrink-0">
              <ImageStrip
                layout="vertical"
                items={inboxItems}
                stickers={stickers}
                selectedId={selectedInboxId}
                activeTab={activeTab}
                galleryInputRef={galleryInputRef}
                cameraInputRef={cameraInputRef}
                onSelect={(id) => selectInboxItem(id, true)}
                onAddToSheet={handleAddToSheet}
                onRemove={(id) => void removeInboxItem(id)}
                onAddFiles={(files) => void handleAddFiles(files)}
              />
            </div>

            {/* CENTER STAGE COLUMN */}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden">
              {/* Multi-Sheet Tabs & Packing Bar (when on Sheet tab) */}
              {activeTab === 'sheet' && (
                <div
                  onPointerDown={handleSwipeStart}
                  onPointerUp={handleSwipeEnd}
                  className="px-3 sm:px-5 pt-2 pb-2 flex flex-col gap-1.5 lg:gap-2 shrink-0 bg-[var(--color-bg)]/85 border-b border-[var(--color-border)]"
                >
                  <div
                    data-testid="sheet-tabs-bar"
                    className={`${
                      project.sheets.length > 1 ? 'flex' : 'hidden lg:flex'
                    } items-center gap-2 overflow-x-auto`}
                  >
                    <div role="tablist" aria-label={t.studio.tabSheet} className="flex items-center gap-1.5">
                      {project.sheets.map((sheet, index) => {
                        const isActive = sheet.id === activeSheet?.id;
                        const label = `${t.studio.sheetPrefix} ${index + 1}`;
                        const pageFill = paperStats.perPageFillPct[index] ?? 0;
                        return (
                          <div
                            key={sheet.id}
                            className={`inline-flex items-center rounded-[14px] border transition-colors shrink-0 ${
                              isActive
                                ? 'bg-[var(--color-surface)] border-[var(--color-primary)] shadow-[var(--shadow-subtle)]'
                                : 'bg-[var(--color-surface)] border-[var(--color-border)]'
                            }`}
                          >
                            <button
                              type="button"
                              role="tab"
                              aria-selected={isActive}
                              data-testid={`sheet-tab-${index}`}
                              onClick={() => setActiveSheet(sheet.id)}
                              className={`min-h-[44px] px-3.5 inline-flex items-center gap-2 text-xs sm:text-sm font-semibold whitespace-nowrap active:scale-[0.98] transition-[color,transform] cursor-pointer ${
                                isActive
                                  ? 'text-[var(--color-primary)]'
                                  : 'text-[var(--color-text)]/75 hover:text-[var(--color-text)]'
                              }`}
                            >
                              <span>{label}</span>
                              <span
                                data-testid={`sheet-tab-fill-${index}`}
                                className="text-[11px] font-semibold tabular-nums text-[var(--color-text-muted)]"
                              >
                                {pageFill}%
                              </span>
                            </button>

                            {project.sheets.length > 1 && (
                              <button
                                type="button"
                                onClick={() => deleteSheet(sheet.id)}
                                aria-label={`${t.studio.deleteSheet}: ${label}`}
                                data-testid={`sheet-tab-delete-${index}`}
                                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-e-[14px] text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] active:scale-95 transition-[color,background-color,transform] cursor-pointer"
                              >
                                <IconClose size={14} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => createSheet(t.studio.sheetPrefix)}
                      data-testid="new-sheet-button"
                      className="min-h-[44px] px-3.5 rounded-[14px] border border-dashed border-[var(--color-border)] hover:border-[var(--color-primary)] active:scale-[0.98] bg-[var(--color-surface)] text-xs sm:text-sm font-semibold text-[var(--color-text)] transition-[border-color,transform] cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {t.studio.newSheetButton}
                    </button>
                  </div>

                  {/* Packing Action Bar & Live Paper Stats */}
                  <div
                    data-testid="sheet-packing-bar"
                    className="flex flex-row items-center justify-between gap-1.5 lg:gap-2 overflow-x-auto pb-0.5 lg:pb-0"
                  >
                    <div className="flex flex-nowrap lg:flex-wrap items-center gap-1.5 shrink-0">
                      <span className="hidden lg:inline-flex">
                        <Button
                          variant="primary"
                          size="sm"
                          loading={isPacking}
                          disabled={totalPlacementsCount === 0 || isPacking}
                          onClick={() => void handleAutoArrange()}
                          icon={<IconPack size={15} />}
                          data-testid="auto-arrange-button"
                        >
                          {isPacking
                            ? `${t.studio.packingInProgress}${packProgress !== null ? ` ${packProgress}%` : ''}`
                            : t.studio.autoArrangeAction}
                        </Button>
                      </span>

                      {isPacking && (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => {
                            cancelPacking();
                            showToast(t.system.packingCancelledNotice, 'info');
                          }}
                          data-testid="cancel-packing-button"
                          className="min-h-[36px] lg:min-h-[40px] shrink-0"
                        >
                          {t.studio.cancelPackingAction}
                        </Button>
                      )}

                      <button
                        type="button"
                        disabled={totalPlacementsCount === 0 || isPacking}
                        onClick={() => void handleRearrangeEverything()}
                        data-testid="rearrange-everything-button"
                        className="min-h-[36px] lg:min-h-[44px] px-2.5 lg:px-3 rounded-[12px] lg:rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)] text-[11px] lg:text-xs font-semibold text-[var(--color-text)] whitespace-nowrap shrink-0 cursor-pointer active:scale-[0.98] disabled:opacity-45 disabled:pointer-events-none"
                      >
                        {t.studio.rearrangeEverythingAction}
                      </button>

                      <button
                        type="button"
                        onClick={toggleStableMode}
                        aria-pressed={project.stableMode}
                        title={t.studio.stableModeHint}
                        data-testid="stable-mode-toggle"
                        className={`min-h-[36px] lg:min-h-[44px] px-2.5 lg:px-3 rounded-[12px] lg:rounded-[14px] border text-[11px] lg:text-xs font-semibold active:scale-[0.98] transition-[color,background-color,border-color,transform] cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5 shrink-0 ${
                          project.stableMode
                            ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                            : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]/80 hover:border-[var(--color-primary)]/50 hover:text-[var(--color-text)]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`w-2 h-2 rounded-full ${
                            project.stableMode ? 'bg-[var(--color-primary)]' : 'bg-[var(--color-border)]'
                          }`}
                        />
                        <span>{t.studio.stableModeLabel}</span>
                      </button>

                      <div
                        role="group"
                        aria-label={t.studio.packEffortLabel}
                        data-testid="pack-effort-selector"
                        className="inline-flex items-center gap-0.5 p-0.5 rounded-[12px] lg:rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] shrink-0"
                      >
                        {(
                          [
                            { id: 'instant', label: t.studio.packEffortInstant },
                            { id: 'balanced', label: t.studio.packEffortBalanced },
                            { id: 'maximum', label: t.studio.packEffortMaximum },
                          ] as readonly { readonly id: PackEffortLevel; readonly label: string }[]
                        ).map((opt) => {
                          const active = (project.packEffort ?? 'balanced') === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={isPacking}
                              onClick={() => setPackEffort(opt.id)}
                              aria-pressed={active}
                              data-testid={`pack-effort-${opt.id}`}
                              className={`min-h-[32px] lg:min-h-[44px] px-2 lg:px-2.5 rounded-[10px] text-[11px] lg:text-xs font-semibold active:scale-[0.97] transition-[color,background-color,transform] cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:pointer-events-none ${
                                active
                                  ? 'bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                                  : 'text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      data-testid="paper-stats-badge"
                      className="hidden lg:inline-flex min-h-[44px] px-3 rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface)] items-center gap-2.5 text-xs font-semibold tabular-nums whitespace-nowrap shrink-0"
                    >
                      <span className="text-[var(--color-text)]">
                        {t.studio.paperUsedLabel}:{' '}
                        <span data-testid="paper-used-pct" className="text-[var(--color-primary)]">
                          {paperStats.paperUsedPct}%
                        </span>
                      </span>
                      <span className="h-3.5 w-px bg-[var(--color-border)]" aria-hidden="true" />
                      <span className="text-[var(--color-text-muted)]">
                        {t.studio.paperSavedLabel}:{' '}
                        <span data-testid="paper-saved-pct" className="text-[var(--color-text)]">
                          {paperStats.paperSavedPct}%
                        </span>
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* STAGE BODY */}
              <div
                data-testid="studio-stage"
                className="flex-1 min-h-0 flex flex-col relative overflow-hidden"
              >
                {activeTab === 'cutout' ? (
                  <div
                    onPointerDown={handleSwipeStart}
                    onPointerUp={handleSwipeEnd}
                    className="flex-1 min-h-0 p-3 sm:p-6 flex flex-col items-center overflow-auto"
                  >
                    {selectedItem ? (
                      <div
                        data-testid="cutout-stage-preview"
                        data-cutout-done={selectedSticker ? 'true' : 'false'}
                        className="w-full max-w-2xl my-auto flex flex-col items-center gap-2.5 sm:gap-3.5"
                      >
                        <div
                          ref={cutoutPreviewBoxRef}
                          className="w-full h-[176px] sm:h-auto sm:max-h-[44vh] sm:min-h-[220px] rounded-[20px] border border-[var(--color-border)] cutout-checkerboard p-3 sm:p-4 flex items-center justify-center shadow-[var(--shadow-subtle)] overflow-hidden relative"
                        >
                          <CutoutStageImage
                            inboxId={selectedItem.id}
                            blob={
                              selectedSticker?.cutoutBlob ??
                              selectedItem.orientedBlob ??
                              selectedItem.thumbnailBlob ??
                              selectedItem.originalBlob
                            }
                            alt={selectedItem.name}
                            widthMm={selectedSticker?.widthMm ?? 48}
                            heightMm={selectedSticker?.heightMm ?? 48}
                            whiteBorderMm={resolveDefaultWhiteBorderMm(
                              selectedItem,
                              selectedSticker ?? undefined,
                            )}
                          />

                          {selectedSticker && (
                            <span
                              data-testid="cutout-saved-badge"
                              className="absolute top-3 start-3 px-2.5 py-1 rounded-[10px] frosted-panel border border-[var(--color-border)] text-[11px] font-semibold text-[var(--color-primary)] shadow-[var(--shadow-subtle)]"
                            >
                              {t.studio.savedToLibrary}
                            </span>
                          )}
                        </div>

                        {activeCutoutJob?.status === 'running' && (
                          <div
                            data-testid="cutout-progress-panel"
                            className="w-full rounded-[14px] border border-[var(--color-primary)]/35 bg-[var(--color-surface)] p-3.5 shadow-[var(--shadow-subtle)] flex flex-col gap-2"
                          >
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
                              <span>
                                {activeCutoutJob.engine === 'imgly-isnet-fp16'
                                  ? t.studio.cutoutEngineFallback
                                  : t.studio.cutoutEnginePrimary}
                              </span>
                            </div>
                            <ProgressBar
                              value={activeCutoutJob.progress ?? 45}
                              label={
                                activeCutoutJob.stage === 'downloading'
                                  ? t.studio.downloadingModel
                                  : t.studio.removingBackground
                              }
                            />
                            <span data-testid="cutout-progress-pct" className="sr-only">
                              {activeCutoutJob.progress !== null
                                ? `${activeCutoutJob.progress}%`
                                : '…'}
                            </span>
                          </div>
                        )}

                        {(activeCutoutJob?.status === 'error' || selectedItem.state === 'error') &&
                          activeCutoutJob?.status !== 'running' && (
                            <div
                              role="alert"
                              data-testid="cutout-error-banner"
                              className="w-full rounded-[14px] border border-[var(--color-danger)] bg-[var(--color-surface)] px-3.5 py-2.5 text-xs font-semibold text-[var(--color-danger)] text-center"
                            >
                              {t.system.cutoutErrorNotice}
                            </div>
                          )}

                        {/* Always-visible Sticker White Border & Shape Masks on Mobile (Desktop shows these in the Right Dock) */}
                        <div
                          data-testid="cutout-quick-edge-bar"
                          className="lg:hidden w-full max-w-lg rounded-[16px] border border-[var(--color-border)] bg-[var(--color-surface)] p-2.5 flex flex-col gap-2 shadow-[var(--shadow-subtle)]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--color-text)]">
                              {ui.stickerBorderTitle}
                            </span>
                            <span className="text-xs font-bold tabular-nums text-[var(--color-primary)]">
                              {resolveDefaultWhiteBorderMm(selectedItem, selectedSticker ?? undefined)}{' '}
                              {t.studio.mmUnit}
                            </span>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {QUICK_BORDER_PRESETS_MM.map((preset) => {
                              const currentBorder = resolveDefaultWhiteBorderMm(
                                selectedItem,
                                selectedSticker ?? undefined,
                              );
                              const active = Math.abs(currentBorder - preset) < 0.05;
                              const disabled =
                                selectedItem.state === 'processing' ||
                                activeCutoutJob?.status === 'running';
                              return (
                                <button
                                  key={preset}
                                  type="button"
                                  disabled={disabled}
                                  onClick={() => void setCutoutWhiteBorder(selectedItem.id, preset)}
                                  aria-pressed={active}
                                  data-testid={`cutout-mobile-border-preset-${preset}`}
                                  className={`min-h-[38px] rounded-[10px] border text-xs font-semibold tabular-nums active:scale-[0.97] transition-[color,background-color,border-color,transform] cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
                                    active
                                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                                      : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]/80 hover:text-[var(--color-text)]'
                                  }`}
                                >
                                  {preset === 0 ? ui.borderNone : `${preset} ${t.studio.mmUnit}`}
                                </button>
                              );
                            })}
                          </div>
                          <div className="grid grid-cols-5 gap-1">
                            {(
                              [
                                { id: 'none', label: t.studio.shapeMaskNone, Icon: Circle },
                                { id: 'circle', label: t.studio.shapeMaskCircle, Icon: Circle },
                                {
                                  id: 'rounded-square',
                                  label: t.studio.shapeMaskRoundedSquare,
                                  Icon: Square,
                                },
                                { id: 'heart', label: t.studio.shapeMaskHeart, Icon: Heart },
                                { id: 'star', label: t.studio.shapeMaskStar, Icon: Star },
                              ] as ReadonlyArray<{
                                readonly id: CutoutShapeMaskId;
                                readonly label: string;
                                readonly Icon: typeof Circle;
                              }>
                            ).map(({ id, label, Icon }) => {
                              const activeShape =
                                selectedSticker?.shapeMask ?? selectedItem.shapeMask ?? 'none';
                              const active = activeShape === id;
                              const disabled =
                                selectedItem.state === 'processing' ||
                                activeCutoutJob?.status === 'running';
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  disabled={disabled}
                                  onClick={() => void applyShapeMaskToInbox(selectedItem.id, id)}
                                  aria-pressed={active}
                                  data-testid={`mobile-shape-mask-${id}`}
                                  className={`min-h-[38px] px-1 rounded-[10px] border flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold active:scale-[0.97] cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
                                    active
                                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                                      : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]/80'
                                  }`}
                                >
                                  {id === 'none' ? (
                                    <IconScissors size={12} />
                                  ) : (
                                    <Icon className="w-3 h-3 shrink-0" />
                                  )}
                                  <span className="truncate max-w-full">{label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Non-duplicating stage action strip:
                            Desktop Right Dock owns AI Remove BG & Send-to-Sheet;
                            Mobile Floating Primary Bar owns primary Remove BG / Send-to-Sheet;
                            Stage owns Instant Solid-BG, Manual Edit Lab, and Download PNG */}
                        <div
                          data-testid="cutout-stage-actions"
                          className="w-full max-w-lg flex flex-col gap-2"
                        >
                          <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              fullWidth
                              loading={activeCutoutJob?.status === 'running'}
                              disabled={
                                selectedItem.state === 'processing' ||
                                selectedItem.state === 'error' ||
                                activeCutoutJob?.status === 'running' ||
                                batchCutoutProgress !== null
                              }
                              onClick={() => void handleRemoveBackground('solid')}
                              icon={<Zap className="w-4 h-4 shrink-0 text-[var(--color-primary)]" />}
                              data-testid="solid-bg-quick-button"
                              className="px-2 text-[11px] sm:text-xs"
                            >
                              {ui.solidBgQuickAction}
                            </Button>

                            <Button
                              variant="secondary"
                              size="sm"
                              fullWidth
                              disabled={
                                selectedItem.state === 'processing' ||
                                selectedItem.state === 'error' ||
                                activeCutoutJob?.status === 'running' ||
                                batchCutoutProgress !== null
                              }
                              onClick={() => setLabInboxId(selectedItem.id)}
                              icon={<IconWand size={15} className="text-[var(--color-primary)]" />}
                              data-testid="cutout-stage-open-lab-button"
                              className="border-[var(--color-primary)]/40 bg-[var(--color-accent-soft)] text-[var(--color-primary)] px-2 text-[11px] sm:text-xs"
                            >
                              {ui.manualEditAction}
                            </Button>

                            <Button
                              variant="secondary"
                              size="sm"
                              fullWidth
                              disabled={
                                !selectedSticker ||
                                activeCutoutJob?.status === 'running' ||
                                batchCutoutProgress !== null
                              }
                              onClick={() => void handleDownloadCutoutPng()}
                              icon={<IconDownload size={15} />}
                              data-testid="cutout-download-png-button"
                              className="bg-[var(--color-slate)] hover:bg-[var(--color-slate-hover)] text-[var(--color-on-slate)] border-transparent px-2 text-[11px] sm:text-xs"
                            >
                              {t.studio.downloadPngAction}
                            </Button>
                          </div>

                          {inboxItems.length > 1 && batchTargetCount > 0 && (
                            <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
                              <Button
                                variant="secondary"
                                size="sm"
                                fullWidth
                                loading={batchCutoutProgress !== null}
                                disabled={batchCutoutProgress !== null}
                                onClick={() => void handleRemoveAllBackground('auto')}
                                icon={<IconScissors size={14} className="text-[var(--color-primary)]" />}
                                data-testid="cutout-remove-all-bg-button"
                                className="border-[var(--color-primary)]/35 px-2 text-[11px] sm:text-xs"
                              >
                                {batchCutoutProgress
                                  ? ui.batchCutoutProgressLabel
                                      .replace('{done}', String(batchCutoutProgress.completed))
                                      .replace('{total}', String(batchCutoutProgress.total))
                                  : `${ui.removeBgAllAction} (${batchTargetCount})`}
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                fullWidth
                                loading={batchCutoutProgress !== null}
                                disabled={batchCutoutProgress !== null}
                                onClick={() => void handleRemoveAllBackground('solid')}
                                icon={<Zap className="w-3.5 h-3.5 shrink-0 text-[var(--color-primary)]" />}
                                data-testid="cutout-solid-all-bg-button"
                                className="border-[var(--color-primary)]/35 px-2 text-[11px] sm:text-xs"
                              >
                                {batchCutoutProgress
                                  ? ui.batchCutoutProgressLabel
                                      .replace('{done}', String(batchCutoutProgress.completed))
                                      .replace('{total}', String(batchCutoutProgress.total))
                                  : `${ui.solidBgAllAction} (${batchTargetCount})`}
                              </Button>
                            </div>
                          )}

                          {batchCutoutProgress && (
                            <div
                              data-testid="stage-batch-cutout-progress"
                              className="rounded-[12px] border border-[var(--color-primary)]/35 bg-[var(--color-surface)] px-3 py-2"
                            >
                              <ProgressBar
                                value={Math.round(
                                  (batchCutoutProgress.completed /
                                    Math.max(1, batchCutoutProgress.total)) *
                                    100,
                                )}
                                label={ui.batchCutoutProgressLabel
                                  .replace('{done}', String(batchCutoutProgress.completed))
                                  .replace('{total}', String(batchCutoutProgress.total))}
                              />
                            </div>
                          )}

                          {inboxItems.length > 1 && selectedSticker && (
                            <Button
                              variant="secondary"
                              size="sm"
                              fullWidth
                              disabled={selectedItem.state === 'processing' || batchCutoutProgress !== null}
                              onClick={handleSendAndNext}
                              data-testid="cutout-send-and-next-button"
                              className="lg:hidden"
                            >
                              {t.studio.sendAndNextAction}
                            </Button>
                          )}
                        </div>

                        <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-1 sm:gap-2 text-xs text-[var(--color-text-muted)] text-center">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-[var(--color-text)]">
                              {selectedItem.name}
                            </span>
                            {selectedItem.width > 0 && selectedItem.height > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  dir="ltr"
                                  className="tabular-nums"
                                  data-testid="cutout-stage-dimensions"
                                >
                                  {(() => {
                                    const dims = resolveStickerPixelDims(selectedItem, selectedSticker ?? undefined);
                                    return `${dims.width} × ${dims.height} px`;
                                  })()}
                                </span>
                              </>
                            )}
                          </div>
                          <span className="hidden sm:inline" aria-hidden="true">
                            ·
                          </span>
                          <span>{t.studio.cutoutPreviewMeta}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="w-full max-w-md">
                        <EmptyState
                          illustration="cutout"
                          title={t.studio.stageCutoutTitle}
                          description={t.studio.stageCutoutDesc}
                          action={
                            <Button
                              variant="primary"
                              icon={<IconGallery size={17} />}
                              onClick={() => galleryInputRef.current?.click()}
                            >
                              {ui.emptyStageAddAction}
                            </Button>
                          }
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  activeSheet && (
                    <div className="flex-1 min-h-0 flex flex-col relative pb-0">
                      {!markUsedAreaMode && freeSpaceChips.length > 0 && (
                        <div
                          data-testid="free-space-chips"
                          className="shrink-0 px-3 sm:px-5 py-1.5 bg-[var(--color-bg)]/80 border-b border-[var(--color-border)] flex items-center gap-1.5 overflow-x-auto"
                        >
                          {freeSpaceChips.map((chip, idx) => {
                            const chipLabel = t.studio.addStickerHereChip
                              .replace('{name}', chip.stickerName)
                              .replace('{cm}', chip.maxEdgeCm.toFixed(1));
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                onClick={() => {
                                  setHoveredChipPocket(null);
                                  placeFreeSpaceSuggestion(chip);
                                  showToast(t.system.addedToSheetNotice, 'success');
                                }}
                                onMouseEnter={() =>
                                  setHoveredChipPocket({
                                    xMm: chip.pocketXMm,
                                    yMm: chip.pocketYMm,
                                    widthMm: chip.pocketWidthMm,
                                    heightMm: chip.pocketHeightMm,
                                  })
                                }
                                onMouseLeave={() => setHoveredChipPocket(null)}
                                onFocus={() =>
                                  setHoveredChipPocket({
                                    xMm: chip.pocketXMm,
                                    yMm: chip.pocketYMm,
                                    widthMm: chip.pocketWidthMm,
                                    heightMm: chip.pocketHeightMm,
                                  })
                                }
                                onBlur={() => setHoveredChipPocket(null)}
                                data-testid={`free-space-chip-${idx}`}
                                className="min-h-[38px] lg:min-h-[40px] px-3 rounded-[10px] border border-[var(--color-primary)]/35 bg-[var(--color-surface)] hover:bg-[var(--color-accent-soft)] active:scale-[0.98] text-xs font-semibold text-[var(--color-primary)] transition-[background-color,transform] cursor-pointer whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
                              >
                                <IconPlus size={14} />
                                <span>{chipLabel}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {!markUsedAreaMode && selectedPlacement && selectedPlacementIds.length > 1 && (
                        <div
                          data-testid="mobile-sheet-multi-strip"
                          className="lg:hidden shrink-0 px-2.5 py-1.5 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex items-center justify-between gap-2"
                        >
                          <span className="text-xs font-bold text-[var(--color-primary)]">
                            {ui.multiSelectedCount.replace('{n}', String(selectedPlacementIds.length))}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => selectPlacement(null)}
                              className="min-h-[34px] px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-semibold text-[var(--color-text)] cursor-pointer active:scale-95"
                            >
                              {ui.clearSelectionAction}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeletePlacementsWithUndo(selectedPlacementIds)}
                              className="min-h-[34px] px-2.5 rounded-[8px] bg-[var(--color-danger)] text-[var(--color-on-danger)] text-xs font-semibold cursor-pointer active:scale-95"
                            >
                              {ui.batchDeleteAction}
                            </button>
                          </div>
                        </div>
                      )}

                      {!markUsedAreaMode && selectedPlacement && selectedPlacementIds.length <= 1 && (
                        <div
                          data-testid="mobile-sheet-edge-strip"
                          className="lg:hidden shrink-0 px-2.5 py-1.5 bg-[var(--color-surface)] border-b border-[var(--color-border)] flex flex-col gap-1.5"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1 min-w-0">
                              <button
                                type="button"
                                disabled={selectedPlacement.locked || selectedPlacement.widthMm <= 10.5}
                                onClick={() => handleQuickResizeSelected(-5)}
                                aria-label={`${ui.inspectorSize} -5 ${t.studio.mmUnit}`}
                                data-testid="mobile-size-minus"
                                className="min-h-[36px] min-w-[36px] px-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-bold tabular-nums text-[var(--color-text)] cursor-pointer active:scale-95 disabled:opacity-45"
                              >
                                −5
                              </button>
                              <span
                                dir="ltr"
                                data-testid="mobile-sheet-selected-dims"
                                className="px-1.5 text-[11px] font-bold tabular-nums text-[var(--color-primary)] whitespace-nowrap"
                              >
                                {selectedPlacement.widthMm}×{selectedPlacement.heightMm}{' '}
                                {t.studio.mmUnit}
                              </span>
                              <button
                                type="button"
                                disabled={selectedPlacement.locked}
                                onClick={() => handleQuickResizeSelected(5)}
                                aria-label={`${ui.inspectorSize} +5 ${t.studio.mmUnit}`}
                                data-testid="mobile-size-plus"
                                className="min-h-[36px] min-w-[36px] px-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-bold tabular-nums text-[var(--color-text)] cursor-pointer active:scale-95 disabled:opacity-45"
                              >
                                +5
                              </button>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                disabled={selectedPlacement.locked}
                                onClick={() => rotatePlacement(selectedPlacement.id, 15)}
                                aria-label={`${t.studio.rotateRight} 15°`}
                                data-testid="mobile-sheet-rotate-15"
                                className="min-h-[36px] px-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[11px] font-semibold tabular-nums text-[var(--color-text)] cursor-pointer active:scale-95 disabled:opacity-45"
                              >
                                +15°
                              </button>
                              <button
                                type="button"
                                disabled={selectedPlacement.locked}
                                onClick={() => rotatePlacement(selectedPlacement.id, 90)}
                                aria-label={t.studio.rotateRight}
                                data-testid="mobile-sheet-rotate-90"
                                className="min-h-[36px] min-w-[36px] px-1.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-semibold text-[var(--color-text)] cursor-pointer active:scale-95 disabled:opacity-45"
                              >
                                ↻
                              </button>
                              <button
                                type="button"
                                onClick={() => setLabInboxId(selectedPlacement.inboxId)}
                                data-testid="mobile-sheet-manual-edit"
                                className="min-h-[36px] px-2 rounded-[8px] border border-[var(--color-primary)]/40 bg-[var(--color-accent-soft)] text-[var(--color-primary)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer active:scale-95 whitespace-nowrap"
                              >
                                <IconWand size={12} />
                                <span>{ui.manualEditAction}</span>
                              </button>
                              <button
                                type="button"
                                disabled={selectedPlacement.locked}
                                onClick={() => handleDeletePlacementWithUndo(selectedPlacement.id)}
                                aria-label={t.studio.deleteAction}
                                data-testid="mobile-sheet-delete-sticker"
                                className="min-h-[36px] min-w-[36px] rounded-[8px] text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] inline-flex items-center justify-center cursor-pointer active:scale-95 disabled:opacity-45"
                              >
                                <IconTrash size={14} />
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 min-w-0">
                            <span className="text-[11px] font-semibold text-[var(--color-text-muted)] whitespace-nowrap">
                              {ui.inspectorStyle} ({t.studio.mmUnit}):
                            </span>
                            <div className="grid grid-cols-4 gap-1 flex-1">
                              {QUICK_BORDER_PRESETS_MM.map((preset) => {
                                const placedItem = inboxItems.find(
                                  (i) => i.id === selectedPlacement.inboxId,
                                );
                                const placedSticker = stickerMap.get(selectedPlacement.inboxId);
                                const curBorder =
                                  selectedPlacement.whiteBorderMm ??
                                  resolveDefaultWhiteBorderMm(placedItem, placedSticker);
                                const active = Math.abs(curBorder - preset) < 0.05;
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    disabled={selectedPlacement.locked}
                                    onClick={() =>
                                      updatePlacement(selectedPlacement.id, {
                                        whiteBorderMm: preset,
                                      })
                                    }
                                    aria-pressed={active}
                                    data-testid={`mobile-sheet-border-${preset}`}
                                    className={`min-h-[32px] px-1.5 rounded-[8px] border text-[11px] font-semibold tabular-nums cursor-pointer active:scale-95 disabled:opacity-45 ${
                                      active
                                        ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                                        : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]'
                                    }`}
                                  >
                                    {preset === 0 ? ui.borderNone : preset}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="flex-1 min-h-0 flex flex-col relative">
                        <SheetCanvas
                          sheet={activeSheet}
                          inboxItems={inboxItems}
                          stickers={stickers}
                          selectedPlacementId={selectedPlacementId}
                          selectedPlacementIds={selectedPlacementIds}
                          highlightedPocket={hoveredChipPocket}
                          hasTopOverlay={markUsedAreaMode || Boolean(sheetOverflowReport && sheetOverflowReport.sheetId === activeSheet.id)}
                          markUsedAreaMode={markUsedAreaMode}
                          onSelectPlacement={selectPlacement}
                          onSelectPlacementsGroup={selectPlacementsGroup}
                          onUpdatePlacement={updatePlacement}
                          onUpdatePlacementsBatch={updatePlacementsBatch}
                          onEnlargeEnd={handleEnlargeFit}
                          onDoubleTapPlacement={(inboxId) => setLabInboxId(inboxId)}
                          onAddUsedArea={addUsedArea}
                          onRemoveUsedArea={removeUsedArea}
                        />

                        {sheetOverflowReport && sheetOverflowReport.sheetId === activeSheet.id && (
                          <div className="pointer-events-none absolute inset-x-3 sm:inset-x-5 top-2 z-30 flex justify-center">
                            <section
                              role="region"
                              aria-label={ui.overflowAdvisorTitle}
                              data-testid="sheet-overflow-advisor"
                              className="pointer-events-auto w-full max-w-lg max-h-[65vh] overflow-y-auto rounded-[16px] border border-[var(--color-warn-border)] bg-[var(--color-surface)] p-3 shadow-[var(--shadow-elevated)] flex flex-col gap-2"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex flex-col gap-0.5">
                                  <h3 className="text-xs sm:text-sm font-bold text-[var(--color-text)] leading-snug">
                                    {ui.overflowAdvisorTitle}
                                  </h3>
                                  <p className="text-[11px] text-[var(--color-text-muted)] truncate">
                                    {sheetOverflowReport.stickerName}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={clearOverflowReport}
                                  aria-label={t.studio.closeDialog}
                                  data-testid="overflow-dismiss"
                                  className="min-h-[36px] min-w-[36px] rounded-[10px] text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)] inline-flex items-center justify-center shrink-0 cursor-pointer"
                                >
                                  <IconClose size={15} />
                                </button>
                              </div>

                              <div className="grid grid-cols-2 gap-2">
                                <div className="rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2.5 py-1.5 flex flex-col gap-0.5">
                                  <span className="text-[10px] text-[var(--color-text-muted)]">
                                    {ui.overflowRequestedLabel}
                                  </span>
                                  <span
                                    dir="ltr"
                                    data-testid="overflow-requested-dims"
                                    className="text-xs font-bold tabular-nums text-[var(--color-text)]"
                                  >
                                    {sheetOverflowReport.requestedWidthMm} ×{' '}
                                    {sheetOverflowReport.requestedHeightMm} {t.studio.mmUnit}
                                  </span>
                                </div>
                                <div className="rounded-[10px] border border-[var(--color-primary)]/35 bg-[var(--color-accent-soft)] px-2.5 py-1.5 flex flex-col gap-0.5">
                                  <span className="text-[10px] text-[var(--color-primary)]">
                                    {sheetOverflowReport.requestedWidthMm >
                                      sheetOverflowReport.maxPageWidthMm + 0.5 ||
                                    sheetOverflowReport.requestedHeightMm >
                                      sheetOverflowReport.maxPageHeightMm + 0.5
                                      ? ui.overflowSinglePageMaxLabel
                                      : ui.overflowMaxFitLabel}
                                  </span>
                                  <span
                                    dir="ltr"
                                    data-testid="overflow-max-fit-dims"
                                    className="text-xs font-bold tabular-nums text-[var(--color-primary)]"
                                  >
                                    {sheetOverflowReport.requestedWidthMm >
                                      sheetOverflowReport.maxPageWidthMm + 0.5 ||
                                    sheetOverflowReport.requestedHeightMm >
                                      sheetOverflowReport.maxPageHeightMm + 0.5
                                      ? `${sheetOverflowReport.maxPageWidthMm} × ${sheetOverflowReport.maxPageHeightMm}`
                                      : `${sheetOverflowReport.maxFitWidthMm} × ${sheetOverflowReport.maxFitHeightMm}`}{' '}
                                    {t.studio.mmUnit}
                                  </span>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={isPacking}
                                  onClick={() =>
                                    void applyOverflowFitSize({ sheetPrefix: t.studio.sheetPrefix })
                                  }
                                  data-testid="overflow-apply-fit-size"
                                  className="text-xs"
                                >
                                  {ui.overflowApplyFitAction
                                    .replace('{w}', String(sheetOverflowReport.maxFitWidthMm))
                                    .replace('{h}', String(sheetOverflowReport.maxFitHeightMm))}
                                </Button>
                                {sheetOverflowReport.fitsSingleSheetWithRemoval &&
                                  sheetOverflowReport.smallestRemovalIds.length > 0 && (
                                    <Button
                                      variant="danger"
                                      size="sm"
                                      disabled={isPacking}
                                      onClick={() =>
                                        void removeSmallestToFit({
                                          sheetPrefix: t.studio.sheetPrefix,
                                        })
                                      }
                                      data-testid="overflow-remove-smallest"
                                      className="text-xs"
                                    >
                                      {ui.overflowRemoveSmallestAction.replace(
                                        '{n}',
                                        String(sheetOverflowReport.smallestRemovalIds.length),
                                      )}
                                    </Button>
                                  )}
                              </div>
                            </section>
                          </div>
                        )}

                        {markUsedAreaMode && (
                          <div
                            data-testid="mark-used-area-banner"
                            className="pointer-events-none absolute inset-x-3 top-2 lg:top-8 z-20 flex justify-center"
                          >
                            <div className="pointer-events-auto rounded-[14px] border border-[var(--color-warn-border)] bg-[var(--color-warn-soft)] frosted-panel px-3.5 py-2 shadow-[var(--shadow-subtle)] flex items-center gap-2.5 text-xs font-semibold text-[var(--color-text)]">
                              <span>{t.studio.markUsedAreaHint}</span>
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => setMarkUsedAreaMode(false)}
                                data-testid="mark-used-area-done"
                              >
                                {t.studio.stopMarkingUsedAction}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>

                      {activeSheet.placements.length === 0 && (
                        <div className="pointer-events-none absolute inset-x-4 top-4 lg:top-10 flex justify-center">
                          <div className="pointer-events-auto max-w-md rounded-[20px] frosted-panel border border-[var(--color-border)] px-4 py-3 shadow-[var(--shadow-subtle)] flex flex-col sm:flex-row items-center gap-3 text-center sm:text-start">
                            <p className="text-xs sm:text-sm text-[var(--color-text-muted)]">
                              {t.studio.emptySheetHint}
                            </p>
                            {readyCount > 0 && (
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => addAllReadyToSheet(packCallbacks)}
                                data-testid="stage-add-all-button"
                              >
                                {t.studio.addAllToSheet}
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                )}
              </div>
            </div>
          </main>

          {/* PHONE CONTEXTUAL PRIMARY ACTION BAR ABOVE FLOATING DOCK */}
          <div
            style={{ bottom: 'calc(112px + env(safe-area-inset-bottom, 0px))' }}
            className="lg:hidden fixed inset-x-4 z-20 flex justify-center pointer-events-none"
          >
            <div className="pointer-events-auto shadow-[var(--shadow-elevated)] rounded-[14px]">
              <Button
                variant="primary"
                size="md"
                loading={phonePrimaryAction.loading}
                disabled={phonePrimaryAction.disabled}
                icon={phonePrimaryAction.icon}
                onClick={phonePrimaryAction.onClick}
                data-testid="phone-primary-action-bar"
                className="px-5"
              >
                {phonePrimaryAction.label}
              </Button>
            </div>
          </div>

          <StudioDock
            activeTab={activeTab}
            markUsedAreaMode={markUsedAreaMode}
            paperUsedPct={paperStats.paperUsedPct}
            miniSheetRef={miniSheetRef}
            onToggleMarkUsedArea={() => setMarkUsedAreaMode((v) => !v)}
            onRemoveBackground={() => void handleRemoveBackground('auto')}
            onRemoveAllBackground={() => void handleRemoveAllBackground('auto')}
            onOpenCutoutLabForInbox={(inboxId) => setLabInboxId(inboxId)}
            onSendToSheet={handleSendSelectedToSheet}
            onSendAndNext={handleSendAndNext}
            onOpenExport={() => setIsExportOpen(true)}
            onDeletePlacementWithUndo={handleDeletePlacementWithUndo}
            onDeletePlacementsWithUndo={handleDeletePlacementsWithUndo}
            onClearUsedAreasWithUndo={handleClearUsedAreasWithUndo}
          />
        </div>
      </div>

      {/* MOBILE MENU SHEET */}
      <ModalShell
        open={isMobileMenuOpen}
        onClose={() => setIsMobileMenuOpen(false)}
        title={ui.menuTitle}
        closeLabel={t.studio.closeDialog}
        maxWidthClass="max-w-md"
        testId="mobile-menu-modal"
      >
        <div className="flex flex-col gap-2">
          <Button
            variant="secondary"
            fullWidth
            icon={<IconHome size={18} />}
            onClick={() => {
              setIsMobileMenuOpen(false);
              onBackHome();
            }}
            className="justify-start"
          >
            {t.nav.backToWelcome}
          </Button>
          <Button
            variant="secondary"
            fullWidth
            icon={<IconLibrary size={18} className="text-[var(--color-primary)]" />}
            onClick={() => {
              setIsMobileMenuOpen(false);
              setIsLibraryOpen(true);
            }}
            className="justify-between"
          >
            <span>{t.studio.libraryAction}</span>
            {stickers.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-[var(--color-accent-soft)] text-[var(--color-primary)] text-xs font-bold tabular-nums">
                {stickers.length}
              </span>
            )}
          </Button>
          <Button
            variant="secondary"
            fullWidth
            icon={<IconProjects size={18} className="text-[var(--color-primary)]" />}
            onClick={() => {
              setIsMobileMenuOpen(false);
              setIsTemplatesOpen(true);
            }}
            className="justify-start"
          >
            {t.studio.templatesAction}
          </Button>
          <Button
            variant="secondary"
            fullWidth
            icon={<IconLabels size={18} className="text-[var(--color-primary)]" />}
            onClick={() => {
              setIsMobileMenuOpen(false);
              setIsLabelsOpen(true);
            }}
            className="justify-start"
          >
            {t.studio.textLabelsAction}
          </Button>
          <Button
            variant="secondary"
            fullWidth
            icon={<IconBackup size={18} className="text-[var(--color-primary)]" />}
            onClick={() => {
              setIsMobileMenuOpen(false);
              setIsBackupOpen(true);
            }}
            className="justify-start"
          >
            {ui.backupTitle}
          </Button>
          <Button
            variant="secondary"
            fullWidth
            icon={<IconSettings size={18} />}
            onClick={() => {
              setIsMobileMenuOpen(false);
              setIsSettingsOpen(true);
            }}
            className="justify-start"
          >
            {ui.settingsTitle}
          </Button>
          <div className="pt-2.5 mt-1 border-t border-[var(--color-border)] flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[var(--color-text-muted)]">
              {t.nav.languageLabel}
            </span>
            <LanguageSwitcher fullWidth />
          </div>
        </div>
      </ModalShell>

      {/* BACKUP & RESTORE MODAL */}
      <ModalShell
        open={isBackupOpen}
        onClose={() => setIsBackupOpen(false)}
        title={ui.backupTitle}
        subtitle={ui.backupDesc}
        closeLabel={t.studio.closeDialog}
        maxWidthClass="max-w-md"
        testId="backup-modal"
      >
        <div className="flex flex-col gap-3">
          <Button
            variant="primary"
            fullWidth
            icon={<IconDownload size={17} />}
            onClick={() => {
              void exportBackupZip().then(() => {
                showToast(t.system.backupExportedNotice, 'success');
              });
            }}
            data-testid="export-backup-zip-button"
          >
            {t.studio.backupZipAction}
          </Button>
          <Button
            variant="secondary"
            fullWidth
            icon={<IconUpload size={17} />}
            onClick={() => restoreInputRef.current?.click()}
            data-testid="restore-backup-zip-button"
          >
            {t.studio.restoreZipAction}
          </Button>
        </div>
      </ModalShell>

      <SettingsModal open={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />

      <ExportModal
        open={isExportOpen}
        onClose={() => setIsExportOpen(false)}
        sheets={project.sheets}
        activeSheetId={project.activeSheetId}
        inboxItems={inboxItems}
        stickers={stickers}
      />

      <CutoutLabModal
        open={labInboxId !== null}
        inboxItem={labInboxItem}
        sticker={labSticker}
        whiteBorderMm={
          labInboxItem
            ? resolveDefaultWhiteBorderMm(labInboxItem, labSticker ?? undefined)
            : undefined
        }
        onChangeWhiteBorder={
          labInboxItem
            ? (mm) => void setCutoutWhiteBorder(labInboxItem.id, mm)
            : undefined
        }
        onClose={() => setLabInboxId(null)}
        onApply={async (res) => {
          await applyPrecisionCutoutResult(res);
          showToast(t.system.cutoutLabAppliedNotice, 'success');
        }}
      />

      <TextLabelsModal open={isLabelsOpen} onClose={() => setIsLabelsOpen(false)} />
      <TemplatesModal open={isTemplatesOpen} onClose={() => setIsTemplatesOpen(false)} />
      <MyStickersDrawer open={isLibraryOpen} onClose={() => setIsLibraryOpen(false)} />
    </div>
  );
}
