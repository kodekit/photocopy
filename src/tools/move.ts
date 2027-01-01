import type { App, Tool } from '../app';
import type { Layer, PtrInfo } from '../core/types';
import type { Mat3, Pt, Rect } from '../core/geom';
import { IDENT, apply, around, clamp, dist, invert, mul, normRect, rectCorners, rectToQuad, rotation, scaling, translate, union } from '../core/geom';
import { B, O, R } from '../gpu/params';
import { contentBounds, crop, duplicate, moveLayers, paintable, transformLayer } from '../ops';
import { icons } from '../ui/icons';
import { Floating, drawSnap, handle, hitLayer, polyline, snapPt, snapRect, withXf } from './common';

const isFloat = (app: App) => { const d = app.doc!, l = d.primary; return !!d.sel && !d.onMask && l?.kind === 'raster' && !l.locked && d.active.length === 1; };

export class MoveTool implements Tool {
  id = 'move'; name = 'Move'; icon = icons.move; group = 'move'; sc = 'V'; cursor = 'default'; opt: Tool['opt'];
  params = [B('auto', 'Auto-select layer', true), B('controls', 'Show bounds', true)];
  hint = 'Drag to move. Alt-drag duplicates, Shift constrains, arrow keys nudge. Ctrl/Cmd+Alt+T transforms.';
  private from: Pt | null = null; private fl: Floating | null = null; private ls: Layer[] = []; private b: Rect | null = null; private m: Mat3 = IDENT; private moved = false; private lines: { axis: 'x' | 'y'; pos: number }[] = [];
  constructor(private app: App) {}
  down(p: PtrInfo) {
    const { app } = this, d = app.doc!; this.from = p; this.moved = false; this.m = IDENT;
    if (!isFloat(app) && (this.opt!.auto !== p.ctrl)) { const h = hitLayer(app, p); if (h && !d.selected.some(s => s === h || (s.children && contains(s, h)))) { d.active = p.shift ? [...d.active, h.id] : [h.id]; d.onMask = false; app.changed(); } }
    if (p.alt && !d.sel) duplicate(app);
    this.ls = d.selected.filter(l => !l.locked && l.kind !== 'fill');
    this.b = this.ls.length ? this.ls.map(l => contentBounds(this.app, l)).reduce((a, c) => union(a, c)) : null;
  }
  drag(p: PtrInfo) {
    if (!this.from || !this.ls.length) return;
    const { app } = this; let dx = p.x - this.from.x, dy = p.y - this.from.y;
    if (!this.moved) { if (Math.hypot(dx, dy) * app.doc!.view.scale < 3 * app.dpr) return; this.moved = true; if (isFloat(app) && paintable(app)) this.fl = new Floating(app, app.doc!.primary!); }
    if (p.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    const s = snapRect(app, { ...this.b!, x: this.b!.x + dx, y: this.b!.y + dy }, this.ls); this.lines = s.lines;
    this.m = translate(Math.round(dx + s.dx), Math.round(dy + s.dy));
    withXf(this.fl ? [this.fl.layer] : this.ls, this.m); app.invalidate();
  }
  up() {
    const moved = this.moved; this.from = null; this.moved = false; this.lines = [];
    if (!moved) return;
    withXf(this.ls, null);
    if (this.fl) { this.fl.commit(this.m, 'Move pixels'); this.fl = null; }
    else { moveLayers(this.app, this.ls, this.m[2], this.m[5]); this.app.commit('Move'); }
  }
  key(e: KeyboardEvent) {
    const k = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key]; if (!k || !this.app.doc) return false;
    const n = e.shiftKey ? 10 : 1, d = this.app.doc;
    if (isFloat(this.app)) new Floating(this.app, d.primary!).commit(translate(k[0] * n, k[1] * n), 'Move pixels');
    else { const ls = d.selected.filter(l => !l.locked); if (!ls.length) return true; moveLayers(this.app, ls, k[0] * n, k[1] * n); this.app.commit('Nudge', 'nudge'); }
    return true;
  }
  dbl(p: PtrInfo) { const h = hitLayer(this.app, p); if (h?.kind === 'text') { this.app.setTool('text'); (this.app.tools.get('text') as unknown as { edit(l: Layer): void }).edit(h); } }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    const d = this.app.doc!; drawSnap(this.app, g, this.lines, S);
    if (!this.opt!.controls || this.fl || d.sel) return;
    const ls = d.selected.filter(l => l.kind !== 'fill' && l.kind !== 'adjust'); if (!ls.length) return;
    const b = ls.map(l => contentBounds(this.app, l)).reduce((a, c) => union(a, c)); if (b.w <= 1 && b.h <= 1) return;
    g.strokeStyle = 'rgba(47,125,246,.9)'; g.lineWidth = this.app.dpr; const q = rectCorners(b).map(p => S(apply(this.moved ? this.m : IDENT, p.x, p.y)));
    g.beginPath(); q.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); g.closePath(); g.stroke();
  }
}
const contains = (g: Layer, l: Layer): boolean => !!g.children?.some(c => c === l || contains(c, l));

