import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import type {
  InboxRecord,
  SheetPageRecord,
  SheetStickerPlacement,
  StickerRecord,
  UsedSheetAreaRect,
} from '../db/models';
import { useI18n } from '../i18n/I18nContext';
import { useTheme } from '../theme/ThemeContext';
import { computeContourCollisions, type ContourMaskInput } from '../utils/contourPacker';
import {
  MIN_STICKER_MM,
  MM_TO_CSS_PX_96DPI,
  computeEffectiveDpi,
  getPageDimensionsMm,
  normalizeAngleDeg,
  type Point2D,
  type RectMm,
} from '../utils/sheetGeometry';
import {
  extractContourMaskFromBlob,
  getBorderedStickerCanvas,
  getCachedContourMaskSync,
  getContourPolygonsCached,
  resolveDefaultWhiteBorderMm,
  resolveStickerPixelDims,
  resolveStickerSourceBlob,
} from '../utils/stickerRenderCache';
import { IconMinus, IconPlus } from './ui';

interface HighlightedPocket {
  readonly xMm: number;
  readonly yMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

interface SheetCanvasProps {
  readonly sheet: SheetPageRecord;
  readonly inboxItems: readonly InboxRecord[];
  readonly stickers?: readonly StickerRecord[];
  readonly selectedPlacementId: string | null;
  readonly selectedPlacementIds?: readonly string[];
  readonly highlightedPocket?: HighlightedPocket | null;
  readonly hasTopOverlay?: boolean;
  readonly markUsedAreaMode?: boolean;
  readonly onSelectPlacement: (
    id: string | null,
    options?: { readonly additive?: boolean },
  ) => void;
  readonly onSelectPlacementsGroup?: (ids: readonly string[]) => void;
  readonly onUpdatePlacement: (
    id: string,
    patch: Partial<Omit<SheetStickerPlacement, 'id' | 'inboxId'>>,
  ) => void;
  readonly onUpdatePlacementsBatch?: (
    patches: ReadonlyArray<
      { readonly id: string } & Partial<Omit<SheetStickerPlacement, 'id' | 'inboxId'>>
    >,
  ) => void;
  readonly onEnlargeEnd?: (id: string) => void;
  readonly onDoubleTapPlacement?: (inboxId: string) => void;
  readonly onAddUsedArea?: (rect: Omit<UsedSheetAreaRect, 'id'>) => void;
  readonly onRemoveUsedArea?: (areaId: string) => void;
}

type HandleCorner = 'nw' | 'ne' | 'se' | 'sw';

type ActiveDragMode =
  | {
      readonly kind: 'pan';
      readonly startX: number;
      readonly startY: number;
      readonly basePanX: number;
      readonly basePanY: number;
    }
  | {
      readonly kind: 'move';
      readonly placementId: string;
      readonly startXMm: number;
      readonly startYMm: number;
      readonly baseXMm: number;
      readonly baseYMm: number;
    }
  | {
      readonly kind: 'move-group';
      readonly startXMm: number;
      readonly startYMm: number;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly pendingSingleId: string | null;
      readonly items: ReadonlyArray<{
        readonly id: string;
        readonly baseXMm: number;
        readonly baseYMm: number;
      }>;
    }
  | {
      readonly kind: 'marquee';
      readonly startXMm: number;
      readonly startYMm: number;
    }
  | {
      readonly kind: 'resize';
      readonly placementId: string;
      readonly corner: HandleCorner;
      readonly anchorLocalX: number;
      readonly anchorLocalY: number;
      readonly centerMm: Point2D;
      readonly rotationRad: number;
      readonly baseWidthMm: number;
      readonly baseHeightMm: number;
      readonly aspectLocked: boolean;
    }
  | {
      readonly kind: 'rotate';
      readonly placementId: string;
      readonly centerMm: Point2D;
      readonly startPointerAngle: number;
      readonly baseRotationDeg: number;
    }
  | {
      readonly kind: 'mark-used';
      readonly startXMm: number;
      readonly startYMm: number;
    };

interface PinchSession {
  readonly mode: 'sticker' | 'viewport';
  readonly startDist: number;
  readonly startMidX: number;
  readonly startMidY: number;
  readonly baseZoom: number;
  readonly basePanX: number;
  readonly basePanY: number;
  readonly placementId?: string;
  readonly baseXMm?: number;
  readonly baseYMm?: number;
  readonly baseWidthMm?: number;
  readonly baseHeightMm?: number;
}

function toLocalPoint(
  pxMm: number,
  pyMm: number,
  placement: SheetStickerPlacement,
): Point2D {
  const cx = placement.xMm + placement.widthMm / 2;
  const cy = placement.yMm + placement.heightMm / 2;
  const dx = pxMm - cx;
  const dy = pyMm - cy;
  const rad = (-placement.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: dx * cos - dy * sin,
    y: dx * sin + dy * cos,
  };
}

function localToWorld(
  lx: number,
  ly: number,
  cx: number,
  cy: number,
  rad: number,
): Point2D {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
  };
}

