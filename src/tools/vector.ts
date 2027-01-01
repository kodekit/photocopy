import type { App, Tool } from '../app';
import type { Layer, PathPt, PtrInfo, ShapeProps, SubPath } from '../core/types';
import type { Mat3, Pt } from '../core/geom';
import { IDENT, apply, dist, mul, normRect, translate } from '../core/geom';
import { newLayer } from '../core/doc';
import { mapPaths, pathBounds, shapePaths, textFrame, toPath2D, layoutText, cssFont } from '../core/raster';
import { Selection } from '../core/selection';
import { B, C, O, R, type ParamDef } from '../gpu/params';
import { setSel, shapeDefaults, textDefaults } from '../ops';
import { icons } from '../ui/icons';
import { handle, hitLayer, polyline, snapPt } from './common';

// ---- text ----
export const TEXT_PARAMS: ParamDef[] = [
  { key: 'font', label: 'Font', type: 'font', def: 'sans-serif' }, R('size', 'Size', 1, 1000, 48, 1, 'px'), O('weight', 'Weight', ['100', '200', '300', '400', '500', '600', '700', '800', '900'], '400'), B('italic', 'Italic'), B('underline', 'Underline'),
  O('align', 'Align', ['left', 'center', 'right']), C('color', 'Color', '#000000'), R('leading', 'Line height', .5, 3, 1.2, .01), R('tracking', 'Tracking', -200, 1000, 0, 1),
];
export class TextTool implements Tool {
  id = 'text'; name = 'Text'; icon = icons.text; group = 'text'; sc = 'T'; cursor = 'text'; opt: Tool['opt'];
  hint = 'Click for a line of text, drag for a text box. Click text to edit. Ctrl/Cmd+Enter finishes.';
  params = TEXT_PARAMS.filter(p => p.key !== 'color');
  private l: Layer | null = null; private isNew = false; private ta: HTMLTextAreaElement | null = null; private a: Pt | null = null; private b: Pt | null = null; private before = '';
  constructor(private app: App) { app.on('view', () => this.place()); }
  get editing() { return this.l; }
  pending() { return !!this.l; }
  down(p: PtrInfo) { if (this.l) { const h = hitLayer(this.app, p); const same = h === this.l; this.commit(); if (same) return; } const h = hitLayer(this.app, p); if (h?.kind === 'text') { this.edit(h); return; } this.a = { x: p.x, y: p.y }; this.b = this.a; }
  drag(p: PtrInfo) { if (this.a) { this.b = p; this.app.redraw(); } }
  up() {
    if (!this.a) return; const r = normRect(this.a, this.b!), big = r.w * this.app.doc!.view.scale > 12 * this.app.dpr, o = this.opt!, a = this.a; this.a = null;
    const t = { ...textDefaults(this.app), font: o.font, size: o.size, weight: +o.weight, italic: o.italic, underline: o.underline, align: o.align, leading: o.leading, tracking: o.tracking };
    if (big) { t.box = Math.round(r.w); t.m = translate(Math.round(r.x), Math.round(r.y)); } else t.m = translate(Math.round(a.x), Math.round(a.y - t.size * t.leading * .6));
    const l = newLayer('text', 'Text', { text: t }); this.app.rasterize(l); this.app.doc!.insertAbove(l); this.isNew = true; this.start(l);
  }
  edit(l: Layer) { if (l.locked) return this.app.toast('This layer is locked'); this.app.doc!.active = [l.id]; this.isNew = false; this.start(l); }
  private start(l: Layer) {
    this.l = l; this.before = l.text!.text;
    const ta = this.ta = document.createElement('textarea'); ta.className = 'textedit'; ta.value = l.text!.text; ta.spellcheck = false; ta.setAttribute('aria-label', 'Layer text');
    ta.oninput = () => { l.text = { ...l.text!, text: ta.value }; this.refresh(); };
    ta.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') this.cancel(); else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.commit(); } };
    this.app.view.parentElement!.append(ta); this.place(); this.app.changed();
    ta.focus(); ta.select();
    // A pointerdown that opened the editor takes focus back once it finishes.
    requestAnimationFrame(() => { if (document.activeElement !== ta) { ta.focus(); ta.select(); } });
  }
  /** Re-render after the text or its style changed. */
  refresh() { if (!this.l) return; this.app.rasterize(this.l); this.place(); this.app.invalidate(); }
  /** Keep the (invisible) textarea aligned with the rendered text so the caret lines up. */
  private place() {
    const l = this.l, ta = this.ta; if (!l?.text || !ta || !this.app.doc) return;
    const t = l.text, f = textFrame(t), v = this.app.doc.view, k = 1 / this.app.dpr, m = mul([v.scale * k, 0, v.tx * k, 0, v.scale * k, v.ty * k, 0, 0, 1], t.m), pad = t.box ? 0 : t.size;
    const x = f.x - (t.align === 'left' ? 0 : t.align === 'center' ? pad / 2 : pad);
    Object.assign(ta.style, { font: cssFont(t), lineHeight: `${t.size * t.leading}px`, letterSpacing: `${t.tracking / 1000 * t.size}px`, textAlign: t.align, width: `${f.w + pad}px`, height: `${Math.max(1, layoutText(t).lines.length + 1) * t.size * t.leading}px`, whiteSpace: t.box ? 'pre-wrap' : 'pre', caretColor: t.color, transform: `matrix(${m[0]},${m[3]},${m[1]},${m[4]},${m[2]},${m[5]}) translate(${x}px,${f.y}px)` });
  }
  commit() {
    const l = this.l; if (!l) return; this.l = null; this.ta?.remove(); this.ta = null;
    const d = this.app.doc!, s = l.text!.text;
    if (!s.trim()) { d.remove(l.id); if (this.isNew) { d.revert(); this.app.changed(); } else this.app.commit('Delete text'); return; }
    l.name = l.name === 'Text' || l.name === this.before.trim().slice(0, 30) ? s.trim().replace(/\s+/g, ' ').slice(0, 30) : l.name;
    if (this.isNew || s !== this.before || this.restyled) this.app.commit(this.isNew ? 'Add text' : 'Edit text'); this.restyled = false;
  }
  restyled = false;
  cancel() { if (!this.l) return; this.l = null; this.ta?.remove(); this.ta = null; this.app.doc!.revert(); this.app.changed(); }
  key(e: KeyboardEvent) { if (this.l && e.key === 'Escape') { this.cancel(); return true; } return false; }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    if (this.a && this.b) { const r = normRect(this.a, this.b); polyline(g, [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => S({ x: r.x + r.w * x, y: r.y + r.h * y })), true, this.app.dpr); }
    const t = this.l?.text; if (t) { const f = textFrame(t); g.strokeStyle = '#2f7df6'; g.lineWidth = this.app.dpr; g.beginPath(); [[0, 0], [1, 0], [1, 1], [0, 1]].forEach(([x, y], i) => { const p = S(apply(t.m, f.x + f.w * x, f.y + f.h * y)); i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }); g.closePath(); g.stroke(); }
  }
}

