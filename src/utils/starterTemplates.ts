import type {
  InboxRecord,
  SheetPageRecord,
  SheetStickerPlacement,
  StickerRecord,
  UsedSheetAreaRect,
} from '../db/models';
import type { SupportedLocale } from '../config';
import { packStickersMultiStart, type PackItemInput } from './packer';
import { DEFAULT_GAP_MM, DEFAULT_MARGIN_MM, getPageDimensionsMm } from './sheetGeometry';

export type StarterTemplateId =
  | 'product-logos'
  | 'jar-seals'
  | 'school-names'
  | 'diecut-collector'
  | 'half-used-leftover';

export interface StarterTemplateDefinition {
  readonly id: StarterTemplateId;
  readonly icon: string;
  readonly accentColor: string;
  readonly badgeCount: number;
  readonly hasUsedArea?: boolean;
}

export const STARTER_TEMPLATES: readonly StarterTemplateDefinition[] = [
  { id: 'product-logos', icon: '🏷️', accentColor: '#0D9488', badgeCount: 12 },
  { id: 'jar-seals', icon: '🫙', accentColor: '#D97706', badgeCount: 9 },
  { id: 'school-names', icon: '✏️', accentColor: '#2563EB', badgeCount: 8 },
  { id: 'diecut-collector', icon: '⭐', accentColor: '#E11D48', badgeCount: 9 },
  { id: 'half-used-leftover', icon: '📐', accentColor: '#4F46E5', badgeCount: 6, hasUsedArea: true },
];

async function renderVectorStickerPng(
  drawFn: (ctx: CanvasRenderingContext2D, size: number) => void,
  size: number = 512,
): Promise<{ readonly blob: Blob; readonly thumbnailBlob: Blob }> {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');
  ctx.clearRect(0, 0, size, size);
  drawFn(ctx, size);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Template PNG encode failed'))), 'image/png');
  });

  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 180;
  thumbCanvas.height = 180;
  const tCtx = thumbCanvas.getContext('2d');
  if (tCtx) {
    tCtx.drawImage(canvas, 0, 0, 180, 180);
  }
  const thumbnailBlob = await new Promise<Blob>((resolve, reject) => {
    thumbCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Thumb encode failed'))), 'image/png');
  });

  return { blob, thumbnailBlob };
}

function drawBadgeCircle(
  ctx: CanvasRenderingContext2D,
  s: number,
  bg: string,
  ring: string,
  title: string,
  sub: string,
  isRtl: boolean,
) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = s * 0.03;
  ctx.strokeStyle = ring;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s * 0.37, 0, Math.PI * 2);
  ctx.lineWidth = s * 0.01;
  ctx.setLineDash([s * 0.03, s * 0.02]);
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if ('direction' in ctx) ctx.direction = isRtl ? 'rtl' : 'ltr';
  ctx.font = `700 ${Math.round(s * 0.14)}px 'Cairo', 'Plus Jakarta Sans', sans-serif`;
  ctx.fillText(title, s / 2, s * 0.44);
  ctx.font = `600 ${Math.round(s * 0.085)}px 'Cairo', 'Plus Jakarta Sans', sans-serif`;
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillText(sub, s / 2, s * 0.62);
  ctx.restore();
}

function drawRoundedBanner(
  ctx: CanvasRenderingContext2D,
  s: number,
  bg: string,
  accent: string,
  title: string,
  isRtl: boolean,
) {
  ctx.save();
  const x = s * 0.06;
  const y = s * 0.24;
  const w = s * 0.88;
  const h = s * 0.52;
  const r = s * 0.12;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.lineWidth = s * 0.025;
  ctx.strokeStyle = accent;
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if ('direction' in ctx) ctx.direction = isRtl ? 'rtl' : 'ltr';
  ctx.font = `700 ${Math.round(s * 0.13)}px 'Cairo', 'Plus Jakarta Sans', sans-serif`;
  ctx.fillText(title, s / 2, s / 2);
  ctx.restore();
}

function drawStarIconSticker(
  ctx: CanvasRenderingContext2D,
  s: number,
  fill: string,
  stroke: string,
  label: string,
  isRtl: boolean,
) {
  ctx.save();
  ctx.beginPath();
  const cx = s / 2;
  const cy = s / 2;
  const outer = s * 0.45;
  const inner = s * 0.22;
  for (let i = 0; i < 10; i += 1) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outer : inner;
    const px = cx + r * Math.cos(a);
    const py = cy + r * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = s * 0.028;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if ('direction' in ctx) ctx.direction = isRtl ? 'rtl' : 'ltr';
  ctx.font = `700 ${Math.round(s * 0.11)}px 'Cairo', 'Plus Jakarta Sans', sans-serif`;
  ctx.fillText(label, cx, cy + s * 0.02);
  ctx.restore();
}

