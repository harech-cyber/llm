import { useEffect, useMemo, useRef, useState } from 'react';
import type { InboxRecord, SheetPageRecord, SheetStickerPlacement } from '../db/models';
import { useI18n } from '../i18n/I18nContext';
import { getUiCopy } from '../i18n/uiCopy';
import { useStudioStore } from '../store/studioStore';
import { computeContourCollisions, type ContourMaskInput } from '../utils/contourPacker';
import {
  MIN_STICKER_MM,
  computeEffectiveDpi,
  getPageDimensionsMm,
  type PageOrientation,
  type PaperSizeId,
} from '../utils/sheetGeometry';
import {
  extractContourMaskFromBlob,
  getCachedContourMaskSync,
  resolveDefaultWhiteBorderMm,
  resolveStickerPixelDims,
  resolveStickerSourceBlob,
} from '../utils/stickerRenderCache';
import { useToast } from './ToastContext';
import {
  Button,
  EmptyState,
  IconClose,
  IconTrash,
  IconWand,
  SegmentedControl,
  Slider,
  Stepper,
  Switch,
} from './ui';

export type InspectorTabId = 'size' | 'style' | 'arrange' | 'all';

interface SheetControlsPanelProps {
  readonly sheet: SheetPageRecord;
  readonly inboxItems: readonly InboxRecord[];
  readonly selectedPlacement: SheetStickerPlacement | null;
  readonly selectedPlacementIds?: readonly string[];
  readonly activeInspectorTab?: InspectorTabId;
  readonly markUsedAreaMode?: boolean;
  readonly onToggleMarkUsedArea?: () => void;
  readonly onOpenCutoutLabForInbox?: (inboxId: string) => void;
  readonly onDeletePlacementWithUndo?: (placementId: string) => void;
  readonly onDeletePlacementsWithUndo?: (placementIds: readonly string[]) => void;
  readonly onClearUsedAreasWithUndo?: () => void;
}

const BORDER_PRESETS_MM = [0, 2, 3, 5] as const;

