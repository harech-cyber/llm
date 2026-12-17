import type { CutoutShapeMaskId } from '../db/models';
import { trimTransparentRgbaBorders } from './cutoutMask';

export const SHAPE_MASK_IDS: readonly CutoutShapeMaskId[] = [
  'none',
  'circle',
  'rounded-square',
  'heart',
  'star',
];

function smoothstepEdge(dist: number, aaWidth: number = 0.015): number {
  if (dist <= -aaWidth) return 1;
  if (dist >= aaWidth) return 0;
  const t = 1 - (dist + aaWidth) / (aaWidth * 2);
  return t * t * (3 - 2 * t);
}

/**
 * Signed distance from a 2D point `(px, py)` to a segment `(ax, ay) - (bx, by)`.
 */
function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-8 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq)) : 0;
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  return Math.hypot(px - cx, py - cy);
}

const STAR_VERTICES: readonly { readonly x: number; readonly y: number }[] = (() => {
  const pts: Array<{ x: number; y: number }> = [];
  const cx = 0.5;
  const cy = 0.52;
  const outerR = 0.47;
  const innerR = 0.21;
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push({
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
    });
  }
  return pts;
})();

function pointInPolygonAndMinEdgeDist(
  px: number,
  py: number,
  poly: readonly { readonly x: number; readonly y: number }[],
): number {
  let inside = false;
  let minDist = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i];
    const pj = poly[j];
    const intersect =
      pi.y > py !== pj.y > py &&
      px < ((pj.x - pi.x) * (py - pi.y)) / (pj.y - pi.y + 1e-12) + pi.x;
    if (intersect) inside = !inside;
    const d = distToSegment(px, py, pj.x, pj.y, pi.x, pi.y);
    if (d < minDist) minDist = d;
  }
  return inside ? -minDist : minDist;
}

function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3;
}

const HEART_VERTICES: readonly { readonly x: number; readonly y: number }[] = (() => {
  const pts: Array<{ x: number; y: number }> = [];
  const pushCurve = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
    steps: number = 14,
  ) => {
    for (let i = 0; i < steps; i += 1) {
      const t = i / steps;
      pts.push({
        x: cubicBezier(x0, x1, x2, x3, t),
        y: cubicBezier(y0, y1, y2, y3, t),
      });
    }
  };

  // Top center cleft (0.5, 0.26) -> right lobe -> bottom tip (0.5, 0.90) -> left lobe -> back
  pushCurve(0.5, 0.26, 0.58, 0.08, 0.92, 0.08, 0.92, 0.36);
  pushCurve(0.92, 0.36, 0.92, 0.58, 0.68, 0.74, 0.5, 0.90);
  pushCurve(0.5, 0.90, 0.32, 0.74, 0.08, 0.58, 0.08, 0.36);
  pushCurve(0.08, 0.36, 0.08, 0.08, 0.42, 0.08, 0.5, 0.26);
  return pts;
})();

/**
 * Evaluates normalized shape mask alpha coverage in [0..1] for coordinates `(nx, ny)` in [0..1].
 */
export function evaluateShapeMaskCoverage(
  shapeId: CutoutShapeMaskId,
  nx: number,
  ny: number,
): number {
  if (shapeId === 'none') return 1;

  if (shapeId === 'circle') {
    const dx = nx - 0.5;
    const dy = ny - 0.5;
    const dist = Math.hypot(dx, dy) - 0.47;
    return smoothstepEdge(dist, 0.014);
  }

  if (shapeId === 'rounded-square') {
    const dx = Math.abs(nx - 0.5) - 0.34;
    const dy = Math.abs(ny - 0.5) - 0.34;
    const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
    const inside = Math.min(Math.max(dx, dy), 0);
    const dist = outside + inside - 0.13;
    return smoothstepEdge(dist, 0.012);
  }

  if (shapeId === 'heart') {
    const signedDist = pointInPolygonAndMinEdgeDist(nx, ny, HEART_VERTICES);
    return smoothstepEdge(signedDist, 0.012);
  }

  // star
  const signedDist = pointInPolygonAndMinEdgeDist(nx, ny, STAR_VERTICES);
  return smoothstepEdge(signedDist, 0.012);
}

/**
 * Applies a geometric shape mask to an RGBA buffer in-place/copied (retains interior alpha).
 */
export function applyShapeMaskToRgba(
  sourceRgba: Uint8ClampedArray,
  width: number,
  height: number,
  shapeId: CutoutShapeMaskId,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(sourceRgba);
  if (shapeId === 'none') return out;

  for (let y = 0; y < height; y += 1) {
    const ny = (y + 0.5) / height;
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5) / width;
      const cov = evaluateShapeMaskCoverage(shapeId, nx, ny);
      const p4 = (rowOff + x) * 4;
      out[p4 + 3] = Math.round(out[p4 + 3] * cov);
    }
  }
  return out;
}

export interface ShapeMaskedBlobResult {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
}

/**
 * Browser helper: clips an existing cutout Blob to the selected shape mask and trims dead transparent margins.
 */
export async function applyShapeMaskAndTrimBlob(
  sourceBlob: Blob,
  shapeId: CutoutShapeMaskId,
): Promise<ShapeMaskedBlobResult> {
  const bitmap = await createImageBitmap(sourceBlob, { imageOrientation: 'from-image' });
  try {
    const w = bitmap.width;
    const h = bitmap.height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const imgData = ctx.getImageData(0, 0, w, h);
    const masked =
      shapeId === 'none'
        ? imgData.data
        : applyShapeMaskToRgba(imgData.data, w, h, shapeId);
    const trimmed = trimTransparentRgbaBorders(masked, w, h, 2, 16);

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
    const blob = await new Promise<Blob>((resolve, reject) => {
      outCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode masked cutout'))),
        'image/png',
      );
    });
    return {
      blob,
      width: trimmed.width,
      height: trimmed.height,
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Browser helper: clips an existing cutout Blob to the selected shape mask cleanly.
 */
export async function applyShapeMaskToBlob(
  sourceBlob: Blob,
  shapeId: CutoutShapeMaskId,
): Promise<Blob> {
  if (shapeId === 'none') {
    return sourceBlob;
  }
  const res = await applyShapeMaskAndTrimBlob(sourceBlob, shapeId);
  return res.blob;
}
