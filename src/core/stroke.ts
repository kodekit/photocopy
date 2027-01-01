import type { Doc, Patch } from './doc';
import type { Layer, PtrInfo } from './types';
import type { Pt, Rect } from './geom';
import { canvasRect, ctx2d, imageData, recanvas, trim } from './pixels';
import { clamp, contains, intersect, outset, union } from './geom';
import { luma, rgb } from './color';
import { healBlend } from './inpaint';

export type StrokeMode = 'brush' | 'pencil' | 'eraser' | 'clone' | 'heal' | 'spot' | 'dodge' | 'burn' | 'sponge' | 'smudge' | 'blur' | 'sharpen' | 'liquify';
export interface BrushOpts {
  size: number; hardness: number; opacity: number; flow: number; spacing: number; smoothing: number; roundness: number; angle: number;
  scatter: number; jitter: number; pressureSize: boolean; pressureOpacity: boolean; symmetry: string;
  /** dodge/burn range, sponge mode, liquify mode */
  variant: string; color: string; tip: { w: number; h: number; a: Uint8Array } | null;
  /** Clone: document pixels to sample and the offset from destination to source. */
  source: ImageData | null; off: Pt;
}
interface Tile { x: number; y: number; w: number; h: number; orig: ImageData; out: ImageData; cov: Float32Array; d: Rect | null }
const T = 256;
/** Modes that rewrite pixels dab by dab instead of accumulating coverage. */
const DIRECT = new Set<StrokeMode>(['smudge', 'blur', 'sharpen']);

export interface StrokeHost {
  touch(c: HTMLCanvasElement, r: Rect): void; invalidate(): void;
  inpaint(px: Uint8ClampedArray, w: number, h: number, mask: Uint8Array): Promise<Uint8ClampedArray>;
}

export class Stroke {
  private canvas: HTMLCanvasElement; private ox: number; private oy: number;
  private grown = false; private onMask: boolean;
  private tiles = new Map<number, Tile>(); private cols: number;
  private last: Pt | null = null; private target: Pt | null = null; private carry = 0; private lastPr = 1;
  private smear: Float32Array | null = null; private smearR = 0;
  private disp = new Map<number, Float32Array>();
  private dirty: Rect | null = null;
  private color: [number, number, number];
  private old: { canvas: HTMLCanvasElement | null; x: number; y: number };

  constructor(private host: StrokeHost, private doc: Doc, private layer: Layer, private mode: StrokeMode, private o: BrushOpts) {
    this.onMask = doc.onMask && !!layer.mask;
    const need: Rect = { x: 0, y: 0, w: doc.w, h: doc.h }, src = this.onMask ? layer.mask! : layer;
    this.old = { canvas: src.canvas, x: src.x, y: src.y };
    const cur = src.canvas ? canvasRect(src.canvas, src.x, src.y) : null;
    if (!cur || !contains(cur, need)) {
      const r = union(cur && cur.w * cur.h > 1 ? cur : null, need), v = this.onMask ? layer.mask!.outside : 0;
      const c = recanvas(src.canvas, src.x, src.y, r, this.onMask ? `rgb(${v},${v},${v})` : undefined);
      if (this.onMask) layer.mask = { ...layer.mask!, canvas: c, x: r.x, y: r.y }; else { layer.canvas = c; layer.x = r.x; layer.y = r.y; }
      this.canvas = c; this.ox = r.x; this.oy = r.y; this.grown = true;
    } else { this.canvas = src.canvas!; this.ox = src.x; this.oy = src.y; }
    this.cols = Math.ceil(this.canvas.width / T);
    this.color = rgb(o.color);
    if (this.onMask) { const l = luma(...this.color); this.color = [l, l, l]; }
  }

  private tile(tx: number, ty: number): Tile {
    const k = ty * this.cols + tx;
    let t = this.tiles.get(k);
    if (!t) {
      const x = tx * T, y = ty * T, w = Math.min(T, this.canvas.width - x), h = Math.min(T, this.canvas.height - y), orig = imageData(this.canvas, { x, y, w, h });
      this.tiles.set(k, t = { x, y, w, h, orig, out: DIRECT.has(this.mode) ? orig : new ImageData(new Uint8ClampedArray(orig.data), w, h), cov: new Float32Array(DIRECT.has(this.mode) ? 0 : w * h), d: null });
    }
    return t;
  }
  private *over(r: Rect): Generator<Tile> {
    const c = intersect(r, { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height });
    if (c.w <= 0 || c.h <= 0) return;
    for (let ty = Math.floor(c.y / T); ty * T < c.y + c.h; ty++) for (let tx = Math.floor(c.x / T); tx * T < c.x + c.w; tx++) yield this.tile(tx, ty);
  }