// ---- shapes ----
const STYLE: ParamDef[] = [B('useFill', 'Fill', true), B('useStroke', 'Stroke'), C('stroke', 'Stroke color', '#000000'), R('strokeWidth', 'Width', 1, 200, 4, 1, 'px')];
class ShapeTool implements Tool {
  group = 'shape'; sc = 'U'; cursor = 'crosshair'; opt: Tool['opt']; hint = 'Drag to draw. Shift keeps proportions, Alt draws from the center.';
  private a: Pt | null = null; private s: ShapeProps | null = null;
  constructor(private app: App, readonly id: string, readonly name: string, readonly icon: string, private type: ShapeProps['type'], readonly params: ParamDef[]) {}
  down(p: PtrInfo) { this.a = snapPt(this.app, p); this.s = null; }
  drag(p: PtrInfo) {
    if (!this.a) return; let q = snapPt(this.app, p), a = this.a; const o = this.opt!;
    const base: ShapeProps = { ...shapeDefaults(this.app), type: this.type, radius: o.radius ?? 0, sides: o.sides ?? 5, inner: o.inner ?? 50, fill: this.type === 'line' || !o.useFill ? null : this.app.fg, stroke: this.type === 'line' ? this.app.fg : o.useStroke ? o.stroke : null, strokeWidth: o.strokeWidth };
    if (this.type === 'line') { if (p.shift) { const t = Math.round(Math.atan2(q.y - a.y, q.x - a.x) / (Math.PI / 4)) * Math.PI / 4, l = dist(a, q); q = { x: a.x + Math.cos(t) * l, y: a.y + Math.sin(t) * l }; } this.s = { ...base, w: q.x - a.x, h: q.y - a.y, m: translate(a.x, a.y) }; }
    else { if (p.shift) { const k = Math.max(Math.abs(q.x - a.x), Math.abs(q.y - a.y)); q = { x: a.x + (Math.sign(q.x - a.x) || 1) * k, y: a.y + (Math.sign(q.y - a.y) || 1) * k }; } if (p.alt) a = { x: 2 * a.x - q.x, y: 2 * a.y - q.y }; const r = normRect(a, q); this.s = { ...base, w: Math.round(r.w), h: Math.round(r.h), m: translate(Math.round(r.x), Math.round(r.y)) }; }
    this.app.redraw();
  }
  up() { const s = this.s; this.a = this.s = null; if (!s || (Math.abs(s.w) < 1 && Math.abs(s.h) < 1) || (this.type !== 'line' && (s.w < 1 || s.h < 1))) return this.app.redraw(); addShape(this.app, s, this.name); }
  cancel() { this.a = this.s = null; this.app.redraw(); } pending() { return !!this.a; }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) { if (this.s) drawPaths(g, mapPaths(shapePaths(this.s), this.s.m), S, this.app.dpr); }
}
export function addShape(app: App, s: ShapeProps, name: string) { const l = newLayer('shape', name, { shape: s }); app.rasterize(l); app.doc!.insertAbove(l); app.commit(name); }
function drawPaths(g: CanvasRenderingContext2D, ps: SubPath[], S: (p: Pt) => Pt, dpr: number) {
  const o = S({ x: 0, y: 0 }), k = S({ x: 1, y: 0 }).x - o.x, p = toPath2D(mapPaths(ps, [k, 0, o.x, 0, k, o.y, 0, 0, 1]));
  g.lineWidth = dpr * 2.5; g.strokeStyle = 'rgba(0,0,0,.4)'; g.stroke(p); g.lineWidth = dpr; g.strokeStyle = '#6cb0ff'; g.stroke(p);
}
/** Combined outline of a shape layer as a selection. */
export function shapeToSelection(app: App, l: Layer) {
  const d = app.doc!, ps = mapPaths(shapePaths(l.shape!), l.shape!.m);
  setSel(app, Selection.fromDraw(d.w, d.h, pathBounds(ps), g => g.fill(toPath2D(ps), 'evenodd')), 'Path to selection');
}

