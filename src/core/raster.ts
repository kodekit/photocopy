import type { FillProps, Layer, PathPt, ShapeProps, SubPath, TextProps } from './types';
import type { Mat3, Rect } from './geom';
import { apply, mapRect, outset } from './geom';
import { ctx2d, makeCanvas } from './pixels';
import { gradAt } from '../gpu/adjust';

const LIMIT = 16384;
const genericFamily = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui']);
export const cssFont = (t: TextProps, size = t.size) => `${t.italic ? 'italic ' : ''}${t.weight} ${size}px ${genericFamily.has(t.font) ? t.font : `"${t.font.replace(/["\\]/g, '')}", sans-serif`}`;

const mctx = ctx2d(makeCanvas(1, 1));
const nativeSpacing = 'letterSpacing' in mctx;
function setup(g: CanvasRenderingContext2D, t: TextProps) {
  g.font = cssFont(t); g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  if (nativeSpacing) (g as any).letterSpacing = `${t.tracking / 1000 * t.size}px`;
}
const width = (t: TextProps, s: string) => mctx.measureText(s).width + (nativeSpacing ? 0 : [...s].length * t.tracking / 1000 * t.size);

/** Break into visual lines, wrapping when the text has a box width. */
export function layoutText(t: TextProps): { lines: { s: string; x: number; y: number; w: number }[]; lh: number; asc: number; w: number; h: number } {
  setup(mctx, t);
  const out: string[] = [];
  for (const para of t.text.split('\n')) {
    if (!t.box) { out.push(para); continue; }
    let line = '';
    for (const word of para.match(/\s*\S+|\s+$/g) ?? ['']) {
      if (!line || width(t, line + word) <= t.box) { line += word; }
      else { out.push(line); line = word.trimStart(); }
      while (line.length > 1 && width(t, line) > t.box) {
        let n = line.length - 1;
        while (n > 1 && width(t, line.slice(0, n)) > t.box) n--;
        out.push(line.slice(0, n)); line = line.slice(n);
      }
    }
    out.push(line);
  }
  const m = mctx.measureText('Hg'), a = m.fontBoundingBoxAscent ?? t.size * .8, d = m.fontBoundingBoxDescent ?? t.size * .2, lh = t.size * t.leading, asc = (lh - a - d) / 2 + a;
  const ws = out.map(s => width(t, s)), W = t.box || Math.max(0, ...ws);
  return {
    lines: out.map((s, i) => ({ s, w: ws[i], y: i * lh + asc, x: (t.align === 'left' ? 0 : t.align === 'center' ? (W - ws[i]) / 2 : W - ws[i]) - (t.box ? 0 : t.align === 'center' ? W / 2 : t.align === 'right' ? W : 0) })),
    lh, asc, w: W, h: out.length * lh,
  };
}
/** Text frame in local coordinates; point text is anchored by its alignment. */
export function textFrame(t: TextProps): Rect {
  const l = layoutText(t);
  return { x: t.box ? 0 : t.align === 'center' ? -l.w / 2 : t.align === 'right' ? -l.w : 0, y: 0, w: l.w, h: l.h };
}

function renderLocal(m: Mat3, local: Rect, draw: (g: CanvasRenderingContext2D) => void) {
  const r = outset(mapRect(m, local), 1);
  const c = makeCanvas(Math.min(r.w, LIMIT), Math.min(r.h, LIMIT)), g = ctx2d(c);
  g.setTransform(m[0], m[3], m[1], m[4], m[2] - r.x, m[5] - r.y);
  draw(g);
  return { canvas: c, x: r.x, y: r.y };
}
function renderText(t: TextProps) {
  const l = layoutText(t), f = textFrame(t), p = t.size * .6;
  return renderLocal(t.m, { x: f.x - p, y: f.y - p, w: f.w + 2 * p, h: f.h + 2 * p }, g => {
    setup(g, t); g.fillStyle = t.color;
    for (const ln of l.lines) {
      if (nativeSpacing || !t.tracking) g.fillText(ln.s, ln.x, ln.y);
      else { let x = ln.x; for (const ch of ln.s) { g.fillText(ch, x, ln.y); x += width(t, ch); } }
      if (t.underline && ln.s.trim()) g.fillRect(ln.x, ln.y + t.size * .1, ln.w, Math.max(1, t.size * .055));
    }
  });
}

