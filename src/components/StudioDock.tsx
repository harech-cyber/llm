import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { useI18n } from '../i18n/I18nContext';
import type { StudioTab } from '../i18n/types';
import { getUiCopy } from '../i18n/uiCopy';
import { useStudioStore } from '../store/studioStore';
import { getPageDimensionsMm } from '../utils/sheetGeometry';
import { CutoutControlsPanel } from './CutoutControlsPanel';
import { MiniSheetPreview } from './MiniSheetPreview';
import { SheetControlsPanel, type InspectorTabId } from './SheetControlsPanel';
import { Button, IconDownload, Tabs } from './ui';

type DockSnap = 'peek' | 'half' | 'full';

interface StudioDockProps {
  readonly activeTab: StudioTab;
  readonly markUsedAreaMode?: boolean;
  readonly paperUsedPct?: number;
  readonly miniSheetRef?: RefObject<HTMLDivElement | null>;
  readonly onToggleMarkUsedArea?: () => void;
  readonly onRemoveBackground: () => void;
  readonly onRemoveAllBackground?: () => void;
  readonly onOpenCutoutLabForInbox?: (inboxId: string) => void;
  readonly onSendToSheet: () => void;
  readonly onSendAndNext: () => void;
  readonly onOpenExport: () => void;
  readonly onDeletePlacementWithUndo?: (placementId: string) => void;
  readonly onDeletePlacementsWithUndo?: (placementIds: readonly string[]) => void;
  readonly onClearUsedAreasWithUndo?: () => void;
}

const PEEK_HEIGHT = 96;

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 1024px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
}

