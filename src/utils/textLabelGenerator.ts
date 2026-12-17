export type LabelFontId = 'cairo' | 'tajawal' | 'jakarta' | 'mono' | 'serif';
export type LabelStylePreset = 'pill' | 'rounded-card' | 'outline' | 'text-only';

export interface LabelFontMeta {
  readonly id: LabelFontId;
  readonly label: string;
  readonly cssFamily: string;
  readonly weight: number;
}

export const LABEL_FONT_OPTIONS: readonly LabelFontMeta[] = [
  { id: 'cairo', label: 'Cairo (عربي / Latin)', cssFamily: "'Cairo', sans-serif", weight: 700 },
  { id: 'tajawal', label: 'Tajawal (عربي / Latin)', cssFamily: "'Tajawal', sans-serif", weight: 700 },
  { id: 'jakarta', label: 'Plus Jakarta Sans', cssFamily: "'Plus Jakarta Sans', sans-serif", weight: 700 },
  { id: 'serif', label: 'Classic Serif', cssFamily: "Georgia, 'Times New Roman', serif", weight: 700 },
  { id: 'mono', label: 'Mono Code / Serial', cssFamily: "ui-monospace, SFMono-Regular, monospace", weight: 700 },
];

export const MAX_GENERATED_LABELS = 100;

export function parseLabelLines(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, MAX_GENERATED_LABELS);
}

export function generateNumberSequence(params: {
  readonly prefix: string;
  readonly suffix: string;
  readonly start: number;
  readonly end: number;
  readonly step: number;
  readonly padWidth: number;
}): string[] {
  const safeStep = Math.max(1, Math.round(Math.abs(params.step) || 1));
  const start = Math.round(params.start);
  const end = Math.round(params.end);
  const dir = end >= start ? 1 : -1;
  const pad = Math.max(0, Math.min(8, Math.round(params.padWidth)));
  const out: string[] = [];

  for (
    let val = start;
    dir > 0 ? val <= end : val >= end;
    val += dir * safeStep
  ) {
    const absStr = Math.abs(val).toString().padStart(pad, '0');
    const numStr = val < 0 ? `-${absStr}` : absStr;
    out.push(`${params.prefix}${numStr}${params.suffix}`);
    if (out.length >= MAX_GENERATED_LABELS) break;
  }

  return out;
}

export function isArabicText(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

export interface TextLabelRenderStyle {
  readonly fontId: LabelFontId;
  readonly stylePreset: LabelStylePreset;
  readonly textColor: string;
  readonly bgColor: string;
  readonly heightMm: number;
}

export interface RenderedLabelAsset {
  readonly text: string;
  readonly blob: Blob;
  readonly thumbnailBlob: Blob;
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly widthMm: number;
  readonly heightMm: number;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function renderTextLabelAsset(
  text: string,
  style: TextLabelRenderStyle,
): Promise<RenderedLabelAsset> {
  const fontMeta =
    LABEL_FONT_OPTIONS.find((f) => f.id === style.fontId) ?? LABEL_FONT_OPTIONS[0];
  const heightMm = Math.max(8, Math.min(60, style.heightMm));

  // Render at ~300 DPI equivalent (11.811 px/mm)
  const pxPerMm = 11.811;
  const targetH = Math.max(72, Math.round(heightMm * pxPerMm));
  const fontSize = Math.round(targetH * 0.46);
  const padX = Math.round(targetH * 0.42);
  const strokeW = Math.max(3, Math.round(targetH * 0.045));

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('2D context unavailable');
  const fontSpec = `${fontMeta.weight} ${fontSize}px ${fontMeta.cssFamily}`;
  mCtx.font = fontSpec;
  const metrics = mCtx.measureText(text);
  const textWidth = Math.max(fontSize * 0.8, Math.ceil(metrics.width));

  const targetW = Math.max(targetH, textWidth + padX * 2 + strokeW * 2);
  const widthMm = Math.round((targetW / pxPerMm) * 10) / 10;

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D context unavailable');

  ctx.clearRect(0, 0, targetW, targetH);

  const bx = strokeW;
  const by = strokeW;
  const bw = targetW - strokeW * 2;
  const bh = targetH - strokeW * 2;
  const radius =
    style.stylePreset === 'pill'
      ? bh / 2
      : Math.round(bh * 0.24);

  if (style.stylePreset === 'pill' || style.stylePreset === 'rounded-card') {
    drawRoundedRectPath(ctx, bx, by, bw, bh, radius);
    ctx.fillStyle = style.bgColor;
    ctx.fill();
    ctx.lineWidth = Math.max(2, strokeW * 0.55);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
    ctx.stroke();
  } else if (style.stylePreset === 'outline') {
    drawRoundedRectPath(ctx, bx, by, bw, bh, radius);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fill();
    ctx.lineWidth = Math.max(3, strokeW);
    ctx.strokeStyle = style.textColor;
    ctx.stroke();
  }

  ctx.font = fontSpec;
  ctx.fillStyle = style.textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if ('direction' in ctx) {
    ctx.direction = isArabicText(text) ? 'rtl' : 'ltr';
  }
  ctx.fillText(text, targetW / 2, targetH / 2 + fontSize * 0.04);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Label encode failed'))), 'image/png');
  });

  // 256px max thumbnail
  const thumbScale = Math.min(1, 256 / Math.max(targetW, targetH));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = Math.max(1, Math.round(targetW * thumbScale));
  thumbCanvas.height = Math.max(1, Math.round(targetH * thumbScale));
  const tCtx = thumbCanvas.getContext('2d');
  if (tCtx) {
    tCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  }
  const thumbnailBlob = await new Promise<Blob>((resolve, reject) => {
    thumbCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Thumb encode failed'))), 'image/png');
  });

  return {
    text,
    blob,
    thumbnailBlob,
    pixelWidth: targetW,
    pixelHeight: targetH,
    widthMm,
    heightMm,
  };
}