export function SheetCanvas({
  sheet,
  inboxItems,
  stickers = [],
  selectedPlacementId,
  selectedPlacementIds,
  highlightedPocket = null,
  hasTopOverlay = false,
  markUsedAreaMode = false,
  onSelectPlacement,
  onSelectPlacementsGroup,
  onUpdatePlacement,
  onUpdatePlacementsBatch,
  onEnlargeEnd,
  onDoubleTapPlacement,
  onAddUsedArea,
  onRemoveUsedArea,
}: SheetCanvasProps) {
  const { t } = useI18n();
  const { resolvedTheme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const selectedIdsSet = useMemo(() => {
    if (selectedPlacementIds && selectedPlacementIds.length > 0) {
      return new Set(selectedPlacementIds);
    }
    return new Set(selectedPlacementId ? [selectedPlacementId] : []);
  }, [selectedPlacementIds, selectedPlacementId]);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 480,
  });
  const [zoom, setZoom] = useState<number>(0.75);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 24, y: 24 });
  const [renderTick, setRenderTick] = useState(0);
  const [draftUsedRect, setDraftUsedRect] = useState<{
    readonly xMm: number;
    readonly yMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
  } | null>(null);
  const [draftMarqueeRect, setDraftMarqueeRect] = useState<{
    readonly xMm: number;
    readonly yMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
  } | null>(null);
  const [rotatingReadout, setRotatingReadout] = useState<{
    readonly placementId: string;
    readonly deg: number;
  } | null>(null);

  const imageCacheRef = useRef<Map<string, { url: string; img: HTMLImageElement; blob: Blob }>>(
    new Map(),
  );
  const contourMasksRef = useRef<Map<string, ContourMaskInput>>(new Map());
  const activePointersRef = useRef<Map<number, Point2D>>(new Map());
  const dragRef = useRef<ActiveDragMode | null>(null);
  const pinchRef = useRef<PinchSession | null>(null);
  const enlargedPlacementRef = useRef<{ id: string; enlarged: boolean } | null>(null);
  const draftUsedRectRef = useRef<{
    readonly xMm: number;
    readonly yMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
  } | null>(null);
  const draftMarqueeRectRef = useRef<{
    readonly xMm: number;
    readonly yMm: number;
    readonly widthMm: number;
    readonly heightMm: number;
  } | null>(null);
  const lastTapRef = useRef<{
    placementId: string;
    inboxId: string;
    time: number;
    x: number;
    y: number;
  } | null>(null);
  const lastDoubleTriggerAtRef = useRef<number>(0);

  const animatedRectsRef = useRef<Map<string, RectMm>>(new Map());
  const animSheetIdRef = useRef<string>(sheet.id);
  const animFrameRef = useRef<number | null>(null);

  const page = useMemo(
    () => getPageDimensionsMm(sheet.paperSize, sheet.orientation),
    [sheet.paperSize, sheet.orientation],
  );

  const inboxMap = useMemo(() => {
    const map = new Map<string, InboxRecord>();
    for (const item of inboxItems) {
      map.set(item.id, item);
    }
    return map;
  }, [inboxItems]);

  const stickerMap = useMemo(() => {
    const map = new Map<string, StickerRecord>();
    for (const sticker of stickers) {
      map.set(sticker.inboxId, sticker);
    }
    return map;
  }, [stickers]);

  const collisions = useMemo(() => {
    void renderTick;
    return computeContourCollisions(
      sheet.placements,
      contourMasksRef.current,
      page.widthMm,
      page.heightMm,
      sheet.marginMm,
      0.5,
      sheet.usedAreas ?? [],
    );
  }, [sheet.placements, sheet.usedAreas, page.widthMm, page.heightMm, sheet.marginMm, renderTick]);

  const collisionCount = useMemo(
    () => Object.values(collisions).filter((c) => c.overlapping || c.outOfMargin).length,
    [collisions],
  );

  const scalePxPerMm = MM_TO_CSS_PX_96DPI * zoom;

  const fitToViewport = useCallback(
    (vpW: number, vpH: number) => {
      const sidePad = vpW < 640 ? 16 : 44;
      const topPad = hasTopOverlay ? 68 : vpW < 640 ? 16 : 40;
      const bottomPad = vpW < 640 ? 60 : 58;
      const availW = Math.max(120, vpW - sidePad * 2);
      const availH = Math.max(120, vpH - topPad - bottomPad);
      const rawZoom = Math.min(
        availW / (page.widthMm * MM_TO_CSS_PX_96DPI),
        availH / (page.heightMm * MM_TO_CSS_PX_96DPI),
      );
      const clampedZoom = Math.max(0.25, Math.min(2.0, Math.round(rawZoom * 100) / 100));
      const sheetPxW = page.widthMm * MM_TO_CSS_PX_96DPI * clampedZoom;
      const sheetPxH = page.heightMm * MM_TO_CSS_PX_96DPI * clampedZoom;
      setZoom(clampedZoom);
      setPan({
        x: Math.round((vpW - sheetPxW) / 2),
        y: Math.round(topPad + (availH - sheetPxH) / 2),
      });
    },
    [page.widthMm, page.heightMm, hasTopOverlay],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const hasCustomViewRef = useRef(false);
  const lastFitKeyRef = useRef<string>('');
  useEffect(() => {
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return;
    const key = `${sheet.id}:${sheet.paperSize}:${sheet.orientation}`;
    if (lastFitKeyRef.current !== key) {
      lastFitKeyRef.current = key;
      hasCustomViewRef.current = false;
    }
    if (!hasCustomViewRef.current) {
      fitToViewport(viewportSize.width, viewportSize.height);
    }
  }, [
    sheet.id,
    sheet.paperSize,
    sheet.orientation,
    viewportSize.width,
    viewportSize.height,
    fitToViewport,
  ]);

  useEffect(() => {
    let cancelled = false;
    const cache = imageCacheRef.current;
    const activeIds = new Set(inboxItems.map((i) => i.id));

    for (const [id, entry] of cache.entries()) {
      if (!activeIds.has(id)) {
        URL.revokeObjectURL(entry.url);
        cache.delete(id);
        contourMasksRef.current.delete(id);
      }
    }

    for (const item of inboxItems) {
      const sticker = stickerMap.get(item.id);
      const blob =
        resolveStickerSourceBlob(item, sticker) ?? item.thumbnailBlob ?? item.originalBlob;
      const cachedMask = getCachedContourMaskSync(blob);
      if (cachedMask) {
        contourMasksRef.current.set(item.id, cachedMask);
      } else {
        void extractContourMaskFromBlob(blob, 140)
          .then((mask) => {
            if (cancelled) return;
            contourMasksRef.current.set(item.id, mask);
            setRenderTick((n) => n + 1);
          })
          .catch(() => undefined);
      }

      const existing = cache.get(item.id);
      if (existing && existing.blob === blob) continue;
      if (existing) {
        URL.revokeObjectURL(existing.url);
      }
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => setRenderTick((n) => n + 1);
      img.src = url;
      cache.set(item.id, { url, img, blob });
    }

    return () => {
      cancelled = true;
    };
  }, [inboxItems, stickerMap]);

  useEffect(() => {
    const cache = imageCacheRef.current;
    return () => {
      for (const entry of cache.values()) {
        URL.revokeObjectURL(entry.url);
      }
      cache.clear();
    };
  }, []);

  // Animate stickers smoothly into place when placements rearrange
  useEffect(() => {
    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const isActivelyInteracting =
      (dragRef.current !== null && dragRef.current.kind !== 'pan') ||
      (pinchRef.current !== null && pinchRef.current.mode === 'sticker');

    if (animSheetIdRef.current !== sheet.id || reducedMotion || isActivelyInteracting) {
      animSheetIdRef.current = sheet.id;
      const snapped = new Map<string, RectMm>();
      for (const p of sheet.placements) {
        snapped.set(p.id, {
          xMm: p.xMm,
          yMm: p.yMm,
          widthMm: p.widthMm,
          heightMm: p.heightMm,
          rotationDeg: p.rotationDeg,
        });
      }
      animatedRectsRef.current = snapped;
      setRenderTick((n) => n + 1);
      return;
    }

    const prevMap = animatedRectsRef.current;
    const fromMap = new Map<string, RectMm>();
    let hasDelta = false;

    for (const p of sheet.placements) {
      const prev = prevMap.get(p.id);
      if (prev) {
        const diff =
          Math.abs(prev.xMm - p.xMm) +
          Math.abs(prev.yMm - p.yMm) +
          Math.abs(prev.widthMm - p.widthMm) +
          Math.abs(prev.heightMm - p.heightMm) +
          Math.abs(prev.rotationDeg - p.rotationDeg);
        if (diff > 0.05) {
          hasDelta = true;
        }
        fromMap.set(p.id, prev);
      } else {
        fromMap.set(p.id, {
          xMm: p.xMm,
          yMm: p.yMm,
          widthMm: p.widthMm,
          heightMm: p.heightMm,
          rotationDeg: p.rotationDeg,
        });
      }
    }

    if (!hasDelta) {
      const snapped = new Map<string, RectMm>();
      for (const p of sheet.placements) {
        snapped.set(p.id, {
          xMm: p.xMm,
          yMm: p.yMm,
          widthMm: p.widthMm,
          heightMm: p.heightMm,
          rotationDeg: p.rotationDeg,
        });
      }
      animatedRectsRef.current = snapped;
      return;
    }

    const durationMs = 280;
    const startTime = performance.now();

    const step = (now: number) => {
      const rawT = Math.min(1, (now - startTime) / durationMs);
      const ease = 1 - Math.pow(1 - rawT, 3);
      const next = new Map<string, RectMm>();

      for (const p of sheet.placements) {
        const from = fromMap.get(p.id)!;
        const deltaAngle = ((p.rotationDeg - from.rotationDeg + 540) % 360) - 180;
        next.set(p.id, {
          xMm: from.xMm + (p.xMm - from.xMm) * ease,
          yMm: from.yMm + (p.yMm - from.yMm) * ease,
          widthMm: from.widthMm + (p.widthMm - from.widthMm) * ease,
          heightMm: from.heightMm + (p.heightMm - from.heightMm) * ease,
          rotationDeg: from.rotationDeg + deltaAngle * ease,
        });
      }

      animatedRectsRef.current = next;
      setRenderTick((n) => n + 1);

      if (rawT < 1) {
        animFrameRef.current = requestAnimationFrame(step);
      } else {
        animFrameRef.current = null;
      }
    };

    animFrameRef.current = requestAnimationFrame(step);
    return () => {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [sheet.id, sheet.placements]);

  // Draw canvas (A4 paper invariant #FFFFFF; theme-aware selection/handles/overlays)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.floor(viewportSize.width * dpr));
    const targetH = Math.max(1, Math.floor(viewportSize.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const styles = getComputedStyle(document.documentElement);
    const token = (name: string) => styles.getPropertyValue(name).trim();
    const paperColor = token('--color-paper');
    const paperBorder = token('--color-paper-border');
    const paperGrid = token('--color-paper-grid');
    const paperShadow = token('--color-paper-shadow');
    const primaryColor = token('--color-primary');
    const onPrimaryColor = token('--color-on-primary');
    const dangerColor = token('--color-danger');
    const onDangerColor = token('--color-on-danger');
    const overlapColor = token('--color-overlap');
    const cutGuideColor = token('--color-cut-guide');
    const cutGuideMuted = token('--color-cut-guide-muted');
    const warnColor = token('--color-warn');
    const onWarnColor = token('--color-on-warn');
    const surface2Color = token('--color-surface-2');
    const freeSpaceFill = token('--color-free-space-fill');
    const usedFill = token('--color-used-fill');
    const usedHatch = token('--color-used-hatch');
    const usedStroke = token('--color-used-stroke');
    const usedDraftStroke = token('--color-used-draft-stroke');
    const lockBadgeBg = token('--color-lock-badge-bg');

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, viewportSize.width, viewportSize.height);

    const sheetW = page.widthMm * scalePxPerMm;
    const sheetH = page.heightMm * scalePxPerMm;

    // Paper drop shadow & invariant white A4 surface
    ctx.save();
    ctx.translate(pan.x, pan.y);
    ctx.shadowColor = paperShadow;
    ctx.shadowBlur = resolvedTheme === 'dark' ? 28 : 22;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = paperColor;
    ctx.fillRect(0, 0, sheetW, sheetH);
    ctx.restore();

    ctx.save();
    ctx.translate(pan.x, pan.y);

    // Paper hairline border
    ctx.strokeStyle = paperBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, sheetW, sheetH);

    // 10mm subtle millimeter grid inside safe margins
    const marginPx = sheet.marginMm * scalePxPerMm;
    const safeW = Math.max(0, sheetW - marginPx * 2);
    const safeH = Math.max(0, sheetH - marginPx * 2);

    if (scalePxPerMm >= 1.2 && safeW > 0 && safeH > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(marginPx, marginPx, safeW, safeH);
      ctx.clip();
      ctx.strokeStyle = paperGrid;
      ctx.lineWidth = 1;
      for (let mm = sheet.marginMm + 10; mm < page.widthMm - sheet.marginMm; mm += 10) {
        const gx = Math.round(mm * scalePxPerMm) + 0.5;
        ctx.beginPath();
        ctx.moveTo(gx, marginPx);
        ctx.lineTo(gx, sheetH - marginPx);
        ctx.stroke();
      }
      for (let mm = sheet.marginMm + 10; mm < page.heightMm - sheet.marginMm; mm += 10) {
        const gy = Math.round(mm * scalePxPerMm) + 0.5;
        ctx.beginPath();
        ctx.moveTo(marginPx, gy);
        ctx.lineTo(sheetW - marginPx, gy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Printer-safe margin dashed guide
    if (sheet.marginMm > 0 && safeW > 0 && safeH > 0) {
      ctx.save();
      ctx.strokeStyle = cutGuideColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(marginPx, marginPx, safeW, safeH);
      ctx.restore();
    }

    // Highlighted free-space pocket overlay (primary at 12% + dashed primary border)
    if (highlightedPocket) {
      ctx.save();
      ctx.fillStyle = freeSpaceFill;
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      const px = highlightedPocket.xMm * scalePxPerMm;
      const py = highlightedPocket.yMm * scalePxPerMm;
      const pw = highlightedPocket.widthMm * scalePxPerMm;
      const ph = highlightedPocket.heightMm * scalePxPerMm;
      ctx.fillRect(px, py, pw, ph);
      ctx.strokeRect(px, py, pw, ph);
      ctx.restore();
    }

    // Blocked (used) areas: diagonal neutral hatching
    const allUsedAreas = [
      ...(sheet.usedAreas ?? []),
      ...(draftUsedRect ? [{ id: 'draft-used', ...draftUsedRect }] : []),
    ];
    for (const area of allUsedAreas) {
      const ax = area.xMm * scalePxPerMm;
      const ay = area.yMm * scalePxPerMm;
      const aw = area.widthMm * scalePxPerMm;
      const ah = area.heightMm * scalePxPerMm;
      if (aw <= 0 || ah <= 0) continue;

      ctx.save();
      ctx.beginPath();
      ctx.rect(ax, ay, aw, ah);
      ctx.fillStyle = usedFill;
      ctx.fill();
      ctx.clip();

      ctx.strokeStyle = usedHatch;
      ctx.lineWidth = 1.25;
      const stepPx = 10;
      for (let d = -ah; d < aw + ah; d += stepPx) {
        ctx.beginPath();
        ctx.moveTo(ax + d, ay);
        ctx.lineTo(ax + d - ah, ay + ah);
        ctx.stroke();
      }
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = area.id === 'draft-used' ? usedDraftStroke : usedStroke;
      ctx.lineWidth = area.id === 'draft-used' ? 2 : 1.4;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(ax, ay, aw, ah);
      ctx.restore();
    }

    const showCutGuides = sheet.cutGuides !== false;

    for (const p of sheet.placements) {
      const drawRect = animatedRectsRef.current.get(p.id) ?? p;
      const cx = (drawRect.xMm + drawRect.widthMm / 2) * scalePxPerMm;
      const cy = (drawRect.yMm + drawRect.heightMm / 2) * scalePxPerMm;
      const wPx = drawRect.widthMm * scalePxPerMm;
      const hPx = drawRect.heightMm * scalePxPerMm;
      const rad = (drawRect.rotationDeg * Math.PI) / 180;
      const isSelected = selectedIdsSet.has(p.id);
      const isSingleSelected = isSelected && selectedIdsSet.size <= 1;
      const col = collisions[p.id];
      const hasAlert = Boolean(col?.overlapping || col?.outOfMargin);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rad);

      const inbox = inboxMap.get(p.inboxId);
      const sticker = stickerMap.get(p.inboxId);
      const cached = imageCacheRef.current.get(p.inboxId);
      const whiteBorderMm = p.whiteBorderMm ?? resolveDefaultWhiteBorderMm(inbox, sticker);

      if (cached && cached.img.complete && cached.img.naturalWidth > 0) {
        const bordered =
          whiteBorderMm > 0.05
            ? getBorderedStickerCanvas(
                p.inboxId,
                cached.blob,
                cached.img,
                drawRect.widthMm,
                drawRect.heightMm,
                whiteBorderMm,
              )
            : null;
        if (bordered) {
          ctx.drawImage(bordered, -wPx / 2, -hPx / 2, wPx, hPx);
        } else {
          ctx.drawImage(cached.img, -wPx / 2, -hPx / 2, wPx, hPx);
        }
      } else {
        ctx.fillStyle = surface2Color;
        ctx.fillRect(-wPx / 2, -hPx / 2, wPx, hPx);
      }

      const mask = contourMasksRef.current.get(p.inboxId);
      const isContouredMask = Boolean(mask && mask.isTransparent !== false);
      const needContourPolys = showCutGuides || (isContouredMask && (hasAlert || isSelected));
      const polygons = needContourPolys
        ? getContourPolygonsCached(
            p.inboxId,
            mask,
            drawRect.widthMm,
            drawRect.heightMm,
            whiteBorderMm,
          )
        : [];

      const tracePolygons = () => {
        for (const poly of polygons) {
          if (poly.length < 3) continue;
          ctx.beginPath();
          for (let i = 0; i < poly.length; i += 1) {
            const px = (poly[i].x - 0.5) * wPx;
            const py = (poly[i].y - 0.5) * hPx;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.stroke();
        }
      };

      // Scissor-friendly dashed contour cut guides (follows exact organic sticker silhouette)
      if (showCutGuides && polygons.length > 0) {
        ctx.save();
        ctx.strokeStyle = hasAlert
          ? overlapColor
          : isSelected
            ? primaryColor
            : cutGuideColor;
        ctx.lineWidth = isSelected ? 1.4 : 1;
        ctx.setLineDash([4, 3]);
        tracePolygons();
        ctx.restore();
      }

      // Selection & alert outline: follow organic contour for transparent die-cuts (never ugly square boxes!)
      if (hasAlert) {
        ctx.save();
        ctx.strokeStyle = overlapColor;
        ctx.lineWidth = isSelected ? 2.5 : 2;
        if (isContouredMask && polygons.length > 0) {
          tracePolygons();
        } else {
          ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
        }
        ctx.restore();
      } else if (isSelected) {
        ctx.save();
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 2;
        if (isContouredMask && polygons.length > 0) {
          tracePolygons();
        } else {
          ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
        }
        ctx.restore();
      } else if (!showCutGuides) {
        ctx.save();
        ctx.strokeStyle = cutGuideMuted;
        ctx.lineWidth = 1;
        if (isContouredMask && polygons.length > 0) {
          tracePolygons();
        } else {
          ctx.strokeRect(-wPx / 2, -hPx / 2, wPx, hPx);
        }
        ctx.restore();
      }

      // Effective DPI badge per sticker (WCAG AA contrast in both themes)
      if (inbox && wPx >= 28 && hPx >= 22) {
        const pxDims = resolveStickerPixelDims(inbox, sticker);
        const dpiInfo = computeEffectiveDpi(
          pxDims.width,
          pxDims.height,
          p.widthMm,
          p.heightMm,
        );
        const badgeText = `${dpiInfo.dpi} DPI`;
        ctx.font = '600 10px "Inter", "Plus Jakarta Sans", system-ui, sans-serif';
        const textWidth = ctx.measureText(badgeText).width;
        const badgeW = textWidth + 10;
        const badgeH = 16;
        const bx = -wPx / 2 + 4;
        const by = hPx / 2 - badgeH - 4;
        if (badgeW <= wPx - 6) {
          ctx.fillStyle =
            dpiInfo.quality === 'good'
              ? primaryColor
              : dpiInfo.quality === 'fair'
                ? warnColor
                : dangerColor;
          ctx.beginPath();
          ctx.roundRect(bx, by, badgeW, badgeH, 4);
          ctx.fill();
          ctx.fillStyle =
            dpiInfo.quality === 'good'
              ? onPrimaryColor
              : dpiInfo.quality === 'fair'
                ? onWarnColor
                : onDangerColor;
          ctx.textAlign = 'left';
          ctx.direction = 'ltr';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, bx + 5, by + badgeH / 2 + 0.5);
        }
      }

      // Lock / Orientation-lock indicator badge
      if (p.locked && wPx >= 24 && hPx >= 24) {
        ctx.fillStyle = lockBadgeBg;
        ctx.beginPath();
        ctx.arc(wPx / 2 - 11, -hPx / 2 + 11, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = paperColor;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(wPx / 2 - 14, -hPx / 2 + 10, 6, 5);
      } else if (p.lockOrientation && wPx >= 24 && hPx >= 24) {
        ctx.fillStyle = primaryColor;
        ctx.beginPath();
        ctx.arc(wPx / 2 - 11, -hPx / 2 + 11, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = onPrimaryColor;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(wPx / 2 - 11, -hPx / 2 + 11, 3.8, 0.3, Math.PI * 1.75);
        ctx.stroke();
      }

      // Selection corner resize handles (white fill, primary stroke) + top rotation knob
      if (isSingleSelected && !p.locked) {
        const corners: readonly Point2D[] = [
          { x: -wPx / 2, y: -hPx / 2 },
          { x: wPx / 2, y: -hPx / 2 },
          { x: wPx / 2, y: hPx / 2 },
          { x: -wPx / 2, y: hPx / 2 },
        ];
        const handleStroke = hasAlert ? overlapColor : primaryColor;

        ctx.strokeStyle = handleStroke;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, -hPx / 2);
        ctx.lineTo(0, -hPx / 2 - 20);
        ctx.stroke();

        ctx.fillStyle = paperColor;
        ctx.beginPath();
        ctx.arc(0, -hPx / 2 - 22, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (rotatingReadout && rotatingReadout.placementId === p.id) {
          const degText = `${Math.round(rotatingReadout.deg)}°`;
          ctx.save();
          ctx.translate(0, -hPx / 2 - 38);
          ctx.rotate(-rad);
          ctx.font = '700 11px "Inter", "Plus Jakarta Sans", system-ui, sans-serif';
          const tw = ctx.measureText(degText).width;
          const bw = tw + 12;
          const bh = 20;
          ctx.fillStyle = primaryColor;
          ctx.beginPath();
          ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 6);
          ctx.fill();
          ctx.fillStyle = onPrimaryColor;
          ctx.textAlign = 'center';
          ctx.direction = 'ltr';
          ctx.textBaseline = 'middle';
          ctx.fillText(degText, 0, 0.5);
          ctx.restore();
        }

        for (const c of corners) {
          ctx.fillStyle = paperColor;
          ctx.beginPath();
          ctx.arc(c.x, c.y, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    // Shift+Drag marquee selection rectangle
    if (draftMarqueeRect && draftMarqueeRect.widthMm > 0 && draftMarqueeRect.heightMm > 0) {
      const mx = draftMarqueeRect.xMm * scalePxPerMm;
      const my = draftMarqueeRect.yMm * scalePxPerMm;
      const mw = draftMarqueeRect.widthMm * scalePxPerMm;
      const mh = draftMarqueeRect.heightMm * scalePxPerMm;
      ctx.save();
      ctx.fillStyle = freeSpaceFill;
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(mx, my, mw, mh);
      ctx.strokeRect(mx, my, mw, mh);
      ctx.restore();
    }

    ctx.restore();
    ctx.restore();
  }, [
    resolvedTheme,
    viewportSize,
    pan,
    scalePxPerMm,
    page,
    sheet.marginMm,
    sheet.cutGuides,
    sheet.usedAreas,
    sheet.placements,
    selectedIdsSet,
    rotatingReadout,
    draftMarqueeRect,
    highlightedPocket,
    draftUsedRect,
    collisions,
    inboxMap,
    stickerMap,
    renderTick,
  ]);

  const screenToSheetMm = useCallback(
    (clientX: number, clientY: number): Point2D => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      return {
        x: (clientX - rect.left - pan.x) / scalePxPerMm,
        y: (clientY - rect.top - pan.y) / scalePxPerMm,
      };
    },
    [pan, scalePxPerMm],
  );

  const clientToLocal = useCallback((clientX: number, clientY: number): Point2D => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const localPt = clientToLocal(e.clientX, e.clientY);
    activePointersRef.current.set(e.pointerId, localPt);

    if (activePointersRef.current.size === 2) {
      dragRef.current = null;
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;

      const selected = sheet.placements.find((p) => p.id === selectedPlacementId);
      if (selected && !selected.locked) {
        const midMm = {
          x: (midX - pan.x) / scalePxPerMm,
          y: (midY - pan.y) / scalePxPerMm,
        };
        const lp = toLocalPoint(midMm.x, midMm.y, selected);
        const padMm = 12 / scalePxPerMm;
        if (
          Math.abs(lp.x) <= selected.widthMm / 2 + padMm &&
          Math.abs(lp.y) <= selected.heightMm / 2 + padMm
        ) {
          pinchRef.current = {
            mode: 'sticker',
            startDist: dist,
            startMidX: midX,
            startMidY: midY,
            baseZoom: zoom,
            basePanX: pan.x,
            basePanY: pan.y,
            placementId: selected.id,
            baseXMm: selected.xMm,
            baseYMm: selected.yMm,
            baseWidthMm: selected.widthMm,
            baseHeightMm: selected.heightMm,
          };
          return;
        }
      }

      pinchRef.current = {
        mode: 'viewport',
        startDist: dist,
        startMidX: midX,
        startMidY: midY,
        baseZoom: zoom,
        basePanX: pan.x,
        basePanY: pan.y,
      };
      return;
    }

    if (activePointersRef.current.size > 2) return;

    const ptMm = screenToSheetMm(e.clientX, e.clientY);

    if (markUsedAreaMode) {
      const areas = sheet.usedAreas ?? [];
      for (let i = areas.length - 1; i >= 0; i -= 1) {
        const area = areas[i];
        if (
          ptMm.x >= area.xMm &&
          ptMm.x <= area.xMm + area.widthMm &&
          ptMm.y >= area.yMm &&
          ptMm.y <= area.yMm + area.heightMm
        ) {
          onRemoveUsedArea?.(area.id);
          return;
        }
      }

      const clampedX = Math.max(0, Math.min(page.widthMm, ptMm.x));
      const clampedY = Math.max(0, Math.min(page.heightMm, ptMm.y));
      dragRef.current = {
        kind: 'mark-used',
        startXMm: clampedX,
        startYMm: clampedY,
      };
      const initRect = { xMm: clampedX, yMm: clampedY, widthMm: 0, heightMm: 0 };
      draftUsedRectRef.current = initRect;
      setDraftUsedRect(initRect);
      return;
    }

    const hitTolMm = (e.pointerType === 'touch' ? 26 : 18) / scalePxPerMm;

    const selected =
      selectedIdsSet.size <= 1
        ? sheet.placements.find((p) => p.id === selectedPlacementId)
        : undefined;
    if (selected && !selected.locked && !e.shiftKey) {
      const lp = toLocalPoint(ptMm.x, ptMm.y, selected);
      const hw = selected.widthMm / 2;
      const hh = selected.heightMm / 2;

      const rotHandleY = -hh - 22 / scalePxPerMm;
      if (Math.hypot(lp.x, lp.y - rotHandleY) <= hitTolMm) {
        const cx = selected.xMm + hw;
        const cy = selected.yMm + hh;
        dragRef.current = {
          kind: 'rotate',
          placementId: selected.id,
          centerMm: { x: cx, y: cy },
          startPointerAngle: Math.atan2(ptMm.y - cy, ptMm.x - cx),
          baseRotationDeg: selected.rotationDeg,
        };
        setRotatingReadout({ placementId: selected.id, deg: selected.rotationDeg });
        return;
      }

      const corners: readonly {
        key: HandleCorner;
        lx: number;
        ly: number;
        ax: number;
        ay: number;
      }[] = [
        { key: 'nw', lx: -hw, ly: -hh, ax: hw, ay: hh },
        { key: 'ne', lx: hw, ly: -hh, ax: -hw, ay: hh },
        { key: 'se', lx: hw, ly: hh, ax: -hw, ay: -hh },
        { key: 'sw', lx: -hw, ly: hh, ax: hw, ay: -hh },
      ];
      for (const c of corners) {
        if (Math.hypot(lp.x - c.lx, lp.y - c.ly) <= hitTolMm) {
          dragRef.current = {
            kind: 'resize',
            placementId: selected.id,
            corner: c.key,
            anchorLocalX: c.ax,
            anchorLocalY: c.ay,
            centerMm: { x: selected.xMm + hw, y: selected.yMm + hh },
            rotationRad: (selected.rotationDeg * Math.PI) / 180,
            baseWidthMm: selected.widthMm,
            baseHeightMm: selected.heightMm,
            aspectLocked: selected.aspectLocked,
          };
          return;
        }
      }
    }

    for (let i = sheet.placements.length - 1; i >= 0; i -= 1) {
      const p = sheet.placements[i];
      const lp = toLocalPoint(ptMm.x, ptMm.y, p);
      if (Math.abs(lp.x) <= p.widthMm / 2 && Math.abs(lp.y) <= p.heightMm / 2) {
        if (e.shiftKey) {
          lastTapRef.current = null;
          onSelectPlacement(p.id, { additive: true });
          return;
        }

        const now = Date.now();
        const prevTap = lastTapRef.current;
        if (
          prevTap &&
          prevTap.placementId === p.id &&
          now - prevTap.time <= 360 &&
          Math.hypot(e.clientX - prevTap.x, e.clientY - prevTap.y) <= 18
        ) {
          lastTapRef.current = null;
          dragRef.current = null;
          lastDoubleTriggerAtRef.current = now;
          onSelectPlacement(p.id);
          onDoubleTapPlacement?.(p.inboxId);
          return;
        }
        lastTapRef.current = {
          placementId: p.id,
          inboxId: p.inboxId,
          time: now,
          x: e.clientX,
          y: e.clientY,
        };

        if (selectedIdsSet.size > 1 && selectedIdsSet.has(p.id)) {
          const groupItems = sheet.placements
            .filter((item) => selectedIdsSet.has(item.id) && !item.locked)
            .map((item) => ({
              id: item.id,
              baseXMm: item.xMm,
              baseYMm: item.yMm,
            }));
          dragRef.current = {
            kind: 'move-group',
            startXMm: ptMm.x,
            startYMm: ptMm.y,
            startClientX: e.clientX,
            startClientY: e.clientY,
            pendingSingleId: p.id,
            items: groupItems,
          };
          return;
        }

        onSelectPlacement(p.id);
        if (!p.locked) {
          dragRef.current = {
            kind: 'move',
            placementId: p.id,
            startXMm: ptMm.x,
            startYMm: ptMm.y,
            baseXMm: p.xMm,
            baseYMm: p.yMm,
          };
        }
        return;
      }
    }

    lastTapRef.current = null;
    if (e.shiftKey) {
      dragRef.current = {
        kind: 'marquee',
        startXMm: ptMm.x,
        startYMm: ptMm.y,
      };
      const initMarquee = { xMm: ptMm.x, yMm: ptMm.y, widthMm: 0, heightMm: 0 };
      draftMarqueeRectRef.current = initMarquee;
      setDraftMarqueeRect(initMarquee);
      return;
    }

    onSelectPlacement(null);
    dragRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      basePanX: pan.x,
      basePanY: pan.y,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const localPt = clientToLocal(e.clientX, e.clientY);
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, localPt);
    }

    if (pinchRef.current && activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const ratio = dist / pinchRef.current.startDist;

      if (
        pinchRef.current.mode === 'sticker' &&
        pinchRef.current.placementId &&
        pinchRef.current.baseWidthMm !== undefined &&
        pinchRef.current.baseHeightMm !== undefined &&
        pinchRef.current.baseXMm !== undefined &&
        pinchRef.current.baseYMm !== undefined
      ) {
        const nextW = Math.max(MIN_STICKER_MM, pinchRef.current.baseWidthMm * ratio);
        const scale = nextW / pinchRef.current.baseWidthMm;
        const nextH = Math.max(MIN_STICKER_MM, pinchRef.current.baseHeightMm * scale);
        const dx = (nextW - pinchRef.current.baseWidthMm) / 2;
        const dy = (nextH - pinchRef.current.baseHeightMm) / 2;
        if (
          nextW > pinchRef.current.baseWidthMm + 0.2 ||
          nextH > pinchRef.current.baseHeightMm + 0.2
        ) {
          enlargedPlacementRef.current = {
            id: pinchRef.current.placementId,
            enlarged: true,
          };
        }
        onUpdatePlacement(pinchRef.current.placementId, {
          widthMm: Math.round(nextW * 10) / 10,
          heightMm: Math.round(nextH * 10) / 10,
          xMm: Math.round((pinchRef.current.baseXMm - dx) * 10) / 10,
          yMm: Math.round((pinchRef.current.baseYMm - dy) * 10) / 10,
        });
      } else {
        const nextZoom = Math.max(0.25, Math.min(4.0, pinchRef.current.baseZoom * ratio));
        const zoomFactor = nextZoom / pinchRef.current.baseZoom;
        setZoom(nextZoom);
        setPan({
          x: midX - (pinchRef.current.startMidX - pinchRef.current.basePanX) * zoomFactor,
          y: midY - (pinchRef.current.startMidY - pinchRef.current.basePanY) * zoomFactor,
        });
      }
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'pan') {
      hasCustomViewRef.current = true;
      setPan({
        x: drag.basePanX + (e.clientX - drag.startX),
        y: drag.basePanY + (e.clientY - drag.startY),
      });
      return;
    }

    const ptMm = screenToSheetMm(e.clientX, e.clientY);

    if (drag.kind === 'mark-used') {
      const endX = Math.max(0, Math.min(page.widthMm, ptMm.x));
      const endY = Math.max(0, Math.min(page.heightMm, ptMm.y));
      const minX = Math.round(Math.min(drag.startXMm, endX) * 2) / 2;
      const minY = Math.round(Math.min(drag.startYMm, endY) * 2) / 2;
      const maxX = Math.round(Math.max(drag.startXMm, endX) * 2) / 2;
      const maxY = Math.round(Math.max(drag.startYMm, endY) * 2) / 2;
      const nextDraft = {
        xMm: minX,
        yMm: minY,
        widthMm: maxX - minX,
        heightMm: maxY - minY,
      };
      draftUsedRectRef.current = nextDraft;
      setDraftUsedRect(nextDraft);
      return;
    }

    if (drag.kind === 'marquee') {
      const minX = Math.min(drag.startXMm, ptMm.x);
      const minY = Math.min(drag.startYMm, ptMm.y);
      const maxX = Math.max(drag.startXMm, ptMm.x);
      const maxY = Math.max(drag.startYMm, ptMm.y);
      const nextMarquee = {
        xMm: minX,
        yMm: minY,
        widthMm: maxX - minX,
        heightMm: maxY - minY,
      };
      draftMarqueeRectRef.current = nextMarquee;
      setDraftMarqueeRect(nextMarquee);
      return;
    }

    if (drag.kind === 'move-group') {
      const dxMm = ptMm.x - drag.startXMm;
      const dyMm = ptMm.y - drag.startYMm;
      if (drag.items.length > 0 && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 2) {
        const patches = drag.items.map((item) => ({
          id: item.id,
          xMm: Math.round((item.baseXMm + dxMm) * 10) / 10,
          yMm: Math.round((item.baseYMm + dyMm) * 10) / 10,
        }));
        if (onUpdatePlacementsBatch) {
          onUpdatePlacementsBatch(patches);
        } else {
          for (const patch of patches) {
            onUpdatePlacement(patch.id, { xMm: patch.xMm, yMm: patch.yMm });
          }
        }
      }
      return;
    }

    if (drag.kind === 'move') {
      const nextX = Math.round((drag.baseXMm + (ptMm.x - drag.startXMm)) * 10) / 10;
      const nextY = Math.round((drag.baseYMm + (ptMm.y - drag.startYMm)) * 10) / 10;
      onUpdatePlacement(drag.placementId, { xMm: nextX, yMm: nextY });
      return;
    }

    if (drag.kind === 'rotate') {
      const angleNow = Math.atan2(ptMm.y - drag.centerMm.y, ptMm.x - drag.centerMm.x);
      const deltaDeg = ((angleNow - drag.startPointerAngle) * 180) / Math.PI;
      let nextDeg = normalizeAngleDeg(drag.baseRotationDeg + deltaDeg);
      if (!e.shiftKey) {
        const nearest90 = Math.round(nextDeg / 90) * 90;
        if (Math.abs(nextDeg - nearest90) < 1.8) {
          nextDeg = normalizeAngleDeg(nearest90);
        }
      }
      setRotatingReadout({ placementId: drag.placementId, deg: nextDeg });
      onUpdatePlacement(drag.placementId, { rotationDeg: nextDeg });
      return;
    }

    if (drag.kind === 'resize') {
      const dx = ptMm.x - drag.centerMm.x;
      const dy = ptMm.y - drag.centerMm.y;
      const cos = Math.cos(-drag.rotationRad);
      const sin = Math.sin(-drag.rotationRad);
      const localX = dx * cos - dy * sin;
      const localY = dx * sin + dy * cos;

      const signX = drag.corner === 'ne' || drag.corner === 'se' ? 1 : -1;
      const signY = drag.corner === 'sw' || drag.corner === 'se' ? 1 : -1;

      let newW = Math.max(MIN_STICKER_MM, signX * (localX - drag.anchorLocalX));
      let newH = Math.max(MIN_STICKER_MM, signY * (localY - drag.anchorLocalY));

      if (drag.aspectLocked) {
        const aspect = drag.baseWidthMm / Math.max(0.1, drag.baseHeightMm);
        if (newW / aspect >= newH) {
          newH = Math.max(MIN_STICKER_MM, newW / aspect);
          newW = newH * aspect;
        } else {
          newW = Math.max(MIN_STICKER_MM, newH * aspect);
          newH = newW / aspect;
        }
      }

      const newCenterLocalX = drag.anchorLocalX + (signX * newW) / 2;
      const newCenterLocalY = drag.anchorLocalY + (signY * newH) / 2;
      const worldCenter = localToWorld(
        newCenterLocalX,
        newCenterLocalY,
        drag.centerMm.x,
        drag.centerMm.y,
        drag.rotationRad,
      );

      if (newW > drag.baseWidthMm + 0.2 || newH > drag.baseHeightMm + 0.2) {
        enlargedPlacementRef.current = {
          id: drag.placementId,
          enlarged: true,
        };
      }

      onUpdatePlacement(drag.placementId, {
        widthMm: Math.round(newW * 10) / 10,
        heightMm: Math.round(newH * 10) / 10,
        xMm: Math.round((worldCenter.x - newW / 2) * 10) / 10,
        yMm: Math.round((worldCenter.y - newH / 2) * 10) / 10,
      });
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (activePointersRef.current.size === 0) {
      const prevDrag = dragRef.current;
      dragRef.current = null;
      setRotatingReadout(null);

      if (prevDrag?.kind === 'mark-used') {
        const finalDraft = draftUsedRectRef.current;
        draftUsedRectRef.current = null;
        if (finalDraft && finalDraft.widthMm >= 4 && finalDraft.heightMm >= 4) {
          onAddUsedArea?.(finalDraft);
        }
        setDraftUsedRect(null);
      } else if (prevDrag?.kind === 'marquee') {
        const finalMarquee = draftMarqueeRectRef.current;
        draftMarqueeRectRef.current = null;
        setDraftMarqueeRect(null);
        if (finalMarquee && (finalMarquee.widthMm >= 1.5 || finalMarquee.heightMm >= 1.5)) {
          const hitIds: string[] = [];
          const mx1 = finalMarquee.xMm;
          const my1 = finalMarquee.yMm;
          const mx2 = mx1 + finalMarquee.widthMm;
          const my2 = my1 + finalMarquee.heightMm;
          for (const p of sheet.placements) {
            const rad = (p.rotationDeg * Math.PI) / 180;
            const c = Math.abs(Math.cos(rad));
            const s = Math.abs(Math.sin(rad));
            const hw = (p.widthMm * c + p.heightMm * s) / 2;
            const hh = (p.widthMm * s + p.heightMm * c) / 2;
            const cx = p.xMm + p.widthMm / 2;
            const cy = p.yMm + p.heightMm / 2;
            if (cx + hw >= mx1 && cx - hw <= mx2 && cy + hh >= my1 && cy - hh <= my2) {
              hitIds.push(p.id);
            }
          }
          if (onSelectPlacementsGroup) {
            onSelectPlacementsGroup(hitIds);
          } else {
            onSelectPlacement(hitIds[0] ?? null);
          }
        }
      } else if (
        prevDrag?.kind === 'move-group' &&
        prevDrag.pendingSingleId &&
        Math.hypot(e.clientX - prevDrag.startClientX, e.clientY - prevDrag.startClientY) < 3
      ) {
        onSelectPlacement(prevDrag.pendingSingleId);
      }

      const enlarged = enlargedPlacementRef.current;
      enlargedPlacementRef.current = null;
      if (enlarged?.enlarged && onEnlargeEnd) {
        onEnlargeEnd(enlarged.id);
      }
    }
  };

  const handleWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    hasCustomViewRef.current = true;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.25, Math.min(4.0, Math.round(zoom * factor * 100) / 100));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const stepZoom = (factor: number) => {
    hasCustomViewRef.current = true;
    const cx = viewportSize.width / 2;
    const cy = viewportSize.height / 2;
    const nextZoom = Math.max(0.25, Math.min(4.0, Math.round(zoom * factor * 100) / 100));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const setTrueScale = () => {
    hasCustomViewRef.current = true;
    const sheetPxW = page.widthMm * MM_TO_CSS_PX_96DPI;
    const sheetPxH = page.heightMm * MM_TO_CSS_PX_96DPI;
    setZoom(1);
    setPan({
      x: Math.round((viewportSize.width - sheetPxW) / 2),
      y: Math.round((viewportSize.height - sheetPxH) / 2),
    });
  };

  // Desktop mm rulers ticks (10mm minor, 50mm or 20mm major)
  const majorStepMm = scalePxPerMm >= 3.2 ? 20 : 50;
  const xTicksMm = useMemo(() => {
    const arr: number[] = [];
    for (let mm = 0; mm <= page.widthMm; mm += 10) {
      arr.push(mm);
    }
    return arr;
  }, [page.widthMm]);

  const yTicksMm = useMemo(() => {
    const arr: number[] = [];
    for (let mm = 0; mm <= page.heightMm; mm += 10) {
      arr.push(mm);
    }
    return arr;
  }, [page.heightMm]);

  return (
    <div
      ref={containerRef}
      data-testid="sheet-canvas-viewport"
      data-zoom={zoom.toFixed(2)}
      data-page-width-mm={page.widthMm}
      data-page-height-mm={page.heightMm}
      data-placement-count={sheet.placements.length}
      data-selected-count={selectedIdsSet.size}
      data-collision-count={collisionCount}
      className="relative flex-1 min-h-0 w-full overflow-hidden select-none stage-workspace"
    >
      {/* Desktop Top Horizontal mm Ruler (physical coords aligned with canvas) */}
      <div
        aria-hidden="true"
        dir="ltr"
        data-testid="sheet-ruler-x"
        className="hidden lg:block pointer-events-none absolute top-0 inset-x-0 h-6 z-10 frosted-panel border-b border-[var(--color-border)] overflow-hidden"
      >
        {xTicksMm.map((mm) => {
          const leftPx = pan.x + mm * scalePxPerMm;
          if (leftPx < -30 || leftPx > viewportSize.width + 30) return null;
          const isMajor = mm % majorStepMm === 0;
          return (
            <div
              key={mm}
              style={{ left: `${leftPx}px` }}
              className="absolute top-0 bottom-0 flex flex-col justify-end"
            >
              {isMajor && (
                <span className="text-[10px] font-medium text-[var(--color-text-muted)] tabular-nums leading-none ps-1 mb-0.5">
                  {mm}
                </span>
              )}
              <span
                className={`w-px bg-[var(--color-border)] ${isMajor ? 'h-2.5' : 'h-1.5'}`}
              />
            </div>
          );
        })}
      </div>

      {/* Desktop Start Vertical mm Ruler (mirrors side automatically in RTL via start-0) */}
      <div
        aria-hidden="true"
        data-testid="sheet-ruler-y"
        className="hidden lg:block pointer-events-none absolute top-6 bottom-0 start-0 w-6 z-10 frosted-panel border-e border-[var(--color-border)] overflow-hidden"
      >
        {yTicksMm.map((mm) => {
          const topPx = pan.y + mm * scalePxPerMm - 24;
          if (topPx < -20 || topPx > viewportSize.height + 20) return null;
          const isMajor = mm % majorStepMm === 0;
          return (
            <div
              key={mm}
              style={{ top: `${topPx}px` }}
              className="absolute inset-x-0 flex items-center justify-end"
            >
              {isMajor && (
                <span className="text-[9px] font-medium text-[var(--color-text-muted)] tabular-nums leading-none pe-1">
                  {mm}
                </span>
              )}
              <span
                className={`h-px bg-[var(--color-border)] ${isMajor ? 'w-2.5' : 'w-1.5'}`}
              />
            </div>
          );
        })}
      </div>

      <canvas
        ref={canvasRef}
        data-testid="sheet-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={(e) => {
          if (markUsedAreaMode || !onDoubleTapPlacement) return;
          if (Date.now() - lastDoubleTriggerAtRef.current < 450) return;
          const ptMm = screenToSheetMm(e.clientX, e.clientY);
          for (let i = sheet.placements.length - 1; i >= 0; i -= 1) {
            const p = sheet.placements[i];
            const lp = toLocalPoint(ptMm.x, ptMm.y, p);
            if (Math.abs(lp.x) <= p.widthMm / 2 && Math.abs(lp.y) <= p.heightMm / 2) {
              lastDoubleTriggerAtRef.current = Date.now();
              onSelectPlacement(p.id);
              onDoubleTapPlacement(p.inboxId);
              return;
            }
          }
        }}
        onWheel={handleWheel}
        className={`block w-full h-full touch-none ${
          markUsedAreaMode ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* Floating Zoom & Scale Toolbar */}
      <div className="absolute bottom-2.5 sm:bottom-3 start-2.5 lg:start-8 z-10 inline-flex items-center gap-0.5 sm:gap-1 p-1 rounded-[14px] frosted-panel border border-[var(--color-border)] shadow-[var(--shadow-subtle)] max-w-[calc(100%-1.25rem)] overflow-x-auto">
        <button
          type="button"
          onClick={() => stepZoom(0.85)}
          aria-label={t.studio.zoomOut}
          data-testid="sheet-zoom-out"
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 transition-[background-color,transform] cursor-pointer"
        >
          <IconMinus size={16} />
        </button>
        <span className="px-1.5 text-xs font-semibold tabular-nums text-[var(--color-text)] whitespace-nowrap">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => stepZoom(1.18)}
          aria-label={t.studio.zoomIn}
          data-testid="sheet-zoom-in"
          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 transition-[background-color,transform] cursor-pointer"
        >
          <IconPlus size={16} />
        </button>
        <span className="h-5 w-px bg-[var(--color-border)]" aria-hidden="true" />
        <button
          type="button"
          onClick={() => {
            hasCustomViewRef.current = false;
            fitToViewport(viewportSize.width, viewportSize.height);
          }}
          data-testid="sheet-zoom-fit"
          className="min-h-[44px] px-2.5 rounded-[10px] text-xs font-semibold text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 transition-[color,background-color,transform] cursor-pointer whitespace-nowrap"
        >
          {t.studio.zoomFit}
        </button>
        <button
          type="button"
          onClick={setTrueScale}
          data-testid="sheet-zoom-true"
          className="min-h-[44px] px-2.5 rounded-[10px] text-xs font-semibold text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 transition-[color,background-color,transform] cursor-pointer whitespace-nowrap"
        >
          {t.studio.zoomTrueScale}
        </button>
      </div>
    </div>
  );
}
