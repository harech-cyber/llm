import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import {
  ArrowLeftRight,
  Brush,
  Eraser,
  Hand,
  Lasso,
  Pipette,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CutoutCropRect, InboxRecord, StickerRecord } from '../db/models';
import { trimTransparentRgbaBorders } from '../utils/cutoutMask';
import { useI18n } from '../i18n/I18nContext';
import { getUiCopy } from '../i18n/uiCopy';
import { useTheme } from '../theme/ThemeContext';
import {
  Button,
  IconClose,
  IconRedo,
  IconUndo,
  IconWand,
  ProgressRing,
  SegmentedControl,
  Slider,
} from './ui';
import {
  DEFAULT_EDGE_REFINEMENT,
  LAB_TILE_SIZE,
  applyBrushSegmentToTiledMask,
  applyColorRangeToTiledMask,
  applyEdgeRefinementToRgba,
  applyLassoToTiledMask,
  applyMagicWandToTiledMask,
  applySmartBrushSegmentToTiledMask,
  captureTileDiffs,
  createEmptyLabHistory,
  createTiledMaskFromAlpha,
  flattenTiledMaskToAlpha,
  getLayerPixelAlpha,
  pushLabHistoryEntry,
  redoLabHistoryStep,
  undoLabHistoryStep,
  type EdgeRefinementParams,
  type LabHistoryStack,
  type LabToolId,
  type TiledAlphaMaskLayer,
} from '../utils/cutoutLabEngine';

interface CutoutLabModalProps {
  readonly open: boolean;
  readonly inboxItem: InboxRecord | null;
  readonly sticker: StickerRecord | null;
  readonly whiteBorderMm?: number;
  readonly onChangeWhiteBorder?: (mm: number) => void;
  readonly onClose: () => void;
  readonly onApply: (params: {
    readonly inboxId: string;
    readonly cutoutBlob: Blob;
    readonly thumbnailBlob: Blob;
    readonly width: number;
    readonly height: number;
    readonly cropRect?: CutoutCropRect;
  }) => Promise<void>;
}

const LAB_BORDER_PRESETS_MM = [0, 2, 3, 5] as const;

const ZOOM_PRESETS = [
  { label: 'Fit', value: -1 },
  { label: '100%', value: 1 },
  { label: '800%', value: 8 },
  { label: '1600%', value: 16 },
  { label: '3200%', value: 32 },
] as const;