// ---- pen ----
const pt = (p: Pt): PathPt => ({ x: p.x, y: p.y, ix: p.x, iy: p.y, ox: p.x, oy: p.y });
class PenTool implements Tool {
  id = 'pen'; name = 'Pen'; icon = icons.pen; group = 'pen'; sc = 'P'; cursor = 'crosshair'; opt: Tool['opt']; params = [O('out', 'Create', ['Shape', 'Selection']), ...STYLE];
  hint = 'Click for corners, drag for curves. Click the first point to close, Enter to finish open, Backspace removes the last point.';
  private pts: PathPt[] = []; private cur: Pt | null = null; private dragging = false; private closing = false;
  constructor(private app: App) {}
  pending() { return this.pts.length > 0; }
  down(p: PtrInfo) {
    const q = snapPt(this.app, p);
    if (this.pts.length > 1 && dist(p, this.pts[0]) * this.app.doc!.view.scale < 9 * this.app.dpr) this.closing = true; else this.pts.push(pt(q));
    this.dragging = true; this.app.redraw();
  }
  drag(p: PtrInfo) { const a = this.closing ? this.pts[0] : this.pts[this.pts.length - 1]; if (!a) return; if (dist(p, a) * this.app.doc!.view.scale > 3 * this.app.dpr) { a.ix = 2 * a.x - p.x; a.iy = 2 * a.y - p.y; if (!this.closing) { a.ox = p.x; a.oy = p.y; } } this.app.redraw(); }
  up() { this.dragging = false; if (this.closing) this.finish(true); }
  hover(p: PtrInfo) { this.cur = { x: p.x, y: p.y }; if (this.pts.length) this.app.redraw(); }
  private finish(closed: boolean) {
    const ps = this.pts; this.pts = []; this.closing = false; if (ps.length < 2) return this.app.redraw(); const o = this.opt!, paths = [{ pts: ps, closed }], d = this.app.doc!;
    if (o.out === 'Selection') return setSel(this.app, Selection.fromDraw(d.w, d.h, pathBounds(paths), g => g.fill(toPath2D(paths))), 'Path to selection');
    addShape(this.app, { ...shapeDefaults(this.app), type: 'path', paths, fill: o.useFill && closed ? this.app.fg : null, stroke: o.useStroke || !closed || !o.useFill ? (o.useStroke ? o.stroke : this.app.fg) : null, strokeWidth: o.strokeWidth }, 'Path');
  }
  commit() { if (this.pts.length) this.finish(false); } cancel() { this.pts = []; this.closing = false; this.app.redraw(); }
  key(e: KeyboardEvent) { if (!this.pts.length) return false; if (e.key === 'Enter') this.finish(false); else if (e.key === 'Escape') this.cancel(); else if (e.key === 'Backspace') { this.pts.pop(); this.app.redraw(); } else return false; return true; }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    if (!this.pts.length) return; const d = this.app.dpr;
    drawPaths(g, [{ pts: this.cur && !this.dragging ? [...this.pts, pt(this.cur)] : this.pts, closed: this.closing }], S, d);
    this.pts.forEach((p, i) => { if (i === this.pts.length - 1) for (const [x, y] of [[p.ix, p.iy], [p.ox, p.oy]]) if (x !== p.x || y !== p.y) { polyline(g, [S(p), S({ x, y })], false, d); handle(g, S({ x, y }), d, '#6cb0ff', true); } handle(g, S(p), d, i === 0 ? '#ffd24a' : '#fff'); });
  }
}
/** Edit anchors and handles of a shape layer. */
class DirectTool implements Tool {
  id = 'direct'; name = 'Edit Path'; icon = icons.direct; group = 'pen'; sc = 'P'; cursor = 'default'; opt: Tool['opt'];
  hint = 'Drag points and handles. Click the outline to add a point, double-click a point to toggle smooth, Delete removes it.';
  private sel: [number, number] | null = null; private act: { k: 'p' | 'i' | 'o'; s: number; i: number } | null = null; private ps: SubPath[] | null = null; private changed = false;
  constructor(private app: App) {}
  private layer() { const l = this.app.doc?.primary; return l?.shape ? l : null; }
  private paths(l: Layer) { return mapPaths(shapePaths(l.shape!), l.shape!.m); }
  private set(l: Layer, ps: SubPath[]) { l.shape = { ...l.shape!, type: 'path', paths: ps, m: IDENT as Mat3 }; this.app.rasterize(l); this.app.invalidate(); }
  down(p: PtrInfo) {
    let l = this.layer(); const tol = 8 * this.app.dpr / this.app.doc!.view.scale;
    if (l) {
      const ps = this.ps = this.paths(l); this.act = null; this.changed = false;
      if (this.sel) { const a = ps[this.sel[0]]?.pts[this.sel[1]]; if (a) for (const k of ['o', 'i'] as const) { const h = { x: a[`${k}x`], y: a[`${k}y`] }; if (dist(h, a) > tol / 4 && dist(h, p) < tol) { this.act = { k, s: this.sel[0], i: this.sel[1] }; return; } } }
      for (let s = 0; s < ps.length; s++) for (let i = 0; i < ps[s].pts.length; i++) if (dist(ps[s].pts[i], p) < tol) { this.act = { k: 'p', s, i }; this.sel = [s, i]; this.app.redraw(); return; }
      for (let s = 0; s < ps.length; s++) { const q = ps[s].pts, n = q.length; for (let i = 0; i < n - (ps[s].closed ? 0 : 1); i++) { const a = q[i], b = q[(i + 1) % n]; for (let t = .04; t < 1; t += .04) { const c = bez(a, b, t); if (dist(c.p, p) < tol) { q.splice(i, 1, { ...a, ox: c.l.x, oy: c.l.y }); q.splice(i + 1, 0, { x: c.p.x, y: c.p.y, ix: c.a.x, iy: c.a.y, ox: c.b.x, oy: c.b.y }); const z = (i + 2) % q.length; q[z] = { ...q[z], ix: c.r.x, iy: c.r.y }; this.set(l, ps); this.sel = [s, i + 1]; this.act = { k: 'p', s, i: i + 1 }; this.changed = true; return; } } } }
    }
    const h = hitLayer(this.app, p); if (h?.shape && h !== l) { l = h; this.app.doc!.active = [h.id]; this.app.changed(); } this.sel = null; this.ps = null; this.app.redraw();
  }
  drag(p: PtrInfo) {
    const l = this.layer(), a = this.act; if (!l || !a || !this.ps) return; const q = this.ps[a.s].pts[a.i];
    if (a.k === 'p') { const t = snapPt(this.app, p), dx = t.x - q.x, dy = t.y - q.y; for (const k of ['', 'i', 'o'] as const) { (q as never as Record<string, number>)[k + 'x'] += dx; (q as never as Record<string, number>)[k + 'y'] += dy; } }
    else { const o = a.k === 'i' ? 'o' : 'i', len = Math.hypot(q[`${o}x`] - q.x, q[`${o}y`] - q.y), smooth = !p.alt && len > .01; q[`${a.k}x`] = p.x; q[`${a.k}y`] = p.y; if (smooth) { const d = dist(p, q) || 1; q[`${o}x`] = q.x - (p.x - q.x) / d * len; q[`${o}y`] = q.y - (p.y - q.y) / d * len; } }
    this.changed = true; this.set(l, this.ps);
  }
  up() { if (this.changed) this.app.commit('Edit path'); this.act = null; this.changed = false; }
  dbl(p: PtrInfo) {
    const l = this.layer(); if (!l || !this.sel) return; const ps = this.paths(l), s = ps[this.sel[0]], i = this.sel[1], a = s?.pts[i]; if (!a || dist(a, p) * this.app.doc!.view.scale > 10 * this.app.dpr) return;
    if (a.ox !== a.x || a.oy !== a.y || a.ix !== a.x || a.iy !== a.y) s.pts[i] = pt(a); else { const n = s.pts.length, b = s.pts[(i + n - 1) % n], c = s.pts[(i + 1) % n], dx = (c.x - b.x) / 6, dy = (c.y - b.y) / 6; s.pts[i] = { ...a, ix: a.x - dx, iy: a.y - dy, ox: a.x + dx, oy: a.y + dy }; }
    this.set(l, ps); this.app.commit('Convert point');
  }
  key(e: KeyboardEvent) { const l = this.layer(); if (!l || !this.sel || (e.key !== 'Delete' && e.key !== 'Backspace')) return false; const ps = this.paths(l); ps[this.sel[0]]?.pts.splice(this.sel[1], 1); const left = ps.filter(s => s.pts.length > 1); this.sel = null; if (!left.length) return false; this.set(l, left); this.app.commit('Delete point'); return true; }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    const l = this.layer(); if (!l) return; const ps = this.paths(l), d = this.app.dpr; drawPaths(g, ps, S, d);
    ps.forEach((s, si) => s.pts.forEach((p, i) => { const on = this.sel?.[0] === si && this.sel[1] === i; if (on) for (const [x, y] of [[p.ix, p.iy], [p.ox, p.oy]]) if (x !== p.x || y !== p.y) { polyline(g, [S(p), S({ x, y })], false, d); handle(g, S({ x, y }), d, '#6cb0ff', true); } handle(g, S(p), d, on ? '#2f7df6' : '#fff'); }));
  }
}
function bez(a: PathPt, b: PathPt, t: number) {
  const L = (p: Pt, q: Pt): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }), o = { x: a.ox, y: a.oy }, i = { x: b.ix, y: b.iy }, l = L(a, o), m = L(o, i), r = L(i, b), A = L(l, m), B2 = L(m, r);
  return { l, r, a: A, b: B2, p: L(A, B2) };
}
export const vectorTools = (app: App): Tool[] => [
  new PenTool(app), new DirectTool(app), new TextTool(app),
  new ShapeTool(app, 'rect', 'Rectangle', icons.rect, 'rect', [...STYLE, R('radius', 'Corner radius', 0, 500, 0, 1, 'px')]), new ShapeTool(app, 'ellipse', 'Ellipse', icons.ellipse, 'ellipse', STYLE),
  new ShapeTool(app, 'polygon', 'Polygon', icons.polygon, 'polygon', [...STYLE, R('sides', 'Sides', 3, 50, 6)]), new ShapeTool(app, 'star', 'Star', icons.star, 'star', [...STYLE, R('sides', 'Points', 3, 50, 5), R('inner', 'Inner radius', 5, 95, 45, 1, '%')]),
  new ShapeTool(app, 'line', 'Line', icons.line, 'line', [R('strokeWidth', 'Width', 1, 200, 4, 1, 'px')]),
];