const corner = (x: number, y: number): PathPt => ({ x, y, ix: x, iy: y, ox: x, oy: y });
/** Shape outline as bezier subpaths in local coordinates. */
export function shapePaths(s: ShapeProps): SubPath[] {
  const { w, h } = s, K = .5522847498;
  if (s.type === 'path') return s.paths;
  if (s.type === 'line') return [{ closed: false, pts: [corner(0, 0), corner(w, h)] }];
  if (s.type === 'ellipse') {
    const a = w / 2, b = h / 2;
    return [{ closed: true, pts: [
      { x: a, y: 0, ix: a - a * K, iy: 0, ox: a + a * K, oy: 0 }, { x: w, y: b, ix: w, iy: b - b * K, ox: w, oy: b + b * K },
      { x: a, y: h, ix: a + a * K, iy: h, ox: a - a * K, oy: h }, { x: 0, y: b, ix: 0, iy: b + b * K, ox: 0, oy: b - b * K }] }];
  }
  if (s.type === 'rect') {
    const r = Math.min(s.radius, w / 2, h / 2), k = r * (1 - K);
    if (r <= 0) return [{ closed: true, pts: [corner(0, 0), corner(w, 0), corner(w, h), corner(0, h)] }];
    const P = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathPt => ({ x, y, ix, iy, ox, oy });
    return [{ closed: true, pts: [
      P(r, 0, k, 0, r, 0), P(w - r, 0, w - r, 0, w - k, 0), P(w, r, w, k, w, r), P(w, h - r, w, h - r, w, h - k),
      P(w - r, h, w - k, h, w - r, h), P(r, h, r, h, k, h), P(0, h - r, 0, h - k, 0, h - r), P(0, r, 0, r, 0, k)] }];
  }
  const n = s.type === 'star' ? s.sides * 2 : s.sides, pts: PathPt[] = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + i * 2 * Math.PI / n, r = s.type === 'star' && i % 2 ? s.inner / 100 : 1;
    pts.push(corner(w / 2 + Math.cos(a) * r * w / 2, h / 2 + Math.sin(a) * r * h / 2));
  }
  return [{ closed: true, pts }];
}
export function toPath2D(ps: SubPath[]): Path2D {
  const p = new Path2D();
  for (const s of ps) {
    if (!s.pts.length) continue;
    p.moveTo(s.pts[0].x, s.pts[0].y);
    for (let i = 1; i < s.pts.length + (s.closed ? 1 : 0); i++) { const a = s.pts[i - 1], b = s.pts[i % s.pts.length]; p.bezierCurveTo(a.ox, a.oy, b.ix, b.iy, b.x, b.y); }
    if (s.closed) p.closePath();
  }
  return p;
}
export function pathBounds(ps: SubPath[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of ps) for (const p of s.pts) for (const [x, y] of [[p.x, p.y], [p.ix, p.iy], [p.ox, p.oy]]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return x1 < x0 ? { x: 0, y: 0, w: 1, h: 1 } : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export const mapPaths = (ps: SubPath[], m: Mat3): SubPath[] => ps.map(s => ({ ...s, pts: s.pts.map(p => {
  const a = apply(m, p.x, p.y), i = apply(m, p.ix, p.iy), o = apply(m, p.ox, p.oy);
  return { x: a.x, y: a.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y };
}) }));

function renderShape(s: ShapeProps) {
  const ps = shapePaths(s), b = pathBounds(ps), p = s.stroke ? s.strokeWidth * (s.type === 'star' || s.type === 'path' ? 2 : 1) : 0;
  return renderLocal(s.m, { x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p }, g => {
    const path = toPath2D(ps);
    if (s.fill && s.type !== 'line') { g.fillStyle = s.fill; g.fill(path, 'evenodd'); }
    if (s.stroke && s.strokeWidth > 0) {
      g.strokeStyle = s.stroke; g.lineWidth = s.strokeWidth; g.miterLimit = 4;
      if (s.dash) g.setLineDash([s.dash, s.dash]);
      g.stroke(path);
    }
  });
}

export function gradientStyle(g: CanvasRenderingContext2D, f: Pick<FillProps, 'stops' | 'style'>, x0: number, y0: number, x1: number, y1: number): CanvasGradient {
  const d = Math.hypot(x1 - x0, y1 - y0) || 1;
  const gr = f.style === 'radial' ? g.createRadialGradient(x0, y0, 0, x0, y0, d) : f.style === 'angle' ? g.createConicGradient(Math.atan2(y1 - y0, x1 - x0), x0, y0)
    : f.style === 'reflected' ? g.createLinearGradient(2 * x0 - x1, 2 * y0 - y1, x1, y1) : g.createLinearGradient(x0, y0, x1, y1);
  // Dense stops: canvas interpolates premultiplied, which would tint fades to transparency.
  const N = 64, put = (p: number, t: number) => { const c = gradAt(f.stops, t); gr.addColorStop(Math.max(0, Math.min(1, p)), `rgba(${c[0]},${c[1]},${c[2]},${c[3]})`); };
  const ts = [...new Set([...Array.from({ length: N + 1 }, (_, i) => i / N), ...f.stops.map(s => s.pos)])].sort((a, b) => a - b);
  if (f.style === 'reflected') { for (const t of [...ts].reverse()) put(.5 - t / 2, t); for (const t of ts) put(.5 + t / 2, t); }
  else for (const t of ts) put(t, t);
  return gr;
}
function renderFill(f: FillProps, w: number, h: number) {
  if (f.type === 'solid') { const c = makeCanvas(1, 1), g = ctx2d(c); g.fillStyle = f.color; g.fillRect(0, 0, 1, 1); return c; }
  const k = Math.min(1, 1024 / Math.max(w, h)), c = makeCanvas(w * k, h * k), g = ctx2d(c), W = c.width, H = c.height, a = f.angle * Math.PI / 180;
  const len = (Math.abs(Math.cos(a)) * W + Math.abs(Math.sin(a)) * H) / 2 * f.scale / 100, dx = Math.cos(a) * len, dy = -Math.sin(a) * len;
  g.fillStyle = f.style === 'linear' ? gradientStyle(g, f, W / 2 - dx, H / 2 - dy, W / 2 + dx, H / 2 + dy) : gradientStyle(g, f, W / 2, H / 2, W / 2 + dx, H / 2 + dy);
  g.fillRect(0, 0, W, H);
  return c;
}

/** Regenerate the pixel cache of a parametric layer. `warp` resamples smart objects on the GPU. */
export function rasterize(l: Layer, doc: { w: number; h: number }, warp: (c: HTMLCanvasElement, m: Mat3) => { canvas: HTMLCanvasElement; x: number; y: number }) {
  if (l.kind === 'text' && l.text) Object.assign(l, renderText(l.text));
  else if (l.kind === 'shape' && l.shape) Object.assign(l, renderShape(l.shape));
  else if (l.kind === 'smart' && l.smart) Object.assign(l, warp(l.smart.src, l.smart.m));
  else if (l.kind === 'fill' && l.fillp) l.canvas = renderFill(l.fillp, doc.w, doc.h);
}