  /** p is in document space. */
  move(p: PtrInfo) {
    const q = { x: p.x - this.ox, y: p.y - this.oy }, pr = p.pressure;
    if (!this.last) { this.last = q; this.target = q; this.lastPr = pr; this.dabs(q, pr, null); this.flush(); return; }
    this.target = q;
    const k = 1 - clamp(this.o.smoothing, 0, 99) / 100 * .95;
    this.segment({ x: this.last.x + (q.x - this.last.x) * k, y: this.last.y + (q.y - this.last.y) * k }, pr);
    this.flush();
  }
  private segment(to: Pt, pr: number) {
    const a = this.last!, dx = to.x - a.x, dy = to.y - a.y, len = Math.hypot(dx, dy);
    if (!len) return;
    const step = (s: number) => Math.max(this.mode === 'liquify' ? 2 : .5, s * (this.mode === 'smudge' || this.mode === 'liquify' ? .08 : this.o.spacing / 100));
    let d = this.carry, prev = a;
    while (d <= len) {
      const t = d / len, q = { x: a.x + dx * t, y: a.y + dy * t }, P = this.lastPr + (pr - this.lastPr) * t;
      this.dabs(q, P, { x: q.x - prev.x, y: q.y - prev.y });
      prev = q; d += step(this.o.pressureSize ? this.o.size * P : this.o.size);
    }
    this.carry = d - len; this.last = to; this.lastPr = pr;
  }

  private dabs(p: Pt, pr: number, delta: Pt | null) {
    const { o } = this, r = Math.max(.5, o.size / 2 * (o.pressureSize ? Math.max(.02, pr) : 1) * (1 - Math.random() * o.jitter / 100)), a = o.flow / 100 * (o.pressureOpacity ? pr : 1);
    if (o.scatter) { const s = o.scatter / 100 * o.size; p = { x: p.x + (Math.random() - .5) * 2 * s, y: p.y + (Math.random() - .5) * 2 * s }; }
    const W = this.doc.w - 2 * this.ox, H = this.doc.h - 2 * this.oy, v = { x: W - p.x, y: p.y }, h = { x: p.x, y: H - p.y };
    const neg = (x: number, y: number) => delta && { x: delta.x * x, y: delta.y * y };
    this.dab(p, r, a, delta);
    if (this.o.symmetry === 'Vertical' || this.o.symmetry === 'Both') this.dab(v, r, a, neg(-1, 1));
    if (this.o.symmetry === 'Horizontal' || this.o.symmetry === 'Both') this.dab(h, r, a, neg(1, -1));
    if (this.o.symmetry === 'Both') this.dab({ x: W - p.x, y: H - p.y }, r, a, neg(-1, -1));
  }