/** Free transform: scale, rotate, skew, distort. Runs as a temporary tool. */
export class TransformTool implements Tool {
  id = 'transform'; name = 'Free Transform'; icon = icons.move; group = 'hidden'; cursor = 'default'; opt: Tool['opt'];
  hint = 'Drag handles to scale (Shift: free, Alt: from center, Ctrl/Cmd: distort). Drag outside to rotate. Enter applies, Esc cancels.';
  private b: Rect = { x: 0, y: 0, w: 1, h: 1 }; private ls: Layer[] = []; private fl: Floating | null = null; private m: Mat3 = IDENT; private active = false; private prev = 'move';
  private act: { kind: string; i: number; from: Pt; m: Mat3 } | null = null;
  constructor(private app: App) {}
  start() {
    const { app } = this, d = app.doc; if (!d || this.active) return;
    const float = isFloat(app); if (float && !paintable(app)) return;
    this.ls = d.selected.filter(l => !l.locked && l.kind !== 'fill' && l.kind !== 'adjust');
    if (!this.ls.length) return app.toast('Select an unlocked layer with content to transform');
    if (float) { this.fl = new Floating(app, d.primary!); this.b = this.fl.rect; } else this.b = this.ls.map(l => contentBounds(this.app, l)).reduce((a, c) => union(a, c));
    if (this.b.w < 1 || this.b.h < 1 || (this.b.w === 1 && this.b.h === 1)) { this.fl?.cancel(); this.fl = null; return app.toast('The layer is empty'); }
    this.prev = app.tool.id === 'transform' ? 'move' : app.tool.id; this.m = IDENT; this.active = true; app.setTool('transform');
  }
  pending() { return this.active; }
  private apply() { withXf(this.fl ? [this.fl.layer] : this.ls, this.m); this.app.invalidate(); this.app.emit('tool'); }
  private quad() { return rectCorners(this.b).map(p => apply(this.m, p.x, p.y)); }
  private center() { return apply(this.m, this.b.x + this.b.w / 2, this.b.y + this.b.h / 2); }
  private pts(): Pt[] { const q = this.quad(); return [...q, ...q.map((p, i) => ({ x: (p.x + q[(i + 1) % 4].x) / 2, y: (p.y + q[(i + 1) % 4].y) / 2 }))]; }
  down(p: PtrInfo) {
    if (!this.active) return;
    const tol = 9 * this.app.dpr / this.app.doc!.view.scale, ps = this.pts(), i = ps.findIndex(q => dist(q, p) < tol), l = apply(invert(this.m), p.x, p.y), b = this.b;
    const inside = l.x >= b.x && l.y >= b.y && l.x <= b.x + b.w && l.y <= b.y + b.h;
    this.act = { kind: i >= 0 ? (p.ctrl ? 'distort' : 'scale') : inside ? 'move' : 'rotate', i, from: p, m: this.m };
  }
  drag(p: PtrInfo) {
    const a = this.act; if (!a) return; const b = this.b;
    if (a.kind === 'move') {
      let dx = p.x - a.from.x, dy = p.y - a.from.y; if (p.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      this.m = mul(translate(dx, dy), a.m); if (a.m[0] === 1 && a.m[4] === 1) { this.m[2] = Math.round(this.m[2]); this.m[5] = Math.round(this.m[5]); }
    } else if (a.kind === 'rotate') {
      const c = apply(a.m, b.x + b.w / 2, b.y + b.h / 2); let t = Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(a.from.y - c.y, a.from.x - c.x);
      if (p.shift) t = Math.round(t / (Math.PI / 12)) * Math.PI / 12; this.m = mul(around(rotation(t), c.x, c.y), a.m);
    } else if (a.kind === 'distort') {
      const q = rectCorners(b).map(c => apply(a.m, c.x, c.y)), dx = p.x - a.from.x, dy = p.y - a.from.y;
      for (const k of a.i < 4 ? [a.i] : [a.i - 4, (a.i - 3) % 4]) q[k] = { x: q[k].x + dx, y: q[k].y + dy };
      this.m = rectToQuad(b, q);
    } else {
      const l = apply(invert(a.m), p.x, p.y), H: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1], [.5, 0], [1, .5], [.5, 1], [0, .5]], [hx, hy] = H[a.i], ax = p.alt ? .5 : 1 - hx, ay = p.alt ? .5 : 1 - hy;
      const X = b.x + ax * b.w, Y = b.y + ay * b.h; let sx = hx === .5 ? 1 : (l.x - X) / ((hx - ax) * b.w), sy = hy === .5 ? 1 : (l.y - Y) / ((hy - ay) * b.h);
      if (a.i < 4 && !p.shift) { const k = Math.abs(sx) > Math.abs(sy) ? sx : sy; sx = Math.sign(sx || 1) * Math.abs(k); sy = Math.sign(sy || 1) * Math.abs(k); }
      const mn = (v: number, n: number) => Math.abs(v) * n < 1 ? (v < 0 ? -1 : 1) / n : v; sx = mn(sx, b.w); sy = mn(sy, b.h);
      this.m = mul(a.m, around(scaling(sx, sy), X, Y));
    }
    this.apply();
  }
  up() { this.act = null; }
  private finish() { this.active = false; withXf(this.ls, null); this.fl = null; this.app.setTool(this.prev); }
  commit() {
    if (!this.active) return; const { m, fl, app } = this; this.active = false;
    if (m === IDENT) { this.active = true; this.cancel(); return; }
    withXf(this.ls, null);
    try { if (fl) fl.commit(m, 'Transform'); else { for (const l of this.ls) transformLayer(app, l, m); app.commit('Transform'); } } catch (e) { app.doc!.revert(); app.changed(); app.toast((e as Error).message); }
    this.finish();
  }
  cancel() { if (!this.active) return; this.fl?.cancel(); this.finish(); this.app.changed(); }
  key(e: KeyboardEvent) {
    if (e.key === 'Enter') this.commit(); else if (e.key === 'Escape') this.cancel();
    else { const k = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, number[]>)[e.key]; if (!k) return false; const n = e.shiftKey ? 10 : 1; this.m = mul(translate(k[0] * n, k[1] * n), this.m); this.apply(); }
    return true;
  }
  /** Values shown in the option bar. */
  get values() { const q = this.quad(), c = this.center(), m = this.m; return { x: c.x, y: c.y, w: dist(q[0], q[1]), h: dist(q[0], q[3]), sx: dist(q[0], q[1]) / this.b.w * 100, sy: dist(q[0], q[3]) / this.b.h * 100, a: Math.atan2(m[3], m[0]) * 180 / Math.PI }; }
  setValue(k: 'x' | 'y' | 'w' | 'h' | 'sx' | 'sy' | 'a', v: number) {
    const o = this.values, c = this.center(), b = this.b, sc = (x: number, y: number) => { this.m = mul(this.m, around(scaling(x, y), b.x + b.w / 2, b.y + b.h / 2)); };
    if (!Number.isFinite(v)) return;
    if (k === 'x') this.m = mul(translate(v - o.x, 0), this.m); else if (k === 'y') this.m = mul(translate(0, v - o.y), this.m);
    else if (k === 'a') this.m = mul(around(rotation((v - o.a) * Math.PI / 180), c.x, c.y), this.m);
    else if (v > 0) { if (k === 'w') sc(v / o.w, 1); else if (k === 'h') sc(1, v / o.h); else if (k === 'sx') sc(v / o.sx, 1); else sc(1, v / o.sy); }
    this.apply();
  }
  flip(h: boolean) { const b = this.b; this.m = mul(this.m, around(scaling(h ? -1 : 1, h ? 1 : -1), b.x + b.w / 2, b.y + b.h / 2)); this.apply(); }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    if (!this.active) return; const ps = this.pts().map(S), d = this.app.dpr;
    polyline(g, ps.slice(0, 4), true, d); for (const p of ps) handle(g, p, d); handle(g, S(this.center()), d, 'transparent', true);
  }
}

