import type { Rect } from './geom';
import { intersect } from './geom';

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}
/** CPU-backed 2D context: editing reads pixels constantly, so GPU-backed canvases would stall. */
export const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

export function cloneCanvas(c: HTMLCanvasElement): HTMLCanvasElement {
  const n = makeCanvas(c.width, c.height);
  ctx2d(n).drawImage(c, 0, 0);
  return n;
}
/** Copy `src` (placed at sx,sy) into a new canvas covering `r`; uncovered area gets `bg`. */
export function recanvas(src: HTMLCanvasElement | null, sx: number, sy: number, r: Rect, bg?: string): HTMLCanvasElement {
  const n = makeCanvas(r.w, r.h), g = ctx2d(n);
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, n.width, n.height); }
  if (src) { if (bg) g.clearRect(sx - r.x, sy - r.y, src.width, src.height); g.drawImage(src, sx - r.x, sy - r.y); }
  return n;
}
export function fromImageData(d: ImageData): HTMLCanvasElement {
  const c = makeCanvas(d.width, d.height);
  ctx2d(c).putImageData(d, 0, 0);
  return c;
}
export const imageData = (c: HTMLCanvasElement, r: Rect = { x: 0, y: 0, w: c.width, h: c.height }) => ctx2d(c).getImageData(r.x, r.y, r.w, r.h);

/** Bounding box of non-transparent pixels, in canvas coordinates; null when empty. */
export function opaqueBounds(c: HTMLCanvasElement): Rect | null {
  const { width: w, height: h } = c, band = 256;
  let x0 = w, x1 = -1, y0 = -1, y1 = -1;
  for (let by = 0; by < h; by += band) {
    const bh = Math.min(band, h - by), px = new Uint32Array(imageData(c, { x: 0, y: by, w, h: bh }).data.buffer);
    for (let y = 0; y < bh; y++) {
      const row = y * w;
      let l = 0;
      while (l < w && !(px[row + l] >>> 24)) l++;
      if (l === w) continue;
      let r = w - 1;
      while (!(px[row + r] >>> 24)) r--;
      if (l < x0) x0 = l;
      if (r > x1) x1 = r;
      if (y0 < 0) y0 = by + y;
      y1 = by + y;
    }
  }
  return y0 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
/** Crop transparent borders. Returns a 1x1 canvas when nothing is visible. */
export function trim(c: HTMLCanvasElement, x: number, y: number) {
  const b = opaqueBounds(c);
  if (!b) return { canvas: makeCanvas(1, 1), x, y };
  if (b.w === c.width && b.h === c.height) return { canvas: c, x, y };
  return { canvas: recanvas(c, 0, 0, b), x: x + b.x, y: y + b.y };
}
export const canvasBlob = (c: HTMLCanvasElement, type = 'image/png', q?: number) =>
  new Promise<Blob>((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Image encoding failed')), type, q));
export const canvasRect = (c: HTMLCanvasElement, x: number, y: number): Rect => ({ x, y, w: c.width, h: c.height });
export const clipTo = (r: Rect, w: number, h: number) => intersect(r, { x: 0, y: 0, w, h });