export async function buildStarterTemplateWorkspace(params: {
  readonly templateId: StarterTemplateId;
  readonly projectId: string;
  readonly lang: SupportedLocale;
}): Promise<{
  readonly inboxItems: InboxRecord[];
  readonly stickers: StickerRecord[];
  readonly sheet: SheetPageRecord;
}> {
  const { templateId, projectId, lang } = params;
  const isAr = lang === 'ar';
  const now = Date.now();

  interface Spec {
    readonly name: string;
    readonly widthMm: number;
    readonly heightMm: number;
    readonly copies: number;
    readonly whiteBorderMm: number;
    readonly draw: (ctx: CanvasRenderingContext2D, size: number) => void;
  }

  let specs: Spec[] = [];
  let usedAreas: UsedSheetAreaRect[] = [];

  if (templateId === 'product-logos') {
    specs = [
      {
        name: isAr ? 'شعار المتجر.png' : 'BrandSeal.png',
        widthMm: 46,
        heightMm: 46,
        copies: 6,
        whiteBorderMm: 2,
        draw: (ctx, s) =>
          drawBadgeCircle(ctx, s, '#0D9488', '#CCFBF1', isAr ? 'صنع بحب' : 'HANDMADE', isAr ? '١٠٠٪ طبيعي' : '100% CRAFT', isAr),
      },
      {
        name: isAr ? 'شكراً لطلبك.png' : 'ThankYou.png',
        widthMm: 46,
        heightMm: 46,
        copies: 6,
        whiteBorderMm: 2,
        draw: (ctx, s) =>
          drawBadgeCircle(ctx, s, '#F97316', '#FFEDD5', isAr ? 'شكراً لك' : 'THANK YOU', isAr ? 'نتمنى لك يوماً سعيداً' : 'WITH LOVE', isAr),
      },
    ];
  } else if (templateId === 'jar-seals') {
    specs = [
      {
        name: isAr ? 'قهوة محمصة.png' : 'CoffeeRoast.png',
        widthMm: 52,
        heightMm: 52,
        copies: 3,
        whiteBorderMm: 2,
        draw: (ctx, s) =>
          drawBadgeCircle(ctx, s, '#78350F', '#FEF3C7', isAr ? 'قهوة' : 'COFFEE', isAr ? 'تحميص طازج' : 'FRESH ROAST', isAr),
      },
      {
        name: isAr ? 'عسل طبيعي.png' : 'HoneyJar.png',
        widthMm: 52,
        heightMm: 52,
        copies: 3,
        whiteBorderMm: 2,
        draw: (ctx, s) =>
          drawBadgeCircle(ctx, s, '#D97706', '#FEF9C3', isAr ? 'عسل' : 'HONEY', isAr ? 'صافي ١٠٠٪' : 'PURE GOLD', isAr),
      },
      {
        name: isAr ? 'شاي أخضر.png' : 'MatchaTea.png',
        widthMm: 52,
        heightMm: 52,
        copies: 3,
        whiteBorderMm: 2,
        draw: (ctx, s) =>
          drawBadgeCircle(ctx, s, '#15803D', '#DCFCE7', isAr ? 'ماتشا' : 'MATCHA', isAr ? 'عضوي' : 'ORGANIC', isAr),
      },
    ];
  } else if (templateId === 'school-names') {
    const names = isAr
      ? ['سارة', 'عمر', 'ليلى', 'آدم']
      : ['Sarah', 'Omar', 'Layla', 'Adam'];
    const colors = ['#DBEAFE', '#FCE7F3', '#CCFBF1', '#FEF3C7'];
    const borders = ['#2563EB', '#DB2777', '#0D9488', '#D97706'];
    specs = names.map((nm, idx) => ({
      name: `${nm}.png`,
      widthMm: 62,
      heightMm: 34,
      copies: 2,
      whiteBorderMm: 1.5,
      draw: (ctx, s) => drawRoundedBanner(ctx, s, colors[idx], borders[idx], nm, isAr),
    }));
  } else if (templateId === 'diecut-collector') {
    specs = [
      {
        name: isAr ? 'نجمة ذهبية.png' : 'GoldStar.png',
        widthMm: 48,
        heightMm: 48,
        copies: 3,
        whiteBorderMm: 2.5,
        draw: (ctx, s) => drawStarIconSticker(ctx, s, '#F59E0B', '#FEF3C7', isAr ? 'ممتاز' : 'SUPER', isAr),
      },
      {
        name: isAr ? 'نجمة بحرية.png' : 'TealStar.png',
        widthMm: 48,
        heightMm: 48,
        copies: 3,
        whiteBorderMm: 2.5,
        draw: (ctx, s) => drawStarIconSticker(ctx, s, '#0D9488', '#CCFBF1', isAr ? 'نجم' : 'STAR', isAr),
      },
      {
        name: isAr ? 'نجمة وردية.png' : 'RoseStar.png',
        widthMm: 48,
        heightMm: 48,
        copies: 3,
        whiteBorderMm: 2.5,
        draw: (ctx, s) => drawStarIconSticker(ctx, s, '#E11D48', '#FFE4E6', isAr ? 'رائع' : 'AWESOME', isAr),
      },
    ];
  } else {
    // half-used-leftover: top 120mm already cut/used, packs remaining stickers cleanly below!
    usedAreas = [{ id: 'used-top-half', xMm: 5, yMm: 5, widthMm: 200, heightMm: 120 }];
    specs = [
      {
        name: isAr ? 'ملصق توفير الورق.png' : 'EcoSticker.png',
        widthMm: 48,
        heightMm: 48,
        copies: 6,
        whiteBorderMm: 2,
        draw: (ctx, s) =>
          drawBadgeCircle(ctx, s, '#4F46E5', '#E0E7FF', isAr ? 'ذكي' : 'SAVED', isAr ? 'ورق متبقي' : 'LEFTOVER', isAr),
      },
    ];
  }

  const inboxItems: InboxRecord[] = [];
  const stickers: StickerRecord[] = [];
  const packInputs: PackItemInput[] = [];
  const metaByItemId = new Map<string, { inboxId: string; whiteBorderMm: number }>();

  for (let i = 0; i < specs.length; i += 1) {
    const sp = specs[i];
    const rendered = await renderVectorStickerPng(sp.draw, 512);
    const inboxId = `tpl-${templateId}-${now}-${i}`;
    inboxItems.push({
      id: inboxId,
      projectId,
      name: sp.name,
      mimeType: 'image/png',
      sizeBytes: rendered.blob.size,
      originalBlob: rendered.blob,
      orientedBlob: rendered.blob,
      thumbnailBlob: rendered.thumbnailBlob,
      width: 512,
      height: 512,
      exifOrientation: 1,
      state: 'cutout_done',
      whiteBorderMm: sp.whiteBorderMm,
      shapeMask: 'none',
      createdAt: now + i,
      updatedAt: now + i,
    });
    stickers.push({
      id: `stk-${inboxId}`,
      projectId,
      inboxId,
      name: sp.name,
      cutoutBlob: rendered.blob,
      rawCutoutBlob: rendered.blob,
      thumbnailBlob: rendered.thumbnailBlob,
      widthMm: sp.widthMm,
      heightMm: sp.heightMm,
      whiteBorderMm: sp.whiteBorderMm,
      shapeMask: 'none',
      updatedAt: now + i,
    });

    for (let c = 0; c < sp.copies; c += 1) {
      const pid = `tpl-p-${now}-${i}-${c}`;
      packInputs.push({
        id: pid,
        widthMm: sp.widthMm,
        heightMm: sp.heightMm,
        currentRotationDeg: 0,
        lockOrientation: false,
      });
      metaByItemId.set(pid, { inboxId, whiteBorderMm: sp.whiteBorderMm });
    }
  }

  const pageDims = getPageDimensionsMm('A4', 'portrait');
  const packed = packStickersMultiStart(packInputs, {
    pageWidthMm: pageDims.widthMm,
    pageHeightMm: pageDims.heightMm,
    marginMm: DEFAULT_MARGIN_MM,
    gapMm: DEFAULT_GAP_MM,
    obstacles: usedAreas,
  });

  const placements: SheetStickerPlacement[] = packed.placements
    .filter((p) => p.pageIndex === 0)
    .map((p) => {
      const meta = metaByItemId.get(p.id)!;
      return {
        id: p.id,
        inboxId: meta.inboxId,
        xMm: p.xMm,
        yMm: p.yMm,
        widthMm: p.widthMm,
        heightMm: p.heightMm,
        rotationDeg: p.rotationDeg,
        locked: false,
        aspectLocked: true,
        lockOrientation: false,
        whiteBorderMm: meta.whiteBorderMm,
      };
    });

  return {
    inboxItems,
    stickers,
    sheet: {
      id: 'sheet-1',
      name: isAr ? 'صفحة ١' : 'Sheet 1',
      paperSize: 'A4',
      orientation: 'portrait',
      marginMm: DEFAULT_MARGIN_MM,
      gapMm: DEFAULT_GAP_MM,
      cutGuides: true,
      usedAreas,
      placements,
    },
  };
}