  /** Returns coverage 0..1 of the tip at an offset from its center. */
  private tipFn(r: number): (dx: number, dy: number) => number {
    const { o } = this, ang = o.angle * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang), ry = Math.max(.05, o.roundness / 100), round = ry === 1;
    if (this.mode === 'pencil') return (x, y) => { const u = x * c - y * s, v = (x * s + y * c) / ry; return u * u + v * v <= r * r + .25 ? 1 : 0; };
    if (o.tip) {
      const { w, h, a } = o.tip, k = Math.max(w, h) / (2 * r);
      return (x, y) => {
        const u = (x * c - y * s) * k + w / 2 - .5, v = (x * s + y * c) / ry * k + h / 2 - .5, X = Math.floor(u), Y = Math.floor(v), fx = u - X, fy = v - Y;
        const at = (i: number, j: number) => i < 0 || j < 0 || i >= w || j >= h ? 0 : a[j * w + i];
        return ((at(X, Y) * (1 - fx) + at(X + 1, Y) * fx) * (1 - fy) + (at(X, Y + 1) * (1 - fx) + at(X + 1, Y + 1) * fx) * fy) / 255;
      };
    }
    const hard = o.hardness / 100, R = r + .5, inner = Math.min(r * hard, r - .5), span = R - inner;
    return (x, y) => {
      let d2: number;
      if (round) d2 = x * x + y * y; else { const u = x * c - y * s, v = (x * s + y * c) / ry; d2 = u * u + v * v; }
      if (d2 >= R * R) return 0;
      const d = Math.sqrt(d2); if (d <= inner) return 1;
      const t = (R - d) / span;
      return span <= 1.01 ? t : t * t * (3 - 2 * t);
    };
  }

  private dab(p: Pt, r: number, flow: number, delta: Pt | null) {
    const box: Rect = { x: Math.floor(p.x - r - 1), y: Math.floor(p.y - r - 1), w: Math.ceil(2 * r) + 3, h: Math.ceil(2 * r) + 3 };
    if (DIRECT.has(this.mode)) return this.direct(p, r, flow, box);
    if (this.mode === 'liquify') return this.warp(p, r, flow, box, delta);
    const tip = this.tipFn(r);
    for (const t of this.over(box)) {
      const c = intersect(box, t); if (c.w <= 0 || c.h <= 0) continue;
      for (let y = c.y; y < c.y + c.h; y++) {
        let i = (y - t.y) * t.w + c.x - t.x;
        for (let x = c.x; x < c.x + c.w; x++, i++) { const a = tip(x + .5 - p.x, y + .5 - p.y) * flow; if (a > 0) t.cov[i] += (1 - t.cov[i]) * a; }
      }
      t.d = union(t.d, c);
    }
  }

  // ---- per-dab modes ----
  private protect(r: Rect) { for (const _ of this.over(r)); }
  private selAt(x: number, y: number) {
    const s = this.doc.sel; if (!s) return 1;
    x += this.ox; y += this.oy;
    return x < 0 || y < 0 || x >= s.w || y >= s.h ? 0 : s.data[y * s.w + x] / 255;
  }
  private direct(p: Pt, r: number, flow: number, box: Rect) {
    const c = intersect(box, { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height }); if (c.w <= 0 || c.h <= 0) return;
    this.protect(c);
    const g = ctx2d(this.canvas), img = g.getImageData(c.x, c.y, c.w, c.h), d = img.data, tip = this.tipFn(r), str = flow * this.o.opacity / 100, { w, h } = c;
    if (this.mode === 'smudge') {
      const n = Math.ceil(r) * 2 + 3, hx = Math.round(p.x) - (n >> 1), hy = Math.round(p.y) - (n >> 1);
      const first = !this.smear || this.smearR !== n; if (first) { this.smear = new Float32Array(n * n * 4); this.smearR = n; }
      const B = this.smear!;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const X = hx + x - c.x, Y = hy + y - c.y, b = (y * n + x) * 4; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const i = (Y * w + X) * 4, A = d[i + 3] / 255;
        if (!first) {
          const k = tip(X + c.x + .5 - p.x, Y + c.y + .5 - p.y) * str * this.selAt(X + c.x, Y + c.y);
          if (k > 0) {
            const na = A + (B[b + 3] - A) * k;
            if (na > 0) for (let q = 0; q < 3; q++) d[i + q] = (d[i + q] * A * (1 - k) + B[b + q] * k) / na;
            if (!this.layer.lockAlpha) d[i + 3] = na * 255;
          }
        }
        // Buffer holds premultiplied color picked up from the canvas.
        const A2 = d[i + 3] / 255, m = first ? 1 : .35;
        for (let q = 0; q < 3; q++) B[b + q] += (d[i + q] * A2 - B[b + q]) * m;
        B[b + 3] += (A2 - B[b + 3]) * m;
      }
    } else {
      const src = new Uint8ClampedArray(d), sh = this.mode === 'sharpen';
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const k = tip(x + c.x + .5 - p.x, y + c.y + .5 - p.y) * str * this.selAt(x + c.x, y + c.y); if (k <= 0) continue;
        let R = 0, G = 0, B = 0, A = 0, n = 0;
        for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const q = (Y * w + X) * 4, a = src[q + 3]; R += src[q] * a; G += src[q + 1] * a; B += src[q + 2] * a; A += a; n++; }
        if (!A) continue;
        const i = (y * w + x) * 4, f = sh ? -k * .5 : k;
        d[i] = src[i] + (R / A - src[i]) * f; d[i + 1] = src[i + 1] + (G / A - src[i + 1]) * f; d[i + 2] = src[i + 2] + (B / A - src[i + 2]) * f;
        if (!sh && !this.layer.lockAlpha) { const na = src[i + 3] + (A / n - src[i + 3]) * k; if (!src[i + 3]) { d[i] = R / A; d[i + 1] = G / A; d[i + 2] = B / A; } d[i + 3] = na; }
      }
    }
    g.putImageData(img, c.x, c.y);
    this.dirty = union(this.dirty, c); this.pend = union(this.pend, c);
  }
  private pend: Rect | null = null;

  /** Liquify accumulates a displacement field, so pixels are resampled once per stroke. */
  private warp(p: Pt, r: number, flow: number, box: Rect, delta: Pt | null) {
    const v = this.o.variant; if (v === 'Push' && !delta) return;
    const c = intersect(box, { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height }); if (c.w <= 0 || c.h <= 0) return;
    const field = (x: number, y: number): [number, number] => { const k = Math.floor(y / T) * this.cols + Math.floor(x / T), f = this.disp.get(k); if (!f) return [0, 0]; const i = ((y % T) * T + x % T) * 2; return [f[i], f[i + 1]]; };
    const snap = new Float32Array(c.w * c.h * 2);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) { const f = field(c.x + x, c.y + y), i = (y * c.w + x) * 2; snap[i] = f[0]; snap[i + 1] = f[1]; }
    const at = (x: number, y: number): [number, number] => {
      x = clamp(x - c.x, 0, c.w - 1); y = clamp(y - c.y, 0, c.h - 1); const X = Math.min(c.w - 1, Math.floor(x)), Y = Math.min(c.h - 1, Math.floor(y)), X1 = Math.min(c.w - 1, X + 1), Y1 = Math.min(c.h - 1, Y + 1), fx = x - X, fy = y - Y;
      const g = (i: number, j: number, k: number) => snap[(j * c.w + i) * 2 + k], q = (k: number) => (g(X, Y, k) * (1 - fx) + g(X1, Y, k) * fx) * (1 - fy) + (g(X, Y1, k) * (1 - fx) + g(X1, Y1, k) * fx) * fy;
      return [q(0), q(1)];
    };
    for (const t of this.over(c)) {
      const k = Math.floor(t.y / T) * this.cols + Math.floor(t.x / T); let f = this.disp.get(k); if (!f) this.disp.set(k, f = new Float32Array(T * T * 2));
      const e = intersect(c, t);
      for (let y = e.y; y < e.y + e.h; y++) for (let x = e.x; x < e.x + e.w; x++) {
        const dx = x + .5 - p.x, dy = y + .5 - p.y, q = (dx * dx + dy * dy) / (r * r); if (q >= 1) continue;
        const w = (1 - q) * (1 - q) * flow * this.o.opacity / 100;
        let mx = 0, my = 0;
        if (v === 'Push') { mx = -delta!.x * w; my = -delta!.y * w; }
        else if (v === 'Bloat') { mx = -dx * w * .06; my = -dy * w * .06; } else if (v === 'Pucker') { mx = dx * w * .06; my = dy * w * .06; }
        else { const a = w * .08 * (v === 'Twirl left' ? 1 : -1); mx = -dy * a; my = dx * a; }
        const o = at(x + mx, y + my), i = ((y - t.y) * T + x - t.x) * 2;
        f[i] = o[0] + mx; f[i + 1] = o[1] + my;
      }
      t.d = union(t.d, e);
    }
  }

  // ---- coverage -> pixels ----
  private flush() {
    for (const t of this.tiles.values()) {
      if (!t.d) continue;
      const r = t.d; t.d = null;
      this.applyTile(t, r);
      ctx2d(this.canvas).putImageData(t.out, t.x, t.y, r.x - t.x, r.y - t.y, r.w, r.h);
      this.dirty = union(this.dirty, r);
      this.host.touch(this.canvas, r);
    }
    if (this.pend) { this.host.touch(this.canvas, this.pend); this.pend = null; }
    this.host.invalidate();
  }
  private origAt(x: number, y: number, k: number): number {
    const t = this.tile(Math.floor(x / T), Math.floor(y / T)); return t.orig.data[((y - t.y) * t.w + x - t.x) * 4 + k];
  }
  private applyTile(t: Tile, r: Rect) {
    const { mode, o } = this, b = t.orig.data, d = t.out.data, op = o.opacity / 100, [cr, cg, cb] = this.color, lock = this.layer.lockAlpha && !this.onMask, sel = this.doc.sel, CW = this.canvas.width, CH = this.canvas.height;
    const src = o.source, offX = o.off.x + this.ox, offY = o.off.y + this.oy;
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x, i = (y - t.y) * t.w + x - t.x; x < r.x + r.w; x++, i++) {
      const j = i * 4;
      if (mode === 'liquify') {
        const f = this.disp.get(Math.floor(t.y / T) * this.cols + Math.floor(t.x / T))!, q = ((y - t.y) * T + x - t.x) * 2;
        if (!f[q] && !f[q + 1]) continue;
        const k = this.selAt(x, y); if (!k) continue;
        const sx = clamp(x + f[q], 0, CW - 1), sy = clamp(y + f[q + 1], 0, CH - 1), X = Math.floor(sx), Y = Math.floor(sy), fx = sx - X, fy = sy - Y, X1 = Math.min(CW - 1, X + 1), Y1 = Math.min(CH - 1, Y + 1);
        let R = 0, G = 0, B = 0, A = 0;
        for (const [xx, yy, w] of [[X, Y, (1 - fx) * (1 - fy)], [X1, Y, fx * (1 - fy)], [X, Y1, (1 - fx) * fy], [X1, Y1, fx * fy]]) { const a = this.origAt(xx, yy, 3) * w; A += a; R += this.origAt(xx, yy, 0) * a; G += this.origAt(xx, yy, 1) * a; B += this.origAt(xx, yy, 2) * a; }
        if (A > 0) { d[j] = b[j] + (R / A - b[j]) * k; d[j + 1] = b[j + 1] + (G / A - b[j + 1]) * k; d[j + 2] = b[j + 2] + (B / A - b[j + 2]) * k; }
        d[j + 3] = b[j + 3] + (A - b[j + 3]) * k;
        continue;
      }
      let a = t.cov[i] * op;
      if (a <= 0) continue;
      if (sel) { const X = x + this.ox, Y = y + this.oy; a *= X < 0 || Y < 0 || X >= sel.w || Y >= sel.h ? 0 : sel.data[Y * sel.w + X] / 255; }
      const ba = b[j + 3] / 255;
      if (mode === 'eraser') { if (!lock) d[j + 3] = b[j + 3] * (1 - a); continue; }
      if (mode === 'dodge' || mode === 'burn' || mode === 'sponge') {
        const R = b[j], G = b[j + 1], B = b[j + 2], l = luma(R, G, B) / 255;
        if (mode === 'sponge') { const k = o.variant === 'Saturate' ? 1 + a : 1 - a, L = l * 255; d[j] = L + (R - L) * k; d[j + 1] = L + (G - L) * k; d[j + 2] = L + (B - L) * k; }
        else {
          const w = o.variant === 'Shadows' ? (1 - l) * (1 - l) : o.variant === 'Highlights' ? l * l : 1 - Math.pow(2 * l - 1, 2) * .6, k = a * w * .5;
          if (mode === 'dodge') { d[j] = R + (255 - R) * k * (R / 255 * .8 + .2); d[j + 1] = G + (255 - G) * k * (G / 255 * .8 + .2); d[j + 2] = B + (255 - B) * k * (B / 255 * .8 + .2); }
          else { d[j] = R * (1 - k); d[j + 1] = G * (1 - k); d[j + 2] = B * (1 - k); }
        }
        continue;
      }
      let sr = cr, sg = cg, sb = cb;
      if (mode === 'clone' || mode === 'heal') {
        const X = x + offX, Y = y + offY;
        if (!src || X < 0 || Y < 0 || X >= src.width || Y >= src.height) a = 0; else { const q = (Y * src.width + X) * 4; sr = src.data[q]; sg = src.data[q + 1]; sb = src.data[q + 2]; a *= src.data[q + 3] / 255; }
      } else if (mode === 'spot') { sr = 20; sg = 20; sb = 24; a *= .55; }
      if (lock) { d[j] = b[j] + (sr - b[j]) * a; d[j + 1] = b[j + 1] + (sg - b[j + 1]) * a; d[j + 2] = b[j + 2] + (sb - b[j + 2]) * a; continue; }
      const oa = a + ba * (1 - a), k = oa ? a / oa : 0;
      d[j] = b[j] + (sr - b[j]) * k; d[j + 1] = b[j + 1] + (sg - b[j + 1]) * k; d[j + 2] = b[j + 2] + (sb - b[j + 2]) * k; d[j + 3] = oa * 255;
    }
  }

  async end(label: string): Promise<void> {
    if (this.last && this.target && this.o.smoothing) { this.segment(this.target, this.lastPr); this.flush(); }
    if (!this.dirty) { this.cancel(); return; }
    if (this.mode === 'heal' || this.mode === 'spot') await this.finishHeal();
    let patches: Patch[] = [];
    if (!this.grown) {
      patches = [...this.tiles.values()].map(t => ({ canvas: this.canvas, x: t.x, y: t.y, data: t.orig }));
    } else if (!this.onMask) {
      // Keep only what is visible: a small stroke must not cost a full-document bitmap.
      const r = trim(this.canvas, this.ox, this.oy);
      this.layer.canvas = r.canvas; this.layer.x = r.x; this.layer.y = r.y;
    }
    this.host.invalidate();
    this.doc.commit(label, patches);
  }
  cancel() {
    const s = this.layer;
    for (const t of this.tiles.values()) { ctx2d(this.canvas).putImageData(t.orig, t.x, t.y); this.host.touch(this.canvas, t); }
    if (this.grown) { if (this.onMask) s.mask = { ...s.mask!, canvas: this.old.canvas!, x: this.old.x, y: this.old.y }; else { s.canvas = this.old.canvas; s.x = this.old.x; s.y = this.old.y; } }
    this.host.invalidate();
  }

  private async finishHeal() {
    const all: Rect = { x: 0, y: 0, w: this.canvas.width, h: this.canvas.height }, b = this.dirty!;
    const r = intersect(outset(b, this.mode === 'spot' ? Math.max(48, this.o.size * 1.5, Math.max(b.w, b.h) * .5) : 4), all);
    for (const _ of this.over(r));
    const cov = new Float32Array(r.w * r.h), mask = new Uint8Array(r.w * r.h);
    // Region as it was before the stroke.
    const base = new ImageData(r.w, r.h), shown = imageData(this.canvas, r);
    for (const t of this.over(r)) {
      const c = intersect(t, r);
      for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) {
        const i = (y - t.y) * t.w + x - t.x, q = (y - r.y) * r.w + x - r.x;
        cov[q] = t.cov[i] * this.o.opacity / 100 * this.selAt(x, y); mask[q] = cov[q] > .02 ? 1 : 0;
        for (let k = 0; k < 4; k++) base.data[q * 4 + k] = t.orig.data[i * 4 + k];
      }
    }
    const res = new Uint8ClampedArray(base.data);
    if (this.mode === 'spot') res.set(await this.host.inpaint(new Uint8ClampedArray(base.data), r.w, r.h, mask));
    else {
      // Use the raw clone source, not the partially covered preview.
      const s = this.o.source!, src = new Uint8ClampedArray(shown.data);
      for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
        const X = x + r.x + this.ox + this.o.off.x, Y = y + r.y + this.oy + this.o.off.y, q = (y * r.w + x) * 4;
        if (X < 0 || Y < 0 || X >= s.width || Y >= s.height) { mask[q / 4] = 0; for (let k = 0; k < 4; k++) src[q + k] = base.data[q + k]; continue; }
        for (let k = 0; k < 4; k++) src[q + k] = s.data[(Y * s.width + X) * 4 + k];
      }
      healBlend(res, src, r.w, r.h, mask);
    }
    const out = new ImageData(r.w, r.h);
    for (let q = 0; q < cov.length; q++) { const k = mask[q] ? cov[q] : 0; for (let c = 0; c < 4; c++) out.data[q * 4 + c] = base.data[q * 4 + c] + (res[q * 4 + c] - base.data[q * 4 + c]) * k; }
    ctx2d(this.canvas).putImageData(out, r.x, r.y);
    this.host.touch(this.canvas, r);
  }
}