export function CutoutLabModal({
  open,
  inboxItem,
  sticker,
  whiteBorderMm,
  onChangeWhiteBorder,
  onClose,
  onApply,
}: CutoutLabModalProps) {
  const { locale, t } = useI18n();
  const ui = getUiCopy(locale);
  const { resolvedTheme } = useTheme();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [tool, setTool] = useState<LabToolId>('smart-erase');
  const [subMode, setSubMode] = useState<'erase' | 'restore'>('erase');
  const [brushSize, setBrushSize] = useState<number>(32);
  const [hardness, setHardness] = useState<number>(85);
  const [tolerance, setTolerance] = useState<number>(24);
  const [refinement, setRefinement] = useState<EdgeRefinementParams>(DEFAULT_EDGE_REFINEMENT);
  const [showRefinePanel, setShowRefinePanel] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [mobileEdgesOpen, setMobileEdgesOpen] = useState<boolean>(false);
  const [loupeInfo, setLoupeInfo] = useState<{
    readonly visible: boolean;
    readonly placeEnd: boolean;
    readonly imgX: number;
    readonly imgY: number;
  }>({ visible: false, placeEnd: true, imgX: 0, imgY: 0 });
  const [isPanDragging, setIsPanDragging] = useState<boolean>(false);

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: 640,
    height: 480,
  });

  // Before/After split curtain: 100 = 100% After visible (full editing), < 100 splits screen
  const [compareOpen, setCompareOpen] = useState<boolean>(false);
  const [curtainRatio, setCurtainRatio] = useState<number>(0.5);

  const [history, setHistory] = useState<LabHistoryStack>(createEmptyLabHistory);
  const [renderTick, setRenderTick] = useState<number>(0);
  const [isApplying, setIsApplying] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<boolean>(false);

  // Offscreen pixel buffers & tiled canvases at full image resolution
  const sourceDataRef = useRef<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    originalCanvas: HTMLCanvasElement;
    compositeCanvas: HTMLCanvasElement;
  } | null>(null);
  const initialAlphaRef = useRef<Uint8Array | null>(null);
  const maskLayerRef = useRef<TiledAlphaMaskLayer | null>(null);

  // Interactive gesture & cursor state
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const brushSnapshotRef = useRef<Map<number, Uint8Array> | null>(null);
  const lastBrushPtRef = useRef<{ x: number; y: number } | null>(null);
  const smartSeedRgbRef = useRef<readonly [number, number, number] | null>(null);
  const lassoPtsRef = useRef<Array<{ x: number; y: number }>>([]);
  const panDragRef = useRef<{
    kind: 'pan' | 'curtain';
    startX: number;
    startY: number;
    basePanX: number;
    basePanY: number;
  } | null>(null);
  const touchCursorRef = useRef<{
    imgX: number;
    imgY: number;
    fingerX: number;
    fingerY: number;
    isTouch: boolean;
  } | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    startMidX: number;
    startMidY: number;
    baseZoom: number;
    basePanX: number;
    basePanY: number;
  } | null>(null);

  const fitStage = useCallback((vpW: number, vpH: number, imgW: number, imgH: number) => {
    const pad = vpW < 640 ? 24 : 56;
    const scale = Math.max(
      0.15,
      Math.min(4, Math.min((vpW - pad * 2) / Math.max(1, imgW), (vpH - pad * 2) / Math.max(1, imgH))),
    );
    const rounded = Math.round(scale * 100) / 100;
    setZoom(rounded);
    setPan({
      x: Math.round((vpW - imgW * rounded) / 2),
      y: Math.round((vpH - imgH * rounded) / 2),
    });
  }, []);

  // Rebuilds compositeCanvas cleanly from sourceDataRef + maskLayerRef + refinement
  const syncCompositeCanvas = useCallback((nextRefinement: EdgeRefinementParams) => {
    const src = sourceDataRef.current;
    const layer = maskLayerRef.current;
    if (!src || !layer) return;

    const flatAlpha = flattenTiledMaskToAlpha(layer);
    const outRgba = applyEdgeRefinementToRgba({
      sourceRgba: src.rgba,
      maskAlpha: flatAlpha,
      width: src.width,
      height: src.height,
      refinement: nextRefinement,
    });

    const ctx = src.compositeCanvas.getContext('2d');
    if (ctx) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(outRgba), src.width, src.height), 0, 0);
    }
    setRenderTick((n) => n + 1);
  }, []);

  // Fast 60fps partial patch blit during active brush stroke
  const blitBrushDirtyRect = useCallback(
    (x0: number, y0: number, x1: number, y1: number, radiusPx: number) => {
      const src = sourceDataRef.current;
      const layer = maskLayerRef.current;
      if (!src || !layer) return;
      const ctx = src.compositeCanvas.getContext('2d');
      if (!ctx) return;

      const r = Math.ceil(Math.max(1, radiusPx)) + 2;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r));
      const maxX = Math.min(src.width - 1, Math.ceil(Math.max(x0, x1) + r));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r));
      const maxY = Math.min(src.height - 1, Math.ceil(Math.max(y0, y1) + r));
      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      if (w <= 0 || h <= 0) return;

      const patch = new Uint8ClampedArray(w * h * 4);
      for (let py = minY; py <= maxY; py += 1) {
        const srcRow = py * src.width;
        const dstRow = (py - minY) * w;
        for (let px = minX; px <= maxX; px += 1) {
          const s4 = (srcRow + px) * 4;
          const d4 = (dstRow + (px - minX)) * 4;
          patch[d4] = src.rgba[s4];
          patch[d4 + 1] = src.rgba[s4 + 1];
          patch[d4 + 2] = src.rgba[s4 + 2];
          patch[d4 + 3] = getLayerPixelAlpha(layer, px, py);
        }
      }
      ctx.putImageData(new ImageData(patch, w, h), minX, minY);
      setRenderTick((n) => n + 1);
    },
    [],
  );

  // ResizeObserver for stage canvas
  useEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport({ width: rect.width, height: rect.height });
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
  }, [open]);

  // Load original oriented bitmap & active cutout mask whenever modal opens
  useEffect(() => {
    if (!open || !inboxItem) {
      sourceDataRef.current = null;
      maskLayerRef.current = null;
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setLoadError(false);
    setHistory(createEmptyLabHistory());
    setRefinement(DEFAULT_EDGE_REFINEMENT);
    setCompareOpen(false);
    setCurtainRatio(0.5);

    const loadImages = async () => {
      try {
        const origBlob = inboxItem.originalBlob ?? inboxItem.orientedBlob;
        const cutoutBlob = sticker?.cutoutBlob ?? origBlob;

        const [origBmp, cutBmp] = await Promise.all([
          createImageBitmap(origBlob, { imageOrientation: 'from-image' }),
          createImageBitmap(cutoutBlob, { imageOrientation: 'from-image' }),
        ]);

        if (cancelled) {
          origBmp.close();
          cutBmp.close();
          return;
        }

        const w = origBmp.width;
        const h = origBmp.height;

        const originalCanvas = document.createElement('canvas');
        originalCanvas.width = w;
        originalCanvas.height = h;
        const oCtx = originalCanvas.getContext('2d');
        if (!oCtx) throw new Error('2D context unavailable');
        oCtx.drawImage(origBmp, 0, 0, w, h);
        const origData = oCtx.getImageData(0, 0, w, h);

        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = w;
        maskCanvas.height = h;
        const mCtx = maskCanvas.getContext('2d');
        if (!mCtx) throw new Error('2D context unavailable');
        mCtx.clearRect(0, 0, w, h);

        const cropRect = sticker?.cropRect;
        if (
          sticker?.cutoutBlob &&
          cropRect &&
          cropRect.sourceWidth > 0 &&
          cropRect.sourceHeight > 0
        ) {
          const sx = (cropRect.x / cropRect.sourceWidth) * w;
          const sy = (cropRect.y / cropRect.sourceHeight) * h;
          const sw = (cropRect.width / cropRect.sourceWidth) * w;
          const sh = (cropRect.height / cropRect.sourceHeight) * h;
          mCtx.drawImage(cutBmp, sx, sy, sw, sh);
        } else {
          mCtx.drawImage(cutBmp, 0, 0, w, h);
        }
        const cutData = mCtx.getImageData(0, 0, w, h);

        origBmp.close();
        cutBmp.close();

        const alpha = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i += 1) {
          alpha[i] = cutData.data[i * 4 + 3];
        }

        const compositeCanvas = document.createElement('canvas');
        compositeCanvas.width = w;
        compositeCanvas.height = h;

        sourceDataRef.current = {
          width: w,
          height: h,
          rgba: new Uint8ClampedArray(origData.data),
          originalCanvas,
          compositeCanvas,
        };
        initialAlphaRef.current = alpha;
        maskLayerRef.current = createTiledMaskFromAlpha(w, h, alpha, LAB_TILE_SIZE);

        syncCompositeCanvas(DEFAULT_EDGE_REFINEMENT);

        const el = stageRef.current;
        if (el) {
          const r = el.getBoundingClientRect();
          fitStage(r.width || 640, r.height || 480, w, h);
        }
      } catch (err) {
        console.error('Failed to open Precision Cutout Lab:', err);
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    void loadImages();
    return () => {
      cancelled = true;
    };
  }, [open, inboxItem, sticker, fitStage, syncCompositeCanvas]);

  const handleUndo = useCallback(() => {
    const layer = maskLayerRef.current;
    if (!layer) return;
    const res = undoLabHistoryStep(layer, history, refinement);
    if (!res.applied) return;
    setHistory(res.history);
    setRefinement(res.refinement);
    syncCompositeCanvas(res.refinement);
  }, [history, refinement, syncCompositeCanvas]);

  const handleRedo = useCallback(() => {
    const layer = maskLayerRef.current;
    if (!layer) return;
    const res = redoLabHistoryStep(layer, history, refinement);
    if (!res.applied) return;
    setHistory(res.history);
    setRefinement(res.refinement);
    syncCompositeCanvas(res.refinement);
  }, [history, refinement, syncCompositeCanvas]);

  const handleResetMask = useCallback(() => {
    const src = sourceDataRef.current;
    const initial = initialAlphaRef.current;
    const layer = maskLayerRef.current;
    if (!src || !initial || !layer) return;

    const snapshots = new Map<number, Uint8Array>();
    for (let i = 0; i < layer.tiles.length; i += 1) {
      snapshots.set(i, new Uint8Array(layer.tiles[i]));
    }
    const fresh = createTiledMaskFromAlpha(src.width, src.height, initial, LAB_TILE_SIZE);
    for (let i = 0; i < layer.tiles.length; i += 1) {
      layer.tiles[i] = fresh.tiles[i];
    }
    const diffs = captureTileDiffs(layer, snapshots);
    setHistory((prev) =>
      pushLabHistoryEntry(prev, {
        kind: 'mask',
        label: 'reset',
        tileDiffs: diffs,
      }),
    );
    setRefinement(DEFAULT_EDGE_REFINEMENT);
    syncCompositeCanvas(DEFAULT_EDGE_REFINEMENT);
  }, [syncCompositeCanvas]);

  // Keyboard shortcuts (Ctrl+Z / Ctrl+Shift+Z / Esc)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleUndo, handleRedo, onClose]);

  // Draw stage viewport (checkerboard + After composite + optional Before split curtain + Pixel Grid >= 8x + Lasso + Offset Touch Reticle)
  useEffect(() => {
    void resolvedTheme;
    if (!open) return;
    const canvas = canvasRef.current;
    const src = sourceDataRef.current;
    if (!canvas) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.floor(viewport.width * dpr));
    const targetH = Math.max(1, Math.floor(viewport.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewport.width, viewport.height);

    if (!src) {
      ctx.restore();
      return;
    }

    const styles = getComputedStyle(document.documentElement);
    const token = (name: string) => styles.getPropertyValue(name).trim();
    const checkerA = token('--color-checker-a');
    const checkerB = token('--color-checker-b');
    const primaryColor = token('--color-primary');
    const onPrimaryColor = token('--color-on-primary');
    const dangerColor = token('--color-danger');
    const gridStroke = token('--color-lab-grid');
    const frameStroke = token('--color-lab-frame');
    const lassoFill = token('--color-lab-lasso-fill');
    const touchGuideColor = token('--color-lab-touch-guide');

    const drawW = src.width * zoom;
    const drawH = src.height * zoom;

    // Transparency checkerboard inside image bounds
    ctx.save();
    ctx.beginPath();
    ctx.rect(pan.x, pan.y, drawW, drawH);
    ctx.clip();

    const checkerPx = 12;
    ctx.fillStyle = checkerA;
    ctx.fillRect(pan.x, pan.y, drawW, drawH);
    ctx.fillStyle = checkerB;
    const startX = Math.max(0, Math.floor(pan.x / checkerPx) * checkerPx);
    const startY = Math.max(0, Math.floor(pan.y / checkerPx) * checkerPx);
    const endX = Math.min(viewport.width, pan.x + drawW);
    const endY = Math.min(viewport.height, pan.y + drawH);
    for (let y = startY; y < endY; y += checkerPx) {
      const rowEven = Math.round(y / checkerPx) % 2 === 0;
      for (let x = startX; x < endX; x += checkerPx) {
        const colEven = Math.round(x / checkerPx) % 2 === 0;
        if (rowEven !== colEven) {
          ctx.fillRect(x, y, checkerPx, checkerPx);
        }
      }
    }

    ctx.imageSmoothingEnabled = zoom < 4;

    if (compareOpen) {
      const splitX = Math.max(pan.x, Math.min(pan.x + drawW, viewport.width * curtainRatio));
      // Left side = Original ("Before")
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, viewport.height);
      ctx.clip();
      ctx.drawImage(src.originalCanvas, pan.x, pan.y, drawW, drawH);
      ctx.restore();

      // Right side = Edited Cutout ("After")
      ctx.save();
      ctx.beginPath();
      ctx.rect(splitX, 0, viewport.width - splitX, viewport.height);
      ctx.clip();
      ctx.drawImage(src.compositeCanvas, pan.x, pan.y, drawW, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(src.compositeCanvas, pan.x, pan.y, drawW, drawH);
    }

    // Crisp Pixel Grid when zoom >= 800% (zoom >= 8)
    if (zoom >= 8) {
      const visibleMinX = Math.max(0, Math.floor(-pan.x / zoom));
      const visibleMaxX = Math.min(src.width, Math.ceil((viewport.width - pan.x) / zoom));
      const visibleMinY = Math.max(0, Math.floor(-pan.y / zoom));
      const visibleMaxY = Math.min(src.height, Math.ceil((viewport.height - pan.y) / zoom));

      ctx.strokeStyle = gridStroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let ix = visibleMinX; ix <= visibleMaxX; ix += 1) {
        const sx = Math.round(pan.x + ix * zoom) + 0.5;
        ctx.moveTo(sx, pan.y + visibleMinY * zoom);
        ctx.lineTo(sx, pan.y + visibleMaxY * zoom);
      }
      for (let iy = visibleMinY; iy <= visibleMaxY; iy += 1) {
        const sy = Math.round(pan.y + iy * zoom) + 0.5;
        ctx.moveTo(pan.x + visibleMinX * zoom, sy);
        ctx.lineTo(pan.x + visibleMaxX * zoom, sy);
      }
      ctx.stroke();
    }

    // Active Lasso Marquee
    if (lassoPtsRef.current.length > 1) {
      ctx.save();
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.fillStyle = lassoFill;
      ctx.beginPath();
      for (let i = 0; i < lassoPtsRef.current.length; i += 1) {
        const sx = pan.x + lassoPtsRef.current[i].x * zoom;
        const sy = pan.y + lassoPtsRef.current[i].y * zoom;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();

    // Image frame outline
    ctx.strokeStyle = frameStroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(pan.x, pan.y, drawW, drawH);

    // Split Curtain Handle Overlay
    if (compareOpen) {
      const splitX = Math.max(24, Math.min(viewport.width - 24, viewport.width * curtainRatio));
      ctx.save();
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, viewport.height);
      ctx.stroke();

      ctx.fillStyle = primaryColor;
      ctx.beginPath();
      ctx.arc(splitX, viewport.height / 2, 16, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = onPrimaryColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(splitX - 6, viewport.height / 2);
      ctx.lineTo(splitX + 6, viewport.height / 2);
      ctx.stroke();
      ctx.restore();
    }

    // Precision Reticle (1:1 exact touch point — never offset or shifted)
    const cursor = touchCursorRef.current;
    if (
      cursor &&
      (tool === 'smart-erase' ||
        tool === 'erase' ||
        tool === 'restore' ||
        tool === 'wand' ||
        tool === 'color-range')
    ) {
      const sx = pan.x + cursor.imgX * zoom;
      const sy = pan.y + cursor.imgY * zoom;

      ctx.save();
      if (tool === 'smart-erase' || tool === 'erase' || tool === 'restore') {
        const radiusScreen = Math.max(4, (brushSize * 0.5) * zoom);
        ctx.strokeStyle =
          tool === 'smart-erase' ? primaryColor : tool === 'erase' ? dangerColor : primaryColor;
        ctx.lineWidth = 1.85;
        ctx.beginPath();
        ctx.arc(sx, sy, radiusScreen, 0, Math.PI * 2);
        ctx.stroke();

        if (cursor.isTouch) {
          // Outer visibility ring so users clearly see brush boundary around fingertip
          ctx.strokeStyle = touchGuideColor;
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.arc(sx, sy, radiusScreen + 12, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = primaryColor;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(sx - 10, sy);
        ctx.lineTo(sx + 10, sy);
        ctx.moveTo(sx, sy - 10);
        ctx.lineTo(sx, sy + 10);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }, [open, viewport, zoom, pan, compareOpen, curtainRatio, tool, brushSize, renderTick, resolvedTheme]);

  // Live 2.8x Magnifier Loupe rendering whenever touching / actively drawing
  useEffect(() => {
    if (!open || !loupeInfo.visible) return;
    const lCanvas = loupeCanvasRef.current;
    const src = sourceDataRef.current;
    if (!lCanvas || !src) return;

    const sizeCss = 112;
    const dpr = window.devicePixelRatio || 1;
    const pxW = Math.round(sizeCss * dpr);
    if (lCanvas.width !== pxW || lCanvas.height !== pxW) {
      lCanvas.width = pxW;
      lCanvas.height = pxW;
    }
    const ctx = lCanvas.getContext('2d');
    if (!ctx) return;

    const styles = getComputedStyle(document.documentElement);
    const checkerA = styles.getPropertyValue('--color-checker-a').trim();
    const checkerB = styles.getPropertyValue('--color-checker-b').trim();
    const primaryColor = styles.getPropertyValue('--color-primary').trim();
    const dangerColor = styles.getPropertyValue('--color-danger').trim();

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, sizeCss, sizeCss);

    // Checkerboard inside loupe
    const chk = 10;
    ctx.fillStyle = checkerA;
    ctx.fillRect(0, 0, sizeCss, sizeCss);
    ctx.fillStyle = checkerB;
    for (let y = 0; y < sizeCss; y += chk) {
      for (let x = 0; x < sizeCss; x += chk) {
        if ((Math.round(y / chk) + Math.round(x / chk)) % 2 === 1) {
          ctx.fillRect(x, y, chk, chk);
        }
      }
    }

    // Draw zoomed slice centered precisely on (imgX, imgY)
    const loupeZoom = Math.max(zoom * 2.4, 2.8);
    const half = sizeCss / 2;
    ctx.imageSmoothingEnabled = loupeZoom < 4;
    ctx.drawImage(
      src.compositeCanvas,
      half - loupeInfo.imgX * loupeZoom,
      half - loupeInfo.imgY * loupeZoom,
      src.width * loupeZoom,
      src.height * loupeZoom,
    );

    // Brush ring & crosshair centered at loupe center
    const ringColor = tool === 'erase' ? dangerColor : primaryColor;
    if (tool === 'smart-erase' || tool === 'erase' || tool === 'restore') {
      const rLoupe = Math.max(4, (brushSize * 0.5) * loupeZoom);
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(half, half, rLoupe, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(half - 8, half);
    ctx.lineTo(half + 8, half);
    ctx.moveTo(half, half - 8);
    ctx.lineTo(half, half + 8);
    ctx.stroke();
    ctx.restore();
  }, [open, loupeInfo, zoom, tool, brushSize, renderTick, resolvedTheme]);

  const stageToImageCoords = useCallback(
    (clientX: number, clientY: number): { imgX: number; imgY: number; fingerX: number; fingerY: number } => {
      const canvas = canvasRef.current;
      if (!canvas) return { imgX: 0, imgY: 0, fingerX: 0, fingerY: 0 };
      const rect = canvas.getBoundingClientRect();
      const fingerX = clientX - rect.left;
      const fingerY = clientY - rect.top;
      return {
        imgX: (fingerX - pan.x) / zoom,
        imgY: (fingerY - pan.y) / zoom,
        fingerX,
        fingerY,
      };
    },
    [pan, zoom],
  );

  const effectiveMode = useMemo<'erase' | 'restore'>(() => {
    if (tool === 'erase' || tool === 'smart-erase') return 'erase';
    if (tool === 'restore') return 'restore';
    return subMode;
  }, [tool, subMode]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const src = sourceDataRef.current;
    const layer = maskLayerRef.current;
    if (!src || !layer) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic or already-cancelled pointer capture errors
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    activePointersRef.current.set(e.pointerId, { x: localX, y: localY });

    // Two-finger pinch zoom & pan: restore any un-committed finger-1 tiles before pinching!
    if (activePointersRef.current.size === 2) {
      if (brushSnapshotRef.current && brushSnapshotRef.current.size > 0) {
        for (const [tileIdx, prevTile] of brushSnapshotRef.current.entries()) {
          layer.tiles[tileIdx] = prevTile;
        }
        syncCompositeCanvas(refinement);
      }
      brushSnapshotRef.current = null;
      lastBrushPtRef.current = null;
      lassoPtsRef.current = [];
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      pinchRef.current = {
        startDist: dist,
        startMidX: (pts[0].x + pts[1].x) / 2,
        startMidY: (pts[0].y + pts[1].y) / 2,
        baseZoom: zoom,
        basePanX: pan.x,
        basePanY: pan.y,
      };
      return;
    }

    if (activePointersRef.current.size > 2) return;

    // Split curtain drag handle check
    if (compareOpen) {
      const splitX = Math.max(24, Math.min(viewport.width - 24, viewport.width * curtainRatio));
      if (Math.abs(localX - splitX) <= 24) {
        panDragRef.current = {
          kind: 'curtain',
          startX: e.clientX,
          startY: e.clientY,
          basePanX: pan.x,
          basePanY: pan.y,
        };
        return;
      }
    }

    // Pan tool, middle click, or Alt+drag pans viewport cleanly
    if (tool === 'pan' || e.button === 1 || e.altKey) {
      panDragRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        basePanX: pan.x,
        basePanY: pan.y,
      };
      setIsPanDragging(true);
      return;
    }

    const isTouch = e.pointerType === 'touch';
    const pt = stageToImageCoords(e.clientX, e.clientY);
    touchCursorRef.current = { ...pt, isTouch };
    setMobileEdgesOpen(false);

    if (
      (isTouch || viewport.width < 1024) &&
      (tool === 'smart-erase' || tool === 'erase' || tool === 'restore' || tool === 'lasso')
    ) {
      setLoupeInfo({
        visible: true,
        placeEnd: pt.fingerX < viewport.width * 0.52,
        imgX: pt.imgX,
        imgY: pt.imgY,
      });
    }

    if (tool === 'smart-erase') {
      const ix = Math.max(0, Math.min(src.width - 1, Math.floor(pt.imgX)));
      const iy = Math.max(0, Math.min(src.height - 1, Math.floor(pt.imgY)));
      const idx4 = (iy * src.width + ix) * 4;
      const seedRgb: readonly [number, number, number] = [
        src.rgba[idx4],
        src.rgba[idx4 + 1],
        src.rgba[idx4 + 2],
      ];
      smartSeedRgbRef.current = seedRgb;
      const snapshots = new Map<number, Uint8Array>();
      brushSnapshotRef.current = snapshots;
      lastBrushPtRef.current = { x: pt.imgX, y: pt.imgY };
      applySmartBrushSegmentToTiledMask({
        layer,
        sourceRgba: src.rgba,
        x0: pt.imgX,
        y0: pt.imgY,
        x1: pt.imgX,
        y1: pt.imgY,
        radiusPx: brushSize / 2,
        hardness: hardness / 100,
        targetRgb: seedRgb,
        tolerance,
        mode: 'erase',
        prevSnapshots: snapshots,
      });
      blitBrushDirtyRect(pt.imgX, pt.imgY, pt.imgX, pt.imgY, brushSize / 2);
      return;
    }

    if (tool === 'erase' || tool === 'restore') {
      const snapshots = new Map<number, Uint8Array>();
      brushSnapshotRef.current = snapshots;
      lastBrushPtRef.current = { x: pt.imgX, y: pt.imgY };
      applyBrushSegmentToTiledMask({
        layer,
        x0: pt.imgX,
        y0: pt.imgY,
        x1: pt.imgX,
        y1: pt.imgY,
        radiusPx: brushSize / 2,
        hardness: hardness / 100,
        mode: effectiveMode,
        prevSnapshots: snapshots,
      });
      blitBrushDirtyRect(pt.imgX, pt.imgY, pt.imgX, pt.imgY, brushSize / 2);
      return;
    }

    if (tool === 'wand') {
      const diffs = applyMagicWandToTiledMask({
        layer,
        sourceRgba: src.rgba,
        seedX: pt.imgX,
        seedY: pt.imgY,
        tolerance,
        mode: effectiveMode,
      });
      if (diffs.length > 0) {
        setHistory((prev) =>
          pushLabHistoryEntry(prev, {
            kind: 'mask',
            label: 'wand',
            tileDiffs: diffs,
          }),
        );
        syncCompositeCanvas(refinement);
      }
      return;
    }

    if (tool === 'color-range') {
      const ix = Math.max(0, Math.min(src.width - 1, Math.floor(pt.imgX)));
      const iy = Math.max(0, Math.min(src.height - 1, Math.floor(pt.imgY)));
      const idx4 = (iy * src.width + ix) * 4;
      const targetRgb: readonly [number, number, number] = [
        src.rgba[idx4],
        src.rgba[idx4 + 1],
        src.rgba[idx4 + 2],
      ];
      const diffs = applyColorRangeToTiledMask({
        layer,
        sourceRgba: src.rgba,
        targetRgb,
        tolerance,
        mode: effectiveMode,
      });
      if (diffs.length > 0) {
        setHistory((prev) =>
          pushLabHistoryEntry(prev, {
            kind: 'mask',
            label: 'color-range',
            tileDiffs: diffs,
          }),
        );
        syncCompositeCanvas(refinement);
      }
      return;
    }

    if (tool === 'lasso') {
      lassoPtsRef.current = [{ x: pt.imgX, y: pt.imgY }];
      setRenderTick((n) => n + 1);
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const src = sourceDataRef.current;
    const layer = maskLayerRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: localX, y: localY });
    }

    // Active 2-finger pinch zoom & pan
    if (pinchRef.current && activePointersRef.current.size === 2) {
      setLoupeInfo((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const ratio = dist / pinchRef.current.startDist;
      const nextZoom = Math.max(0.25, Math.min(32, Math.round(pinchRef.current.baseZoom * ratio * 100) / 100));
      const factor = nextZoom / pinchRef.current.baseZoom;
      setZoom(nextZoom);
      setPan({
        x: midX - (pinchRef.current.startMidX - pinchRef.current.basePanX) * factor,
        y: midY - (pinchRef.current.startMidY - pinchRef.current.basePanY) * factor,
      });
      return;
    }

    if (panDragRef.current?.kind === 'curtain') {
      const nextRatio = Math.max(0.05, Math.min(0.95, localX / Math.max(1, viewport.width)));
      setCurtainRatio(nextRatio);
      return;
    }

    if (panDragRef.current?.kind === 'pan') {
      setPan({
        x: panDragRef.current.basePanX + (e.clientX - panDragRef.current.startX),
        y: panDragRef.current.basePanY + (e.clientY - panDragRef.current.startY),
      });
      return;
    }

    const isTouch = e.pointerType === 'touch';
    const pt = stageToImageCoords(e.clientX, e.clientY);
    touchCursorRef.current = { ...pt, isTouch };

    if (!src || !layer) {
      setRenderTick((n) => n + 1);
      return;
    }

    if (tool === 'smart-erase' && brushSnapshotRef.current && lastBrushPtRef.current && smartSeedRgbRef.current) {
      const x0 = lastBrushPtRef.current.x;
      const y0 = lastBrushPtRef.current.y;
      if (isTouch || viewport.width < 1024) {
        setLoupeInfo({
          visible: true,
          placeEnd: pt.fingerX < viewport.width * 0.52,
          imgX: pt.imgX,
          imgY: pt.imgY,
        });
      }
      applySmartBrushSegmentToTiledMask({
        layer,
        sourceRgba: src.rgba,
        x0,
        y0,
        x1: pt.imgX,
        y1: pt.imgY,
        radiusPx: brushSize / 2,
        hardness: hardness / 100,
        targetRgb: smartSeedRgbRef.current,
        tolerance,
        mode: 'erase',
        prevSnapshots: brushSnapshotRef.current,
      });
      lastBrushPtRef.current = { x: pt.imgX, y: pt.imgY };
      blitBrushDirtyRect(x0, y0, pt.imgX, pt.imgY, brushSize / 2);
      return;
    }

    if ((tool === 'erase' || tool === 'restore') && brushSnapshotRef.current && lastBrushPtRef.current) {
      const x0 = lastBrushPtRef.current.x;
      const y0 = lastBrushPtRef.current.y;
      if (isTouch || viewport.width < 1024) {
        setLoupeInfo({
          visible: true,
          placeEnd: pt.fingerX < viewport.width * 0.52,
          imgX: pt.imgX,
          imgY: pt.imgY,
        });
      }
      applyBrushSegmentToTiledMask({
        layer,
        x0,
        y0,
        x1: pt.imgX,
        y1: pt.imgY,
        radiusPx: brushSize / 2,
        hardness: hardness / 100,
        mode: effectiveMode,
        prevSnapshots: brushSnapshotRef.current,
      });
      lastBrushPtRef.current = { x: pt.imgX, y: pt.imgY };
      blitBrushDirtyRect(x0, y0, pt.imgX, pt.imgY, brushSize / 2);
      return;
    }

    if (tool === 'lasso' && lassoPtsRef.current.length > 0) {
      const last = lassoPtsRef.current[lassoPtsRef.current.length - 1];
      if (Math.hypot(pt.imgX - last.x, pt.imgY - last.y) >= 1.5 / Math.max(0.25, zoom)) {
        lassoPtsRef.current.push({ x: pt.imgX, y: pt.imgY });
      }
      if (isTouch || viewport.width < 1024) {
        setLoupeInfo({
          visible: true,
          placeEnd: pt.fingerX < viewport.width * 0.52,
          imgX: pt.imgX,
          imgY: pt.imgY,
        });
      }
      setRenderTick((n) => n + 1);
      return;
    }

    setRenderTick((n) => n + 1);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore already-released capture errors
    }
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }

    panDragRef.current = null;
    setIsPanDragging(false);
    smartSeedRgbRef.current = null;
    setLoupeInfo((prev) => (prev.visible ? { ...prev, visible: false } : prev));

    const layer = maskLayerRef.current;
    if (layer && brushSnapshotRef.current) {
      const diffs = captureTileDiffs(layer, brushSnapshotRef.current);
      if (diffs.length > 0) {
        setHistory((prev) =>
          pushLabHistoryEntry(prev, {
            kind: 'mask',
            label: tool === 'smart-erase' ? 'smart-erase' : effectiveMode,
            tileDiffs: diffs,
          }),
        );
        if (refinement.featherPx > 0 || refinement.shiftPx !== 0 || refinement.defringePct > 0) {
          syncCompositeCanvas(refinement);
        }
      }
      brushSnapshotRef.current = null;
      lastBrushPtRef.current = null;
    }

    if (layer && tool === 'lasso' && lassoPtsRef.current.length >= 3) {
      const pts = [...lassoPtsRef.current];
      lassoPtsRef.current = [];
      const diffs = applyLassoToTiledMask({
        layer,
        points: pts,
        mode: effectiveMode,
      });
      if (diffs.length > 0) {
        setHistory((prev) =>
          pushLabHistoryEntry(prev, {
            kind: 'mask',
            label: 'lasso',
            tileDiffs: diffs,
          }),
        );
        syncCompositeCanvas(refinement);
      } else {
        setRenderTick((n) => n + 1);
      }
    } else {
      lassoPtsRef.current = [];
    }

    if (e.pointerType === 'touch') {
      touchCursorRef.current = null;
      setRenderTick((n) => n + 1);
    }
  };

  const handleWheel = (e: ReactWheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.25 : 0.8;
    const nextZoom = Math.max(0.25, Math.min(32, Math.round(zoom * factor * 100) / 100));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const applyZoomPreset = (value: number) => {
    const src = sourceDataRef.current;
    if (!src) return;
    if (value < 0) {
      fitStage(viewport.width, viewport.height, src.width, src.height);
      return;
    }
    const cx = viewport.width / 2;
    const cy = viewport.height / 2;
    const nextZoom = Math.max(0.25, Math.min(32, value));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const stepZoom = (factor: number) => {
    const cx = viewport.width / 2;
    const cy = viewport.height / 2;
    const nextZoom = Math.max(0.25, Math.min(32, Math.round(zoom * factor * 100) / 100));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  const updateRefinement = (patch: Partial<EdgeRefinementParams>) => {
    const next: EdgeRefinementParams = { ...refinement, ...patch };
    setHistory((prev) =>
      pushLabHistoryEntry(prev, {
        kind: 'refinement',
        label: 'refine',
        tileDiffs: [],
        refinementBefore: refinement,
        refinementAfter: next,
      }),
    );
    setRefinement(next);
    syncCompositeCanvas(next);
  };

  const handleApplyCutout = async () => {
    const src = sourceDataRef.current;
    if (!inboxItem || !src) return;
    setIsApplying(true);
    try {
      const compCtx = src.compositeCanvas.getContext('2d');
      if (!compCtx) throw new Error('2D context unavailable');
      const fullData = compCtx.getImageData(0, 0, src.width, src.height);
      const trimmed = trimTransparentRgbaBorders(
        fullData.data,
        src.width,
        src.height,
        2,
        28,
      );

      const outCanvas = document.createElement('canvas');
      outCanvas.width = trimmed.width;
      outCanvas.height = trimmed.height;
      const outCtx = outCanvas.getContext('2d');
      if (!outCtx) throw new Error('2D context unavailable');
      outCtx.putImageData(
        new ImageData(new Uint8ClampedArray(trimmed.rgba), trimmed.width, trimmed.height),
        0,
        0,
      );

      const cutoutBlob = await new Promise<Blob>((resolve, reject) => {
        outCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode PNG'))),
          'image/png',
        );
      });

      const thumbScale = Math.min(1, 256 / Math.max(trimmed.width, trimmed.height));
      const tCanvas = document.createElement('canvas');
      tCanvas.width = Math.max(1, Math.round(trimmed.width * thumbScale));
      tCanvas.height = Math.max(1, Math.round(trimmed.height * thumbScale));
      const tCtx = tCanvas.getContext('2d');
      if (tCtx) {
        tCtx.drawImage(outCanvas, 0, 0, tCanvas.width, tCanvas.height);
      }
      const thumbnailBlob = await new Promise<Blob>((resolve, reject) => {
        tCanvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode thumbnail'))),
          'image/png',
        );
      });

      await onApply({
        inboxId: inboxItem.id,
        cutoutBlob,
        thumbnailBlob,
        width: trimmed.width,
        height: trimmed.height,
        cropRect: {
          x: trimmed.cropX,
          y: trimmed.cropY,
          width: trimmed.width,
          height: trimmed.height,
          sourceWidth: src.width,
          sourceHeight: src.height,
        },
      });
      onClose();
    } finally {
      setIsApplying(false);
    }
  };

  if (!open || !inboxItem) return null;

  const zoomPct = Math.round(zoom * 100);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.studio.cutoutLabTitle}
      data-testid="cutout-lab-modal"
      data-zoom-pct={zoomPct}
      data-undo-count={history.undoStack.length}
      data-redo-count={history.redoStack.length}
      data-tool={tool}
      className="fixed inset-0 z-50 flex flex-col bg-[var(--color-bg)]"
    >
      {/* Top Bar */}
      <header className="theme-surface shrink-0 pt-safe border-b border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="h-14 px-3 sm:px-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            aria-label={t.studio.closeDialog}
            data-testid="lab-close-button"
            className="min-w-[44px] px-2.5"
          >
            <IconClose size={18} />
          </Button>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-[var(--color-text)] truncate">
              {t.studio.cutoutLabTitle}
            </h2>
            <p className="hidden sm:block text-xs text-[var(--color-text-muted)] truncate">
              {t.studio.cutoutLabSubtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleUndo}
            disabled={history.undoStack.length === 0}
            aria-label={t.studio.labUndoAction}
            data-testid="lab-undo-button"
            className="px-2.5"
          >
            <IconUndo size={16} />
            <span className="hidden md:inline">{t.studio.labUndoAction}</span>
            {history.undoStack.length > 0 && (
              <span className="tabular-nums text-[11px] text-[var(--color-text-muted)]">
                ({history.undoStack.length})
              </span>
            )}
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={handleRedo}
            disabled={history.redoStack.length === 0}
            aria-label={t.studio.labRedoAction}
            data-testid="lab-redo-button"
            className="px-2.5"
          >
            <IconRedo size={16} />
            <span className="hidden md:inline">{t.studio.labRedoAction}</span>
          </Button>

          <button
            type="button"
            onClick={() => setCompareOpen((v) => !v)}
            aria-pressed={compareOpen}
            data-testid="lab-compare-toggle"
            className={`min-h-[44px] px-2.5 inline-flex items-center gap-1.5 rounded-[14px] border text-xs font-semibold cursor-pointer active:scale-[0.97] transition-[color,background-color,border-color,transform] duration-200 ${
              compareOpen
                ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-2)] text-[var(--color-text)]'
            }`}
          >
            <ArrowLeftRight className="w-4 h-4 shrink-0" />
            <span className="hidden sm:inline">
              {t.studio.labBeforeLabel}/{t.studio.labAfterLabel}
            </span>
          </button>

          <Button
            variant="primary"
            size="sm"
            loading={isApplying}
            disabled={isApplying || isLoading || loadError}
            onClick={() => void handleApplyCutout()}
            data-testid="lab-apply-button"
            className="px-3 sm:px-4"
          >
            {t.studio.labApplyAction}
          </Button>
        </div>
        </div>
      </header>

      {/* Main Lab Workspace */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Stage Canvas */}
        <div
          ref={stageRef}
          className="stage-workspace relative flex-1 min-h-0 overflow-hidden bg-[var(--color-workspace)]"
        >
          <canvas
            ref={canvasRef}
            data-testid="lab-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onWheel={handleWheel}
            className={`block w-full h-full touch-none ${
              tool === 'pan' ? (isPanDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-crosshair'
            }`}
          />

          {/* Loading & Friendly Error States */}
          {isLoading && (
            <div className="absolute inset-0 z-20 flex items-center justify-center p-4 pointer-events-none">
              <div className="frosted-panel rounded-[20px] border border-[var(--color-border)] px-5 py-3.5 shadow-[var(--shadow-elevated)] inline-flex items-center gap-3">
                <ProgressRing value={65} size={32} showLabel={false} />
                <span className="text-sm font-semibold text-[var(--color-text)]">
                  {t.studio.stateProcessing}
                </span>
              </div>
            </div>
          )}

          {loadError && !isLoading && (
            <div className="absolute inset-0 z-20 flex items-center justify-center p-4">
              <div
                role="alert"
                className="max-w-sm w-full rounded-[20px] border border-[var(--color-danger)] bg-[var(--color-surface)] p-5 shadow-[var(--shadow-elevated)] text-center flex flex-col items-center gap-3"
              >
                <p className="text-sm font-semibold text-[var(--color-danger)]">
                  {t.system.cutoutErrorNotice}
                </p>
                <Button variant="secondary" size="sm" onClick={onClose}>
                  {t.studio.closeDialog}
                </Button>
              </div>
            </div>
          )}

          {/* Before / After Labels when curtain active */}
          {compareOpen && (
            <div className="pointer-events-none absolute top-3 inset-x-3 flex justify-between text-xs font-bold">
              <span className="px-2.5 py-1 rounded-[10px] bg-[var(--color-slate)] text-[var(--color-on-slate)] shadow-[var(--shadow-subtle)]">
                {t.studio.labBeforeLabel}
              </span>
              <span className="px-2.5 py-1 rounded-[10px] bg-[var(--color-primary)] text-[var(--color-on-primary)] shadow-[var(--shadow-subtle)]">
                {t.studio.labAfterLabel}
              </span>
            </div>
          )}

          {/* Live Floating Touch Magnifier Loupe (positions opposite the finger so it is never hidden) */}
          {loupeInfo.visible && (
            <div
              data-testid="lab-magnifier-loupe"
              className={`pointer-events-none absolute top-3 z-30 w-[112px] h-[112px] rounded-full border-2 border-[var(--color-primary)] shadow-[var(--shadow-elevated)] overflow-hidden bg-[var(--color-surface)] ${
                loupeInfo.placeEnd ? 'end-3' : 'start-3'
              }`}
            >
              <canvas ref={loupeCanvasRef} className="w-full h-full block" />
            </div>
          )}

          {/* Pixel grid badge */}
          {zoom >= 8 && (
            <span
              data-testid="lab-pixel-grid-badge"
              className="pointer-events-none absolute top-3 start-3 px-2.5 py-1 rounded-[10px] frosted-panel border border-[var(--color-border)] text-xs font-semibold tabular-nums text-[var(--color-primary)] shadow-[var(--shadow-subtle)]"
            >
              {t.studio.labPixelGridLabel} · {zoomPct}%
            </span>
          )}

          {/* Compact Zoom Pill */}
          <div className="absolute bottom-2.5 start-2.5 z-10 inline-flex items-center gap-0.5 sm:gap-1 p-1 rounded-[14px] frosted-panel border border-[var(--color-border)] shadow-[var(--shadow-subtle)] max-w-[calc(100%-1.25rem)] overflow-x-auto">
            <button
              type="button"
              onClick={() => stepZoom(0.75)}
              aria-label={t.studio.zoomOut}
              data-testid="lab-zoom-out"
              className="min-h-[38px] min-w-[36px] inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 cursor-pointer"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => stepZoom(1.35)}
              aria-label={t.studio.zoomIn}
              data-testid="lab-zoom-in"
              className="min-h-[38px] min-w-[36px] inline-flex items-center justify-center rounded-[10px] text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-95 cursor-pointer"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            {ZOOM_PRESETS.map((p) => {
              const active = p.value > 0 && Math.abs(zoom - p.value) < 0.05;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyZoomPreset(p.value)}
                  data-testid={`lab-zoom-${p.value < 0 ? 'fit' : `${p.value * 100}`}`}
                  className={`min-h-[38px] px-2 rounded-[10px] text-xs font-semibold tabular-nums cursor-pointer whitespace-nowrap active:scale-95 transition-[color,background-color,transform] duration-200 ${
                    active
                      ? 'bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                      : 'text-[var(--color-text)] hover:bg-[var(--color-hover-bg)]'
                  }`}
                >
                  {p.label === 'Fit' ? t.studio.zoomFit : p.label}
                </button>
              );
            })}
            <span className="px-1.5 text-xs font-bold tabular-nums text-[var(--color-text-muted)]">
              {zoomPct}%
            </span>
          </div>

          {/* Mobile Expandable Edge & Border Popover */}
          {mobileEdgesOpen && (
            <div
              data-testid="lab-mobile-edges-drawer"
              className="lg:hidden absolute inset-x-3 bottom-3 z-20 rounded-[20px] border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5 shadow-[var(--shadow-elevated)] flex flex-col gap-2.5 max-h-[62vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[var(--color-text)]">
                  {ui.labMoreOptionsAction}
                </span>
                <button
                  type="button"
                  onClick={() => setMobileEdgesOpen(false)}
                  aria-label={t.studio.closeDialog}
                  className="min-h-[34px] min-w-[34px] rounded-[10px] inline-flex items-center justify-center text-[var(--color-text-muted)] hover:bg-[var(--color-hover-bg)] cursor-pointer"
                >
                  <IconClose size={15} />
                </button>
              </div>

              {tool === 'smart-erase' && (
                <Slider
                  label={t.studio.labToleranceLabel}
                  value={tolerance}
                  min={6}
                  max={70}
                  onChangeValue={(v) => setTolerance(Math.round(v))}
                />
              )}

              {(tool === 'smart-erase' || tool === 'erase' || tool === 'restore') && (
                <Slider
                  label={t.studio.labHardnessLabel}
                  value={hardness}
                  min={10}
                  max={100}
                  valueSuffix="%"
                  onChangeValue={(v) => setHardness(Math.round(v))}
                />
              )}

              {onChangeWhiteBorder && typeof whiteBorderMm === 'number' && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--color-text)]">
                      {ui.stickerBorderTitle}
                    </span>
                    <span className="text-xs font-bold tabular-nums text-[var(--color-primary)]">
                      {whiteBorderMm} {t.studio.mmUnit}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {LAB_BORDER_PRESETS_MM.map((preset) => {
                      const active = Math.abs(whiteBorderMm - preset) < 0.05;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => onChangeWhiteBorder(preset)}
                          aria-pressed={active}
                          data-testid={`lab-mobile-border-preset-${preset}`}
                          className={`min-h-[38px] rounded-[10px] border text-xs font-semibold tabular-nums cursor-pointer ${
                            active
                              ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                              : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]'
                          }`}
                        >
                          {preset === 0 ? ui.borderNone : `${preset} ${t.studio.mmUnit}`}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <Slider
                label={t.studio.labFeatherLabel}
                value={refinement.featherPx}
                min={0}
                max={8}
                step={1}
                valueSuffix="px"
                onChangeValue={(v) => updateRefinement({ featherPx: Math.round(v) })}
              />
              <Slider
                label={t.studio.labShiftLabel}
                value={refinement.shiftPx}
                min={-5}
                max={5}
                step={1}
                valueSuffix="px"
                onChangeValue={(v) => updateRefinement({ shiftPx: Math.round(v) })}
              />
              <Slider
                label={t.studio.labDefringeLabel}
                value={refinement.defringePct}
                min={0}
                max={100}
                step={5}
                valueSuffix="%"
                onChangeValue={(v) => updateRefinement({ defringePct: Math.round(v) })}
              />

              <Button
                variant="secondary"
                size="sm"
                fullWidth
                onClick={handleResetMask}
                data-testid="lab-mobile-reset-mask-button"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t.studio.labResetMaskAction}
              </Button>
            </div>
          )}
        </div>

        {/* MOBILE (< lg): Compact Single-Slider + Horizontally Scrollable Smart Tool Capsule (~130px total so Stage keeps ~78% viewport height!) */}
        <div
          data-testid="lab-mobile-dock"
          className="lg:hidden theme-surface shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-3 pt-2 pb-safe flex flex-col gap-2"
        >
          {/* Contextual Row: single slider + Edges popover toggle */}
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              {(tool === 'smart-erase' || tool === 'erase' || tool === 'restore') && (
                <Slider
                  label={t.studio.labBrushSizeLabel}
                  value={brushSize}
                  min={4}
                  max={140}
                  valueSuffix="px"
                  onChangeValue={(v) => setBrushSize(Math.round(v))}
                  testId="lab-mobile-brush-size-slider"
                />
              )}
              {(tool === 'wand' || tool === 'color-range') && (
                <Slider
                  label={t.studio.labToleranceLabel}
                  value={tolerance}
                  min={4}
                  max={90}
                  onChangeValue={(v) => setTolerance(Math.round(v))}
                  testId="lab-mobile-tolerance-slider"
                />
              )}
              {tool === 'lasso' && (
                <SegmentedControl<'erase' | 'restore'>
                  fullWidth
                  size="sm"
                  ariaLabel={t.studio.cutoutLabTitle}
                  value={subMode}
                  onChange={setSubMode}
                  options={[
                    { id: 'erase', label: t.studio.labToolErase },
                    { id: 'restore', label: t.studio.labToolRestore },
                  ]}
                />
              )}
              {tool === 'pan' && (
                <p className="text-xs font-medium text-[var(--color-text-muted)] px-1 truncate">
                  {t.studio.cutoutLabSubtitle}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => setMobileEdgesOpen((v) => !v)}
              aria-pressed={mobileEdgesOpen}
              data-testid="lab-mobile-edges-toggle"
              className={`min-h-[44px] px-3 rounded-[12px] border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-95 ${
                mobileEdgesOpen
                  ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                  : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--color-primary)]" />
              <span>{ui.labMoreOptionsAction}</span>
            </button>
          </div>

          {/* Tool Carousel Row */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-2">
            {(
              [
                { id: 'smart-erase', label: ui.smartEraseToolLabel, renderIcon: () => <Sparkles className="w-4 h-4 shrink-0" /> },
                { id: 'erase', label: t.studio.labToolErase, renderIcon: () => <Eraser className="w-4 h-4 shrink-0" /> },
                { id: 'restore', label: t.studio.labToolRestore, renderIcon: () => <Brush className="w-4 h-4 shrink-0" /> },
                { id: 'wand', label: t.studio.labToolWand, renderIcon: () => <IconWand size={16} /> },
                { id: 'color-range', label: t.studio.labToolColorRange, renderIcon: () => <Pipette className="w-4 h-4 shrink-0" /> },
                { id: 'lasso', label: t.studio.labToolLasso, renderIcon: () => <Lasso className="w-4 h-4 shrink-0" /> },
                { id: 'pan', label: ui.panToolLabel, renderIcon: () => <Hand className="w-4 h-4 shrink-0" /> },
              ] as const
            ).map((item) => {
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTool(item.id)}
                  aria-pressed={active}
                  data-testid={`lab-mobile-tool-${item.id}`}
                  className={`min-h-[46px] min-w-[66px] px-2 py-1 rounded-[12px] border flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold shrink-0 active:scale-[0.97] transition-[color,background-color,border-color,transform] duration-200 cursor-pointer ${
                    active
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]/80'
                  }`}
                >
                  {item.renderIcon()}
                  <span className="whitespace-nowrap">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* DESKTOP (>= lg) Full Side Inspector */}
        <aside className="hidden lg:flex theme-surface shrink-0 w-[380px] overflow-y-auto border-s border-[var(--color-border)] bg-[var(--color-surface)] p-4 flex-col gap-2.5">
          {/* 7 Precision Tools including Smart Erase & single-finger Pan */}
          <div className="grid grid-cols-4 gap-1.5">
            {(
              [
                { id: 'smart-erase', label: ui.smartEraseToolLabel, renderIcon: () => <Sparkles className="w-4 h-4 shrink-0" /> },
                { id: 'erase', label: t.studio.labToolErase, renderIcon: () => <Eraser className="w-4 h-4 shrink-0" /> },
                { id: 'restore', label: t.studio.labToolRestore, renderIcon: () => <Brush className="w-4 h-4 shrink-0" /> },
                { id: 'wand', label: t.studio.labToolWand, renderIcon: () => <IconWand size={16} /> },
                { id: 'color-range', label: t.studio.labToolColorRange, renderIcon: () => <Pipette className="w-4 h-4 shrink-0" /> },
                { id: 'lasso', label: t.studio.labToolLasso, renderIcon: () => <Lasso className="w-4 h-4 shrink-0" /> },
                { id: 'pan', label: ui.panToolLabel, renderIcon: () => <Hand className="w-4 h-4 shrink-0" /> },
              ] as const
            ).map((item) => {
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTool(item.id)}
                  aria-pressed={active}
                  data-testid={`lab-tool-${item.id}`}
                  className={`min-h-[50px] px-1 py-1 rounded-[12px] border flex flex-col items-center justify-center gap-1 text-[10px] leading-tight font-semibold active:scale-[0.97] transition-[color,background-color,border-color,transform] duration-200 cursor-pointer ${
                    active
                      ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                      : 'border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)]/80 hover:text-[var(--color-text)] hover:border-[var(--color-primary)]/40'
                  }`}
                >
                  {item.renderIcon()}
                  <span className="text-center max-w-full truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Sub-mode for Wand / Color-Range / Lasso */}
          {(tool === 'wand' || tool === 'color-range' || tool === 'lasso') && (
            <SegmentedControl<'erase' | 'restore'>
              fullWidth
              size="sm"
              ariaLabel={t.studio.cutoutLabTitle}
              value={subMode}
              onChange={setSubMode}
              options={[
                { id: 'erase', label: t.studio.labToolErase },
                { id: 'restore', label: t.studio.labToolRestore },
              ]}
            />
          )}

          {/* Brush Parameters */}
          {(tool === 'smart-erase' || tool === 'erase' || tool === 'restore') && (
            <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3 flex flex-col gap-2">
              <Slider
                label={t.studio.labBrushSizeLabel}
                value={brushSize}
                min={2}
                max={140}
                valueSuffix="px"
                onChangeValue={(v) => setBrushSize(Math.round(v))}
                testId="lab-brush-size-slider"
              />
              <Slider
                label={t.studio.labHardnessLabel}
                value={hardness}
                min={10}
                max={100}
                valueSuffix="%"
                onChangeValue={(v) => setHardness(Math.round(v))}
              />
              {tool === 'smart-erase' && (
                <Slider
                  label={t.studio.labToleranceLabel}
                  value={tolerance}
                  min={6}
                  max={70}
                  onChangeValue={(v) => setTolerance(Math.round(v))}
                  testId="lab-smart-tolerance-slider"
                />
              )}
            </div>
          )}

          {/* Tolerance for Wand / Color Range */}
          {(tool === 'wand' || tool === 'color-range') && (
            <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3 flex flex-col gap-2">
              <Slider
                label={t.studio.labToleranceLabel}
                value={tolerance}
                min={4}
                max={90}
                onChangeValue={(v) => setTolerance(Math.round(v))}
                testId="lab-tolerance-slider"
              />
            </div>
          )}

          {/* Sticker White Border Presets directly inside Manual Lab */}
          {onChangeWhiteBorder && typeof whiteBorderMm === 'number' && (
            <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-2.5 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--color-text)]">
                  {ui.stickerBorderTitle}
                </span>
                <span className="text-xs font-bold tabular-nums text-[var(--color-primary)]">
                  {whiteBorderMm} {t.studio.mmUnit}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {LAB_BORDER_PRESETS_MM.map((preset) => {
                  const active = Math.abs(whiteBorderMm - preset) < 0.05;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => onChangeWhiteBorder(preset)}
                      aria-pressed={active}
                      data-testid={`lab-border-preset-${preset}`}
                      className={`min-h-[38px] rounded-[10px] border text-xs font-semibold tabular-nums cursor-pointer active:scale-95 transition-[color,background-color,border-color,transform] ${
                        active
                          ? 'border-[var(--color-primary)] bg-[var(--color-accent-soft)] text-[var(--color-primary)]'
                          : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)]/80 hover:text-[var(--color-text)]'
                      }`}
                    >
                      {preset === 0 ? ui.borderNone : `${preset} ${t.studio.mmUnit}`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Edge Refinement Accordion */}
          <div className="rounded-[14px] border border-[var(--color-border)] bg-[var(--color-surface-2)] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowRefinePanel((v) => !v)}
              data-testid="lab-refine-toggle"
              className="w-full min-h-[44px] px-3 flex items-center justify-between text-xs font-semibold text-[var(--color-text)] hover:bg-[var(--color-hover-bg)] active:scale-[0.99] cursor-pointer transition-[background-color,transform] duration-200"
            >
              <span className="inline-flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--color-primary)]" />
                {t.studio.labFeatherLabel} / {t.studio.labShiftLabel} / {t.studio.labDefringeLabel}
              </span>
              <Sparkles className="w-3.5 h-3.5 text-[var(--color-primary)]" />
            </button>

            {showRefinePanel && (
              <div className="px-3 pb-3 pt-2 flex flex-col gap-2 border-t border-[var(--color-border)]">
                <Slider
                  label={t.studio.labFeatherLabel}
                  value={refinement.featherPx}
                  min={0}
                  max={8}
                  step={1}
                  valueSuffix="px"
                  onChangeValue={(v) => updateRefinement({ featherPx: Math.round(v) })}
                  testId="lab-feather-slider"
                />
                <Slider
                  label={t.studio.labShiftLabel}
                  value={refinement.shiftPx}
                  min={-5}
                  max={5}
                  step={1}
                  valueSuffix="px"
                  onChangeValue={(v) => updateRefinement({ shiftPx: Math.round(v) })}
                  testId="lab-shift-slider"
                />
                <Slider
                  label={t.studio.labDefringeLabel}
                  value={refinement.defringePct}
                  min={0}
                  max={100}
                  step={5}
                  valueSuffix="%"
                  onChangeValue={(v) => updateRefinement({ defringePct: Math.round(v) })}
                  testId="lab-defringe-slider"
                />
              </div>
            )}
          </div>

          <Button
            variant="secondary"
            size="sm"
            fullWidth
            onClick={handleResetMask}
            data-testid="lab-reset-mask-button"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t.studio.labResetMaskAction}
          </Button>
        </aside>
      </div>
    </div>
  );
}