const RATIOS = ['Free', 'Original', '1:1', '4:5', '5:4', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'];
export class CropTool implements Tool {
  id = 'crop'; name = 'Crop & Straighten'; icon = icons.crop; group = 'crop'; sc = 'C'; cursor = 'crosshair'; opt: Tool['opt'];
  hint = 'Drag to set the crop. Drag outside to rotate. Enter applies, Esc resets.';
  params = [O('ratio', 'Ratio', RATIOS), R('angle', 'Straighten', -45, 45, 0, .1, '°'), B('del', 'Delete cropped pixels'), O('guide', 'Overlay', ['Thirds', 'Grid', 'None'])];
  private r: Rect | null = null; private act: { k: string; i: number; from: Pt; r: Rect; a: number } | null = null; private touched = false;
  constructor(private app: App) {}
  activate() { const d = this.app.doc; this.opt!.angle = 0; this.touched = false; if (d) this.r = { x: 0, y: 0, w: d.w, h: d.h }; }
  pending() { return this.touched || !!this.opt!.angle; }
  private ratio() { const v = this.opt!.ratio as string, d = this.app.doc!; if (v === 'Free') return 0; if (v === 'Original') return d.w / d.h; const [a, b] = v.split(':').map(Number); return a / b; }
  private rad() { return this.opt!.angle * Math.PI / 180; }
  /** Straightening from the slider keeps the frame inside the picture, unless the frame was already set by hand. */
  inset() {
    const d = this.app.doc; if (!d || this.touched) return; const q = this.ratio() || d.w / d.h, c = Math.cos(this.rad()), s = Math.abs(Math.sin(this.rad()));
    const h = Math.min(d.w / (q * c + s), d.h / (q * s + c)), w = h * q; this.r = { x: (d.w - w) / 2, y: (d.h - h) / 2, w, h };
  }
  private loc(p: Pt): Pt { const r = this.r!, c = { x: r.x + r.w / 2, y: r.y + r.h / 2 }; return apply(around(rotation(-this.rad()), c.x, c.y), p.x, p.y); }
  private pts(): Pt[] { const r = this.r!, c = { x: r.x + r.w / 2, y: r.y + r.h / 2 }, m = around(rotation(this.rad()), c.x, c.y), k = [[0, 0], [1, 0], [1, 1], [0, 1], [.5, 0], [1, .5], [.5, 1], [0, .5]]; return k.map(([x, y]) => apply(m, r.x + r.w * x, r.y + r.h * y)); }
  down(p: PtrInfo) {
    const d = this.app.doc!; if (!this.r) this.activate();
    const tol = 11 * this.app.dpr / d.view.scale, i = this.pts().findIndex(q => dist(q, p) < tol), l = this.loc(p), r = this.r!, inside = l.x > r.x && l.y > r.y && l.x < r.x + r.w && l.y < r.y + r.h, full = !this.touched && !this.opt!.angle;
    this.act = { k: i >= 0 ? 'size' : full ? 'new' : inside ? 'move' : 'rot', i, from: { x: p.x, y: p.y }, r: { ...r }, a: this.opt!.angle };
  }
  drag(p: PtrInfo) {
    const a = this.act; if (!a) return; this.touched = true; const R0 = a.r, q = this.opt!.angle ? p : snapPt(this.app, p), ra = this.ratio();
    if (a.k === 'new') { const f = snapPt(this.app, a.from); let r = normRect(f, q); if (ra) { r = { ...r, h: r.w / ra }; if (q.y < f.y) r.y = f.y - r.h; } if (r.w > 1 && r.h > 1) this.r = r; }
    else if (a.k === 'move') this.r = { ...R0, x: R0.x + p.x - a.from.x, y: R0.y + p.y - a.from.y };
    else if (a.k === 'rot') { const c = { x: R0.x + R0.w / 2, y: R0.y + R0.h / 2 }; let t = a.a + (Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(a.from.y - c.y, a.from.x - c.x)) * 180 / Math.PI; t = ((t + 180) % 360 + 360) % 360 - 180; this.opt!.angle = clamp(Math.round(t * 10) / 10, -45, 45); this.app.emit('tool'); }
    else {
      const l = this.opt!.angle ? this.loc(p) : q; let x0 = R0.x, y0 = R0.y, x1 = R0.x + R0.w, y1 = R0.y + R0.h;
      const L = [0, 3, 7].includes(a.i), T = [0, 1, 4].includes(a.i), Rr = [1, 2, 5].includes(a.i), Bb = [2, 3, 6].includes(a.i);
      if (L) x0 = Math.min(l.x, x1 - 1); if (Rr) x1 = Math.max(l.x, x0 + 1); if (T) y0 = Math.min(l.y, y1 - 1); if (Bb) y1 = Math.max(l.y, y0 + 1);
      if (ra) { if (a.i === 4 || a.i === 6) { const w = (y1 - y0) * ra, c = (x0 + x1) / 2; x0 = c - w / 2; x1 = c + w / 2; } else { const h = (x1 - x0) / ra; if (T) y0 = y1 - h; else if (Bb) y1 = y0 + h; else { const c = (y0 + y1) / 2; y0 = c - h / 2; y1 = c + h / 2; } } }
      this.r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    this.app.redraw();
  }
  up() { this.act = null; }
  /** Called when the ratio option changes. */
  refit() { const ra = this.ratio(), d = this.app.doc; if (!ra || !d || !this.r) return; let w = d.w, h = w / ra; if (h > d.h) { h = d.h; w = h * ra; } this.r = { x: (d.w - w) / 2, y: (d.h - h) / 2, w, h }; this.touched = true; this.app.redraw(); }
  apply() { if (!this.r || !this.app.doc) return; const r = this.r, a = this.rad(); this.touched = false; this.opt!.angle = 0; crop(this.app, r, a, this.opt!.del); this.activate(); this.app.emit('tool'); }
  commit() { this.touched = false; this.r = null; this.opt!.angle = 0; }
  cancel() { this.activate(); this.app.emit('tool'); this.app.redraw(); }
  key(e: KeyboardEvent) { if (e.key === 'Enter') { if (this.pending()) this.apply(); return true; } if (e.key === 'Escape') { this.cancel(); return true; } return false; }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    if (!this.r) { const d = this.app.doc; if (!d) return; this.r = { x: 0, y: 0, w: d.w, h: d.h }; }
    const q = this.pts().map(S), d = this.app.dpr;
    g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.rect(0, 0, this.app.view.width, this.app.view.height); q.slice(0, 4).forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); g.closePath(); g.fill('evenodd');
    const at = (u: number, v: number) => ({ x: q[0].x + (q[1].x - q[0].x) * u + (q[3].x - q[0].x) * v, y: q[0].y + (q[1].y - q[0].y) * u + (q[3].y - q[0].y) * v }), n = this.opt!.guide === 'Thirds' ? 3 : this.opt!.guide === 'Grid' ? 9 : 1;
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = d; g.beginPath(); for (let i = 1; i < n; i++) { let a = at(i / n, 0), b = at(i / n, 1); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); a = at(0, i / n); b = at(1, i / n); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); } g.stroke();
    polyline(g, q.slice(0, 4), true, d); for (const p of q) handle(g, p, d);
    g.font = `${11 * d}px system-ui`; g.fillStyle = '#fff'; g.fillText(`${Math.round(this.r.w)} x ${Math.round(this.r.h)}`, q[0].x + 6 * d, q[0].y + 16 * d);
  }
}