export function SheetControlsPanel({
  sheet,
  inboxItems,
  selectedPlacement,
  selectedPlacementIds = [],
  activeInspectorTab = 'all',
  markUsedAreaMode = false,
  onToggleMarkUsedArea,
  onOpenCutoutLabForInbox,
  onDeletePlacementWithUndo,
  onDeletePlacementsWithUndo,
  onClearUsedAreasWithUndo,
}: SheetControlsPanelProps) {
  const { locale, t } = useI18n();
  const ui = getUiCopy(locale);
  const { showToast } = useToast();

  const stickers = useStudioStore((s) => s.stickers);
  const leftoverPresets = useStudioStore((s) => s.project.leftoverPresets ?? []);
  const isPacking = useStudioStore((s) => s.isPacking);
  const updateActiveSheetSetup = useStudioStore((s) => s.updateActiveSheetSetup);
  const selectPlacement = useStudioStore((s) => s.selectPlacement);
  const updatePlacement = useStudioStore((s) => s.updatePlacement);
  const rotatePlacement = useStudioStore((s) => s.rotatePlacement);
  const rotatePlacements = useStudioStore((s) => s.rotatePlacements);
  const duplicatePlacement = useStudioStore((s) => s.duplicatePlacement);
  const duplicatePlacements = useStudioStore((s) => s.duplicatePlacements);
  const deletePlacement = useStudioStore((s) => s.deletePlacement);
  const deletePlacements = useStudioStore((s) => s.deletePlacements);
  const toggleLockPlacement = useStudioStore((s) => s.toggleLockPlacement);
  const toggleLockPlacements = useStudioStore((s) => s.toggleLockPlacements);
  const toggleLockOrientation = useStudioStore((s) => s.toggleLockOrientation);
  const setPlacementsWhiteBorder = useStudioStore((s) => s.setPlacementsWhiteBorder);
  const toggleSheetCutGuides = useStudioStore((s) => s.toggleSheetCutGuides);
  const setStickerCopies = useStudioStore((s) => s.setStickerCopies);
  const addAllReadyToSheet = useStudioStore((s) => s.addAllReadyToSheet);
  const fitOrRepackAfterEnlarge = useStudioStore((s) => s.fitOrRepackAfterEnlarge);
  const growSelectedToFill = useStudioStore((s) => s.growSelectedToFill);
  const scaleAllToFillSheet = useStudioStore((s) => s.scaleAllToFillSheet);
  const removeUsedArea = useStudioStore((s) => s.removeUsedArea);
  const clearUsedAreas = useStudioStore((s) => s.clearUsedAreas);
  const saveRemainingPaperPreset = useStudioStore((s) => s.saveRemainingPaperPreset);
  const applyLeftoverPreset = useStudioStore((s) => s.applyLeftoverPreset);
  const deleteLeftoverPreset = useStudioStore((s) => s.deleteLeftoverPreset);

  const enlargeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingEnlargeIdRef = useRef<string | null>(null);
  const [maskVersion, setMaskVersion] = useState(0);
  const [leftoverName, setLeftoverName] = useState('');

  useEffect(() => {
    return () => {
      if (enlargeTimerRef.current) {
        clearTimeout(enlargeTimerRef.current);
      }
    };
  }, []);

  const packCallbacks = useMemo(
    () => ({
      sheetPrefix: t.studio.sheetPrefix,
      onRepacked: () => showToast(t.system.stableRepackedNotice, 'info'),
    }),
    [t.studio.sheetPrefix, t.system.stableRepackedNotice, showToast],
  );

  const page = useMemo(
    () => getPageDimensionsMm(sheet.paperSize, sheet.orientation),
    [sheet.paperSize, sheet.orientation],
  );

  const stickerMap = useMemo(() => new Map(stickers.map((s) => [s.inboxId, s])), [stickers]);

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

  const collisions = useMemo(() => {
    void maskVersion;
    const masks = new Map<string, ContourMaskInput>();
    for (const item of inboxItems) {
      const blob = resolveStickerSourceBlob(item, stickerMap.get(item.id));
      const cached = getCachedContourMaskSync(blob);
      if (cached) {
        masks.set(item.id, cached);
      }
    }
    return computeContourCollisions(
      sheet.placements,
      masks,
      page.widthMm,
      page.heightMm,
      sheet.marginMm,
      0.5,
      sheet.usedAreas ?? [],
    );
  }, [
    sheet.placements,
    sheet.usedAreas,
    inboxItems,
    stickerMap,
    page.widthMm,
    page.heightMm,
    sheet.marginMm,
    maskVersion,
  ]);

  const selectedInbox = selectedPlacement
    ? inboxItems.find((i) => i.id === selectedPlacement.inboxId) ?? null
    : null;
  const selectedSticker = selectedInbox ? stickerMap.get(selectedInbox.id) : undefined;
  const selectedWhiteBorderMm = selectedPlacement
    ? selectedPlacement.whiteBorderMm ??
      resolveDefaultWhiteBorderMm(selectedInbox ?? undefined, selectedSticker)
    : 0;
  const selectedCollision = selectedPlacement ? collisions[selectedPlacement.id] : undefined;
  const selectedCopyCount = selectedPlacement
    ? sheet.placements.filter((p) => p.inboxId === selectedPlacement.inboxId).length
    : 0;

  const dpiInfo =
    selectedPlacement && selectedInbox
      ? (() => {
          const dims = resolveStickerPixelDims(selectedInbox, selectedSticker);
          return computeEffectiveDpi(
            dims.width,
            dims.height,
            selectedPlacement.widthMm,
            selectedPlacement.heightMm,
          );
        })()
      : null;

  const selectedGroupPlacements = useMemo(() => {
    const idSet = new Set(selectedPlacementIds);
    return sheet.placements.filter((p) => idSet.has(p.id));
  }, [sheet.placements, selectedPlacementIds]);

  const isMultiSelected = selectedGroupPlacements.length > 1;
  const selectedGroupIds = useMemo(
    () => selectedGroupPlacements.map((p) => p.id),
    [selectedGroupPlacements],
  );
  const hasUnlockedInGroup = selectedGroupPlacements.some((p) => !p.locked);
  const allLockedInGroup =
    selectedGroupPlacements.length > 0 && selectedGroupPlacements.every((p) => p.locked);

  const readyCount = inboxItems.filter(
    (item) => item.state === 'ready' || item.state === 'cutout_done',
  ).length;

  const scheduleEnlargeCheck = (placementId: string) => {
    pendingEnlargeIdRef.current = placementId;
    if (enlargeTimerRef.current) {
      clearTimeout(enlargeTimerRef.current);
    }
    enlargeTimerRef.current = setTimeout(() => {
      enlargeTimerRef.current = null;
      const targetId = pendingEnlargeIdRef.current;
      pendingEnlargeIdRef.current = null;
      if (targetId) {
        void fitOrRepackAfterEnlarge(targetId, { sheetPrefix: t.studio.sheetPrefix }).then(
          (outcome) => {
            if (outcome === 'repacked') {
              showToast(ui.enlargeSavedHint, 'info');
            }
          },
        );
      }
    }, 500);
  };

  const flushEnlargeCheck = () => {
    if (enlargeTimerRef.current) {
      clearTimeout(enlargeTimerRef.current);
      enlargeTimerRef.current = null;
    }
    const targetId = pendingEnlargeIdRef.current;
    pendingEnlargeIdRef.current = null;
    if (targetId) {
      void fitOrRepackAfterEnlarge(targetId, { sheetPrefix: t.studio.sheetPrefix }).then(
        (outcome) => {
          if (outcome === 'repacked') {
            showToast(ui.enlargeSavedHint, 'info');
          }
        },
      );
    }
  };

  const handleWidthChange = (raw: string) => {
    if (!selectedPlacement || selectedPlacement.locked) return;
    const val = Number.parseFloat(raw);
    if (!Number.isFinite(val)) return;
    const nextW = Math.max(MIN_STICKER_MM, Math.round(val * 10) / 10);
    const enlarged = nextW > selectedPlacement.widthMm + 0.05;
    if (selectedPlacement.aspectLocked && selectedPlacement.widthMm > 0) {
      const ratio = selectedPlacement.heightMm / selectedPlacement.widthMm;
      const nextH = Math.max(MIN_STICKER_MM, Math.round(nextW * ratio * 10) / 10);
      updatePlacement(selectedPlacement.id, { widthMm: nextW, heightMm: nextH });
    } else {
      updatePlacement(selectedPlacement.id, { widthMm: nextW });
    }
    if (enlarged) {
      scheduleEnlargeCheck(selectedPlacement.id);
    }
  };

  const handleHeightChange = (raw: string) => {
    if (!selectedPlacement || selectedPlacement.locked) return;
    const val = Number.parseFloat(raw);
    if (!Number.isFinite(val)) return;
    const nextH = Math.max(MIN_STICKER_MM, Math.round(val * 10) / 10);
    const enlarged = nextH > selectedPlacement.heightMm + 0.05;
    if (selectedPlacement.aspectLocked && selectedPlacement.heightMm > 0) {
      const ratio = selectedPlacement.widthMm / selectedPlacement.heightMm;
      const nextW = Math.max(MIN_STICKER_MM, Math.round(nextH * ratio * 10) / 10);
      updatePlacement(selectedPlacement.id, { widthMm: nextW, heightMm: nextH });
    } else {
      updatePlacement(selectedPlacement.id, { heightMm: nextH });
    }
    if (enlarged) {
      scheduleEnlargeCheck(selectedPlacement.id);
    }
  };

  const showSize = activeInspectorTab === 'all' || activeInspectorTab === 'size';
  const showStyle = activeInspectorTab === 'all' || activeInspectorTab === 'style';
  const showArrange = activeInspectorTab === 'all' || activeInspectorTab === 'arrange';

  const inspectorHeaderCard = selectedPlacement && (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-[var(--color-text)] truncate">
          {selectedInbox?.name ?? t.studio.stickerInspectorTitle}
        </h3>
        {dpiInfo && (
          <span
            data-testid="inspector-dpi-badge"
            className={`text-xs font-semibold tabular-nums whitespace-nowrap px-2 py-0.5 rounded-[8px] border ${
              dpiInfo.quality === 'good'
                ? 'border-[var(--color-primary)]/25 bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                : dpiInfo.quality === 'fair'
                  ? 'border-[var(--color-warn-border)] bg-[var(--color-warn-soft)] text-[var(--color-text)]'
                  : 'border-[var(--color-danger)] bg-[var(--color-surface)] text-[var(--color-danger)]'
            }`}
          >
            {dpiInfo.dpi} {t.studio.dpiUnit}
          </span>
        )}
      </div>

      {dpiInfo && (
        <p className="text-xs text-[var(--color-text-muted)]">
          {dpiInfo.quality === 'good'
            ? t.studio.dpiQualityGood
            : dpiInfo.quality === 'fair'
              ? t.studio.dpiQualityFair
              : t.studio.dpiQualityLow}
        </p>
      )}

      {(selectedCollision?.overlapping || selectedCollision?.outOfMargin) && (
        <div
          role="status"
          data-testid="sticker-collision-warning"
          className="rounded-[10px] border border-[var(--color-danger)] bg-[var(--color-surface)] px-3 py-2 text-xs font-semibold text-[var(--color-danger)]"
        >
          {selectedCollision.overlapping
            ? t.studio.collisionWarning
            : t.studio.outsideMarginWarning}
        </div>
      )}

      {selectedPlacement.locked && (
        <p className="text-xs font-medium text-[var(--color-text-muted)]">
          {t.studio.lockedNotice}
        </p>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {/* Quick Add Ready Photos */}
      {(showSize || showStyle) && readyCount > 0 && (
        <Button
          variant="primary"
          fullWidth
          onClick={() => addAllReadyToSheet(packCallbacks)}
          data-testid="add-all-to-sheet-button"
        >
          {t.studio.addAllToSheet}
        </Button>
      )}

      {/* Multi-Selection Group Toolbar */}
      {isMultiSelected && (
        <section
          aria-label={ui.multiSelectedCount.replace('{n}', String(selectedGroupPlacements.length))}
          data-testid="multi-select-panel"
          className="rounded-[14px] bg-[var(--color-surface)] border border-[var(--color-primary)]/45 p-3.5 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span
              data-testid="multi-select-count"
              className="text-xs sm:text-sm font-bold text-[var(--color-primary)]"
            >
              {ui.multiSelectedCount.replace('{n}', String(selectedGroupPlacements.length))}
            </span>
            <button
              type="button"
              onClick={() => selectPlacement(null)}
              data-testid="multi-select-clear"
              className="min-h-[36px] px-2.5 rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-semibold text-[var(--color-text)] hover:border-[var(--color-primary)] cursor-pointer active:scale-95"
            >
              {ui.clearSelectionAction}
            </button>
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {[-90, -15, 15, 90].map((delta) => (
              <button
                key={delta}
                type="button"
                disabled={!hasUnlockedInGroup}
                onClick={() => rotatePlacements(selectedGroupIds, delta)}
                data-testid={`multi-rotate-${delta}`}
                className="min-h-[40px] rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
              >
                {delta > 0 ? `+${delta}°` : `${delta}°`}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
              {ui.stickerBorderTitle}
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {BORDER_PRESETS_MM.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={!hasUnlockedInGroup}
                  onClick={() => setPlacementsWhiteBorder(selectedGroupIds, preset)}
                  data-testid={`multi-border-preset-${preset}`}
                  className="min-h-[38px] rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-xs font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
                >
                  {preset === 0 ? ui.borderNone : `${preset} ${t.studio.mmUnit}`}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => duplicatePlacements(selectedGroupIds, packCallbacks)}
              data-testid="multi-duplicate-button"
            >
              {t.studio.duplicateAction}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              aria-pressed={allLockedInGroup}
              onClick={() => toggleLockPlacements(selectedGroupIds)}
              data-testid="multi-lock-button"
            >
              {allLockedInGroup ? t.studio.unlockAction : t.studio.lockAction}
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={!hasUnlockedInGroup}
              onClick={() => {
                if (onDeletePlacementsWithUndo) {
                  onDeletePlacementsWithUndo(selectedGroupIds);
                } else {
                  deletePlacements(selectedGroupIds);
                }
              }}
              data-testid="multi-delete-button"
            >
              {ui.batchDeleteAction}
            </Button>
          </div>
        </section>
      )}

      {/* Selected Sticker Section */}
      {selectedPlacement && !isMultiSelected ? (
        <section
          aria-label={t.studio.stickerInspectorTitle}
          data-testid="sticker-inspector"
          className="rounded-[14px] bg-[var(--color-surface)] border border-[var(--color-border)] p-3.5 flex flex-col gap-3.5"
        >
          {inspectorHeaderCard}

          {/* SIZE TAB CONTROLS */}
          {showSize && (
            <>
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
                <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
                  <span>{t.studio.widthMmLabel}</span>
                  <input
                    type="number"
                    min={MIN_STICKER_MM}
                    step="0.5"
                    disabled={selectedPlacement.locked}
                    value={selectedPlacement.widthMm}
                    onChange={(e) => handleWidthChange(e.target.value)}
                    onBlur={flushEnlargeCheck}
                    data-testid="sticker-width-input"
                    className="min-h-[44px] w-full px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm font-medium text-[var(--color-text)] tabular-nums disabled:opacity-50"
                  />
                </label>

                <button
                  type="button"
                  onClick={() =>
                    updatePlacement(selectedPlacement.id, {
                      aspectLocked: !selectedPlacement.aspectLocked,
                    })
                  }
                  aria-pressed={selectedPlacement.aspectLocked}
                  aria-label={t.studio.aspectLockLabel}
                  data-testid="sticker-aspect-lock"
                  className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-[10px] border active:scale-95 transition-[color,background-color,border-color,transform] cursor-pointer ${
                    selectedPlacement.aspectLocked
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                      : 'border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]'
                  }`}
                >
                  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                    <path
                      d="M8.5 11.5L11.5 8.5M7 13L5.5 14.5C4.1 15.9 4.1 18.1 5.5 19.5C6.9 20.9 9.1 20.9 10.5 19.5L12 18M13 7L14.5 5.5C15.9 4.1 15.9 1.9 14.5 0.5C13.1 -0.9 10.9 -0.9 9.5 0.5L8 2"
                      transform="translate(0 0) scale(0.88) translate(1 1)"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>

                <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
                  <span>{t.studio.heightMmLabel}</span>
                  <input
                    type="number"
                    min={MIN_STICKER_MM}
                    step="0.5"
                    disabled={selectedPlacement.locked}
                    value={selectedPlacement.heightMm}
                    onChange={(e) => handleHeightChange(e.target.value)}
                    onBlur={flushEnlargeCheck}
                    data-testid="sticker-height-input"
                    className="min-h-[44px] w-full px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm font-medium text-[var(--color-text)] tabular-nums disabled:opacity-50"
                  />
                </label>
              </div>

              <button
                type="button"
                disabled={selectedPlacement.locked || isPacking}
                onClick={() => {
                  void growSelectedToFill(selectedPlacement.id).then((grew) => {
                    showToast(
                      grew ? t.system.growToFillDoneNotice : t.system.growToFillMaxedNotice,
                      grew ? 'success' : 'info',
                    );
                  });
                }}
                data-testid="sticker-grow-to-fill"
                className="min-h-[44px] w-full px-3 rounded-[10px] border border-[var(--color-primary)]/40 bg-[var(--color-accent-soft)] hover:bg-[var(--color-accent-soft)]/80 active:scale-[0.98] text-xs font-semibold text-[var(--color-primary)] disabled:opacity-45 disabled:pointer-events-none transition-[background-color,transform] cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <span>{t.studio.growToFillAction}</span>
              </button>
            </>
          )}

          {/* STICKER WHITE BORDER CONTROLS (surfaced immediately on Size tab AND Edges tab!) */}
          {(showSize || showStyle) && (
            <div className="flex flex-col gap-1.5 pt-1 border-t border-[var(--color-border)]/70">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--color-text-muted)]">
                  {ui.stickerBorderTitle}
                </span>
                <span className="text-xs font-semibold tabular-nums text-[var(--color-primary)]">
                  {selectedWhiteBorderMm} {t.studio.mmUnit}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {BORDER_PRESETS_MM.map((preset) => {
                  const active = Math.abs(selectedWhiteBorderMm - preset) < 0.05;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={selectedPlacement.locked}
                      onClick={() =>
                        updatePlacement(selectedPlacement.id, { whiteBorderMm: preset })
                      }
                      aria-pressed={active}
                      data-testid={`sticker-border-preset-${preset}`}
                      className={`min-h-[42px] rounded-[10px] border text-xs font-semibold tabular-nums active:scale-[0.97] transition-[color,background-color,border-color,transform] cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
                        active
                          ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:border-[var(--color-primary)]/40'
                      }`}
                    >
                      {preset === 0 ? ui.borderNone : `${preset} ${t.studio.mmUnit}`}
                    </button>
                  );
                })}
              </div>

              {onOpenCutoutLabForInbox && selectedInbox && (
                <button
                  type="button"
                  onClick={() => onOpenCutoutLabForInbox(selectedInbox.id)}
                  data-testid="sheet-sticker-edit-cutout-button"
                  className="mt-1 min-h-[40px] w-full px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-surface-2)] hover:bg-[var(--color-hover-bg)] text-xs font-semibold text-[var(--color-text)] inline-flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] transition-[background-color,transform]"
                >
                  <IconWand size={14} className="text-[var(--color-primary)]" />
                  <span>{ui.manualEditAction}</span>
                </button>
              )}
            </div>
          )}

          {/* ARRANGE TAB CONTROLS */}
          {showArrange && (
            <>
              <div className="flex flex-col gap-2.5">
                <Slider
                  id="sticker-rotation-slider"
                  label={ui.freeAngleLabel}
                  value={Math.round(selectedPlacement.rotationDeg)}
                  min={0}
                  max={359}
                  step={1}
                  valueSuffix="°"
                  disabled={selectedPlacement.locked}
                  testId="sticker-rotation-slider"
                  valueTestId="sticker-rotation-value"
                  onChangeValue={(nextDeg) =>
                    updatePlacement(selectedPlacement.id, { rotationDeg: nextDeg })
                  }
                />

                <div className="grid grid-cols-5 gap-1">
                  <button
                    type="button"
                    disabled={selectedPlacement.locked}
                    onClick={() => rotatePlacement(selectedPlacement.id, -90)}
                    aria-label={t.studio.rotateLeft}
                    data-testid="sticker-rotate-left"
                    className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[11px] font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
                  >
                    -90°
                  </button>
                  <button
                    type="button"
                    disabled={selectedPlacement.locked}
                    onClick={() => rotatePlacement(selectedPlacement.id, -15)}
                    data-testid="sticker-rotate-minus15"
                    className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[11px] font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
                  >
                    -15°
                  </button>
                  <button
                    type="button"
                    disabled={selectedPlacement.locked}
                    onClick={() => updatePlacement(selectedPlacement.id, { rotationDeg: 0 })}
                    data-testid="sticker-rotate-reset"
                    className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[11px] font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
                  >
                    0°
                  </button>
                  <button
                    type="button"
                    disabled={selectedPlacement.locked}
                    onClick={() => rotatePlacement(selectedPlacement.id, 15)}
                    data-testid="sticker-rotate-plus15"
                    className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[11px] font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
                  >
                    +15°
                  </button>
                  <button
                    type="button"
                    disabled={selectedPlacement.locked}
                    onClick={() => rotatePlacement(selectedPlacement.id, 90)}
                    aria-label={t.studio.rotateRight}
                    data-testid="sticker-rotate-right"
                    className="min-h-[40px] rounded-[8px] border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[11px] font-semibold tabular-nums text-[var(--color-text)] hover:border-[var(--color-primary)] active:scale-95 disabled:opacity-45 cursor-pointer"
                  >
                    +90°
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5 items-end">
                  <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
                    <span>{t.studio.rotationLabel} (°)</span>
                    <input
                      type="number"
                      min={0}
                      max={359}
                      step="1"
                      disabled={selectedPlacement.locked}
                      value={Math.round(selectedPlacement.rotationDeg)}
                      onChange={(e) => {
                        const deg = Number.parseFloat(e.target.value);
                        if (Number.isFinite(deg)) {
                          updatePlacement(selectedPlacement.id, { rotationDeg: deg });
                        }
                      }}
                      data-testid="sticker-rotation-input"
                      className="min-h-[44px] w-full px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm font-medium text-[var(--color-text)] tabular-nums disabled:opacity-50"
                    />
                  </label>

                  <Stepper
                    label={t.studio.copiesLabel}
                    value={selectedCopyCount}
                    min={1}
                    decrementTestId="sticker-copies-minus"
                    valueTestId="sticker-copies-value"
                    incrementTestId="sticker-copies-plus"
                    onDecrement={() =>
                      setStickerCopies(selectedPlacement.inboxId, selectedCopyCount - 1)
                    }
                    onIncrement={() =>
                      setStickerCopies(
                        selectedPlacement.inboxId,
                        selectedCopyCount + 1,
                        packCallbacks,
                      )
                    }
                  />
                </div>
              </div>

              <Switch
                checked={selectedPlacement.lockOrientation}
                onChange={() => toggleLockOrientation(selectedPlacement.id)}
                data-testid="sticker-lock-orientation"
                label={
                  selectedPlacement.lockOrientation
                    ? t.studio.lockOrientationAction
                    : t.studio.unlockOrientationAction
                }
              />

              <div className="grid grid-cols-3 gap-2 pt-0.5">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => duplicatePlacement(selectedPlacement.id, packCallbacks)}
                  data-testid="sticker-duplicate-button"
                >
                  {t.studio.duplicateAction}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-pressed={selectedPlacement.locked}
                  onClick={() => toggleLockPlacement(selectedPlacement.id)}
                  data-testid="sticker-lock-button"
                  className={
                    selectedPlacement.locked
                      ? 'bg-[var(--color-slate)] text-[var(--color-on-slate)] border-transparent'
                      : ''
                  }
                >
                  {selectedPlacement.locked ? t.studio.unlockAction : t.studio.lockAction}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={selectedPlacement.locked}
                  onClick={() => {
                    if (onDeletePlacementWithUndo) {
                      onDeletePlacementWithUndo(selectedPlacement.id);
                    } else {
                      deletePlacement(selectedPlacement.id);
                    }
                  }}
                  data-testid="sticker-delete-button"
                >
                  {t.studio.deleteAction}
                </Button>
              </div>
            </>
          )}
        </section>
      ) : !isMultiSelected ? (
        (showSize || showStyle || showArrange) && (
          <div className="rounded-[14px] border border-dashed border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 text-center">
            <p className="text-xs text-[var(--color-text-muted)] leading-relaxed">
              {t.studio.emptySheetHint}
            </p>
            {sheet.placements.length > 1 && (
              <p className="text-[11px] text-[var(--color-text-muted)] mt-1.5">
                {ui.shiftSelectHint}
              </p>
            )}
          </div>
        )
      ) : null}

      {/* Page Setup Section (Size tab handles paper size/margins; Style tab handles cut guides & scale all) */}
      {(showSize || showStyle) && (
        <section
          aria-label={t.studio.pageSetupTitle}
          data-testid="page-setup-panel"
          className="rounded-[14px] bg-[var(--color-surface)] border border-[var(--color-border)] p-3.5 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[var(--color-text)]">
              {t.studio.pageSetupTitle}
            </h3>
            <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
              {page.widthMm} × {page.heightMm} {t.studio.mmUnit}
            </span>
          </div>

          {showSize && (
            <>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[var(--color-text-muted)]">
                  {t.studio.paperSizeLabel}
                </span>
                <SegmentedControl<PaperSizeId>
                  ariaLabel={t.studio.paperSizeLabel}
                  value={sheet.paperSize}
                  onChange={(size) => updateActiveSheetSetup({ paperSize: size })}
                  options={[
                    { id: 'A4', label: 'A4', testId: 'paper-size-A4' },
                    { id: 'A5', label: 'A5', testId: 'paper-size-A5' },
                    { id: 'Letter', label: 'Letter', testId: 'paper-size-Letter' },
                  ]}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[var(--color-text-muted)]">
                  {t.studio.orientationLabel}
                </span>
                <SegmentedControl<PageOrientation>
                  ariaLabel={t.studio.orientationLabel}
                  value={sheet.orientation}
                  onChange={(ori) => updateActiveSheetSetup({ orientation: ori })}
                  options={[
                    {
                      id: 'portrait',
                      label: t.studio.portrait,
                      testId: 'page-orientation-portrait',
                    },
                    {
                      id: 'landscape',
                      label: t.studio.landscape,
                      testId: 'page-orientation-landscape',
                    },
                  ]}
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
                  <span>{t.studio.marginMmLabel}</span>
                  <input
                    type="number"
                    min={0}
                    max={35}
                    step="0.5"
                    value={sheet.marginMm}
                    onChange={(e) => {
                      const v = Number.parseFloat(e.target.value);
                      if (Number.isFinite(v)) updateActiveSheetSetup({ marginMm: v });
                    }}
                    data-testid="page-margin-input"
                    className="min-h-[44px] w-full px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm font-medium text-[var(--color-text)] tabular-nums"
                  />
                </label>

                <label className="flex flex-col gap-1 text-xs text-[var(--color-text-muted)]">
                  <span>{t.studio.gapMmLabel}</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    step="0.5"
                    value={sheet.gapMm}
                    onChange={(e) => {
                      const v = Number.parseFloat(e.target.value);
                      if (Number.isFinite(v)) updateActiveSheetSetup({ gapMm: v });
                    }}
                    data-testid="page-gap-input"
                    className="min-h-[44px] w-full px-3 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-sm font-medium text-[var(--color-text)] tabular-nums"
                  />
                </label>
              </div>
            </>
          )}

          {showStyle && (
            <>
              <Switch
                checked={sheet.cutGuides !== false}
                onChange={toggleSheetCutGuides}
                label={t.studio.cutGuidesLabel}
                description={t.studio.cutGuidesHint}
                testId="sheet-cut-guides-toggle"
              />

              <Button
                variant="secondary"
                fullWidth
                disabled={sheet.placements.length === 0 || isPacking}
                onClick={() => {
                  void scaleAllToFillSheet().then((factor) => {
                    showToast(
                      factor > 1.01
                        ? t.system.scaleAllDoneNotice
                        : t.system.scaleAllMaxedNotice,
                      factor > 1.01 ? 'success' : 'info',
                    );
                  });
                }}
                data-testid="scale-all-to-fill-button"
              >
                {t.studio.scaleAllToFillAction}
              </Button>
            </>
          )}
        </section>
      )}

      {/* Partially Used Sheet & Leftover Paper Section (Arrange tab) */}
      {showArrange && (
        <section
          aria-label={t.studio.usedAreasTitle}
          data-testid="used-areas-panel"
          className="rounded-[14px] bg-[var(--color-surface)] border border-[var(--color-border)] p-3.5 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[var(--color-text)]">
              {t.studio.usedAreasTitle}
            </h3>
            {(sheet.usedAreas?.length ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (onClearUsedAreasWithUndo) {
                    onClearUsedAreasWithUndo();
                  } else {
                    clearUsedAreas();
                  }
                }}
                data-testid="clear-used-areas-button"
                className="min-h-[44px] px-2.5 rounded-[10px] inline-flex items-center text-xs font-semibold text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] active:scale-95 transition-[background-color,transform] cursor-pointer"
              >
                {t.studio.clearUsedAreasAction}
              </button>
            )}
          </div>

          <Button
            variant={markUsedAreaMode ? 'danger' : 'secondary'}
            fullWidth
            aria-pressed={markUsedAreaMode}
            onClick={() => onToggleMarkUsedArea?.()}
            data-testid="toggle-mark-used-area"
          >
            {markUsedAreaMode ? t.studio.stopMarkingUsedAction : t.studio.markUsedAreaAction}
          </Button>

          {markUsedAreaMode && (
            <p className="text-xs font-medium text-[var(--color-text)] bg-[var(--color-warn-soft)] border border-[var(--color-warn-border)] rounded-[10px] px-3 py-2 leading-relaxed">
              {t.studio.markUsedAreaHint}
            </p>
          )}

          {(sheet.usedAreas?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="used-areas-list">
              {(sheet.usedAreas ?? []).map((area) => (
                <span
                  key={area.id}
                  data-testid={`used-area-chip-${area.id}`}
                  className="min-h-[44px] inline-flex items-center gap-1 ps-3 pe-1 rounded-[10px] bg-[var(--color-surface-2)] border border-[var(--color-border)] text-xs font-semibold text-[var(--color-text)] tabular-nums"
                >
                  <span dir="ltr">
                    {area.widthMm}×{area.heightMm} {t.studio.mmUnit}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeUsedArea(area.id)}
                    aria-label={t.studio.deleteAction}
                    className="min-w-[44px] min-h-[44px] rounded-[8px] hover:bg-[var(--color-danger-soft)] hover:text-[var(--color-danger)] active:scale-95 inline-flex items-center justify-center transition-[color,background-color,transform] cursor-pointer"
                  >
                    <IconClose size={14} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {/* Save remaining paper preset */}
          <div className="flex items-center gap-1.5 pt-1">
            <input
              type="text"
              value={leftoverName}
              onChange={(e) => setLeftoverName(e.target.value)}
              placeholder={sheet.name}
              data-testid="leftover-name-input"
              className="min-h-[44px] flex-1 min-w-0 px-2.5 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] text-xs text-[var(--color-text)]"
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={sheet.placements.length === 0 && (sheet.usedAreas?.length ?? 0) === 0}
              onClick={() => {
                const name =
                  leftoverName.trim() || `${sheet.name} (${new Date().toLocaleDateString()})`;
                saveRemainingPaperPreset(name);
                setLeftoverName('');
                showToast(t.system.leftoverSavedNotice, 'success');
              }}
              data-testid="save-remaining-paper-button"
              className="bg-[var(--color-slate)] hover:bg-[var(--color-slate-hover)] text-[var(--color-on-slate)] border-transparent"
            >
              {t.studio.saveRemainingPaperAction}
            </Button>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold text-[var(--color-text-muted)]">
              {t.studio.leftoverPresetsLabel}
            </span>
            {leftoverPresets.length === 0 ? (
              <p className="text-[11px] text-[var(--color-text-muted)]">
                {t.studio.leftoverPresetEmpty}
              </p>
            ) : (
              <div className="flex flex-col gap-1.5" data-testid="leftover-presets-list">
                {leftoverPresets.map((preset) => (
                  <div
                    key={preset.id}
                    data-testid={`leftover-preset-${preset.id}`}
                    className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--color-text)] truncate">
                        {preset.name}
                      </p>
                      <p className="text-[10px] text-[var(--color-text-muted)] tabular-nums">
                        {preset.paperSize} · {preset.usedAreas.length}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          applyLeftoverPreset(preset.id);
                          showToast(t.system.leftoverAppliedNotice, 'success');
                        }}
                        data-testid={`apply-leftover-${preset.id}`}
                        className="min-h-[44px] px-3 rounded-[10px] bg-[var(--color-accent-soft)] hover:bg-[var(--color-accent-soft)]/80 active:scale-95 text-[var(--color-primary)] text-xs font-semibold transition-[background-color,transform] cursor-pointer"
                      >
                        {t.studio.applyLeftoverAction}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteLeftoverPreset(preset.id)}
                        aria-label={t.studio.deleteAction}
                        className="min-h-[44px] min-w-[44px] rounded-[10px] text-[var(--color-danger)] hover:bg-[var(--color-danger-soft)] active:scale-95 inline-flex items-center justify-center transition-[background-color,transform] cursor-pointer"
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {activeInspectorTab === 'all' && !selectedPlacement && !isMultiSelected && (
        <EmptyState
          illustration="sheet"
          title={ui.miniSheetLabel}
          description={t.studio.emptySheetHint}
        />
      )}
    </div>
  );
}