export function StudioDock({
  activeTab,
  markUsedAreaMode = false,
  paperUsedPct = 0,
  miniSheetRef,
  onToggleMarkUsedArea,
  onRemoveBackground,
  onRemoveAllBackground,
  onOpenCutoutLabForInbox,
  onSendToSheet,
  onSendAndNext,
  onOpenExport,
  onDeletePlacementWithUndo,
  onDeletePlacementsWithUndo,
  onClearUsedAreasWithUndo,
}: StudioDockProps) {
  const { locale, t } = useI18n();
  const ui = getUiCopy(locale);
  const isDesktop = useIsDesktop();
  const [snap, setSnap] = useState<DockSnap>('peek');
  const [inspectorTab, setInspectorTab] = useState<Exclude<InspectorTabId, 'all'>>('size');
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const dragStartRef = useRef<{ startY: number; startHeight: number; moved: boolean } | null>(null);

  const project = useStudioStore((s) => s.project);
  const inboxItems = useStudioStore((s) => s.inboxItems);
  const stickers = useStudioStore((s) => s.stickers);
  const cutoutJobs = useStudioStore((s) => s.cutoutJobs);
  const batchCutoutProgress = useStudioStore((s) => s.batchCutoutProgress);
  const selectedInboxId = useStudioStore((s) => s.selectedInboxId);
  const selectedPlacementId = useStudioStore((s) => s.selectedPlacementId);
  const selectedPlacementIds = useStudioStore((s) => s.selectedPlacementIds);
  const setActiveSheet = useStudioStore((s) => s.setActiveSheet);
  const createSheet = useStudioStore((s) => s.createSheet);

  const selectedItem = inboxItems.find((i) => i.id === selectedInboxId) ?? null;
  const selectedSticker =
    (selectedItem && stickers.find((s) => s.inboxId === selectedItem.id)) ?? null;
  const activeCutoutJob = selectedItem ? cutoutJobs[selectedItem.id] : undefined;
  const eligibleCutoutItems = useMemo(
    () => inboxItems.filter((item) => item.state !== 'processing' && item.state !== 'error'),
    [inboxItems],
  );
  const pendingCutoutCount = useMemo(
    () => eligibleCutoutItems.filter((item) => item.state === 'ready').length,
    [eligibleCutoutItems],
  );

  const activeSheetIndex = Math.max(
    0,
    project.sheets.findIndex((s) => s.id === project.activeSheetId),
  );
  const activeSheet = project.sheets[activeSheetIndex] ?? project.sheets[0];
  const selectedPlacement =
    activeSheet?.placements.find((p) => p.id === selectedPlacementId) ?? null;

  const pageDims = activeSheet
    ? getPageDimensionsMm(activeSheet.paperSize, activeSheet.orientation)
    : { widthMm: 210, heightMm: 297 };

  const getSnapHeights = useCallback(() => {
    const vh = typeof window === 'undefined' ? 760 : window.innerHeight;
    return {
      peek: PEEK_HEIGHT,
      half: Math.max(260, Math.min(420, Math.round(vh * 0.48))),
      full: Math.max(380, Math.min(680, Math.round(vh * 0.84))),
    };
  }, []);

  useEffect(() => {
    const handleResize = () => {
      setDragHeight(null);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const snapToHeight = useCallback(
    (s: DockSnap) => {
      const h = getSnapHeights();
      return h[s];
    },
    [getSnapHeights],
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const currentH = snapToHeight(snap);
    dragStartRef.current = {
      startY: e.clientY,
      startHeight: currentH,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    const deltaY = drag.startY - e.clientY;
    if (Math.abs(deltaY) > 6) {
      drag.moved = true;
    }
    const heights = getSnapHeights();
    const clamped = Math.max(heights.peek, Math.min(heights.full, drag.startHeight + deltaY));
    setDragHeight(clamped);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (!drag.moved) {
      setSnap((prev) => (prev === 'peek' ? 'half' : prev === 'half' ? 'full' : 'peek'));
      setDragHeight(null);
      dragStartRef.current = null;
      return;
    }

    const heights = getSnapHeights();
    const finalH = dragHeight ?? snapToHeight(snap);
    const candidates: readonly { readonly id: DockSnap; readonly h: number }[] = [
      { id: 'peek', h: heights.peek },
      { id: 'half', h: heights.half },
      { id: 'full', h: heights.full },
    ];
    let nearest: DockSnap = 'peek';
    let bestDist = Infinity;
    for (const c of candidates) {
      const d = Math.abs(finalH - c.h);
      if (d < bestDist) {
        bestDist = d;
        nearest = c.id;
      }
    }
    setSnap(nearest);
    setDragHeight(null);
    dragStartRef.current = null;
  };

  const inspectorTabOptions = useMemo(
    () => [
      { id: 'size' as const, label: ui.inspectorSize, testId: 'inspector-tab-size' },
      { id: 'style' as const, label: ui.inspectorStyle, testId: 'inspector-tab-style' },
      { id: 'arrange' as const, label: ui.inspectorArrange, testId: 'inspector-tab-arrange' },
    ],
    [ui.inspectorSize, ui.inspectorStyle, ui.inspectorArrange],
  );

  const title = activeTab === 'cutout' ? t.studio.dockTitleCutout : t.studio.dockTitleSheet;
  const mobileHeight = dragHeight ?? snapToHeight(snap);
  const isMobileExpanded = snap !== 'peek' || dragHeight !== null;

  const bodyContent =
    activeTab === 'cutout' ? (
      <CutoutControlsPanel
        selectedItem={selectedItem}
        selectedSticker={selectedSticker}
        cutoutJob={activeCutoutJob}
        batchCutoutProgress={batchCutoutProgress}
        pendingCutoutCount={pendingCutoutCount}
        totalCutoutCount={eligibleCutoutItems.length}
        hasMultipleItems={inboxItems.length > 1}
        compactMobile={!isDesktop}
        onRemoveBackground={onRemoveBackground}
        onRemoveAllBackground={onRemoveAllBackground}
        onSendToSheet={onSendToSheet}
        onSendAndNext={onSendAndNext}
      />
    ) : activeSheet ? (
      <SheetControlsPanel
        sheet={activeSheet}
        inboxItems={inboxItems}
        selectedPlacement={selectedPlacement}
        selectedPlacementIds={selectedPlacementIds}
        activeInspectorTab={inspectorTab}
        markUsedAreaMode={markUsedAreaMode}
        onToggleMarkUsedArea={onToggleMarkUsedArea}
        onOpenCutoutLabForInbox={onOpenCutoutLabForInbox}
        onDeletePlacementWithUndo={onDeletePlacementWithUndo}
        onDeletePlacementsWithUndo={onDeletePlacementsWithUndo}
        onClearUsedAreasWithUndo={onClearUsedAreasWithUndo}
      />
    ) : null;

  if (isDesktop) {
    return (
      <aside
        aria-label={title}
        data-testid="studio-dock-desktop"
        className="flex flex-col w-[340px] shrink-0 border-s border-[var(--color-border)] bg-[var(--color-surface)]"
      >
        {/* Mini Sheet Card + Title */}
        <div className="px-4 py-3.5 border-b border-[var(--color-border)] flex flex-col gap-3">
          {activeSheet ? (
            <MiniSheetPreview
              sheet={activeSheet}
              paperUsedPct={paperUsedPct}
              paperUsedLabel={t.studio.paperUsedLabel}
              sheetCount={project.sheets.length}
              activeSheetIndex={activeSheetIndex}
              sheetPrefix={t.studio.sheetPrefix}
              miniSheetRef={miniSheetRef}
            />
          ) : (
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-heading text-sm font-semibold text-[var(--color-text)] truncate">
                {title}
              </h2>
              <span className="text-xs text-[var(--color-text-muted)] tabular-nums">
                {pageDims.widthMm} × {pageDims.heightMm} {t.studio.mmUnit}
              </span>
            </div>
          )}

          {activeTab === 'sheet' && (
            <Tabs<Exclude<InspectorTabId, 'all'>>
              ariaLabel={title}
              value={inspectorTab}
              onChange={setInspectorTab}
              items={inspectorTabOptions}
            />
          )}
        </div>

        <div className="flex-1 p-4 flex flex-col justify-between gap-4 overflow-y-auto">
          {bodyContent}

          <Button
            variant="secondary"
            fullWidth
            onClick={onOpenExport}
            icon={<IconDownload size={17} />}
            data-testid="dock-export-button"
            className="bg-[var(--color-slate)] hover:bg-[var(--color-slate-hover)] text-[var(--color-on-slate)] border-transparent shrink-0"
          >
            {t.studio.dockExportAction}
          </Button>
        </div>
      </aside>
    );
  }

  return (
    <section
      aria-label={title}
      data-testid="studio-dock-mobile"
      data-snap={snap}
      style={{ height: `calc(${mobileHeight}px + env(safe-area-inset-bottom, 0px))` }}
      className={`fixed inset-x-2 bottom-2 z-30 rounded-[24px] border border-[var(--color-border)] frosted-panel shadow-[var(--shadow-dock)] flex flex-col overflow-hidden pb-safe ${
        dragHeight === null ? 'transition-[height] duration-200' : ''
      }`}
    >
      {/* Drag Handle & Peek Summary (Mini Sheet + Paper Used % + Sheet Tabs) */}
      <div className="shrink-0 px-4 pt-2 pb-2 flex flex-col gap-1.5 border-b border-[var(--color-border)]/70">
        <button
          type="button"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          aria-expanded={snap !== 'peek'}
          aria-label={snap === 'peek' ? t.studio.dockExpand : t.studio.dockCollapse}
          data-testid="studio-dock-handle"
          className="w-full min-h-[24px] flex flex-col items-center justify-center gap-1 touch-none cursor-grab active:cursor-grabbing active:scale-[0.98] transition-transform"
        >
          <span
            className="w-10 h-1.5 rounded-full bg-[var(--color-border)]"
            aria-hidden="true"
          />
        </button>

        {activeSheet ? (
          <div className="flex items-center justify-between gap-2">
            <MiniSheetPreview
              compact
              sheet={activeSheet}
              paperUsedPct={paperUsedPct}
              paperUsedLabel={t.studio.paperUsedLabel}
              sheetCount={project.sheets.length}
              activeSheetIndex={activeSheetIndex}
              sheetPrefix={t.studio.sheetPrefix}
              miniSheetRef={miniSheetRef}
              sheets={project.sheets}
              onSelectSheet={setActiveSheet}
              onCreateSheet={() => createSheet(t.studio.sheetPrefix)}
            />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[var(--color-text)] truncate">{title}</span>
            <span className="text-xs font-medium text-[var(--color-primary)]">
              {snap === 'peek' ? ui.dockHalf : snap === 'half' ? ui.dockFull : ui.dockPeek}
            </span>
          </div>
        )}
      </div>

      {isMobileExpanded && (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {activeTab === 'sheet' && (
            <div className="px-4 pt-2.5 shrink-0">
              <Tabs<Exclude<InspectorTabId, 'all'>>
                ariaLabel={title}
                value={inspectorTab}
                onChange={setInspectorTab}
                items={inspectorTabOptions}
              />
            </div>
          )}

          <div className="flex-1 px-4 pb-4 pt-3 flex flex-col justify-between gap-4 overflow-y-auto">
            {bodyContent}

            <Button
              variant="secondary"
              fullWidth
              onClick={onOpenExport}
              icon={<IconDownload size={17} />}
              data-testid="dock-export-button"
              className="bg-[var(--color-slate)] hover:bg-[var(--color-slate-hover)] text-[var(--color-on-slate)] border-transparent shrink-0"
            >
              {t.studio.dockExportAction}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
