import type { App, Tool } from '../app';
import type { PtrInfo } from '../core/types';
import type { Pt, Rect } from '../core/geom';
import { dist, inRect, normRect, ptsBounds } from '../core/geom';
import { imageData } from '../core/pixels';
import { Selection, wand, type SelOp } from '../core/selection';
import { B, O, R } from '../gpu/params';
import { setSel } from '../ops';
import { icons } from '../ui/icons';
import { polyline, selOp, snapPt } from './common';

const OPS = O('op', 'Mode', ['New', 'Add', 'Subtract', 'Intersect']), FEATHER = R('feather', 'Feather', 0, 250, 0, 1, 'px');

/** Pixels used for color matching: the whole image or only the current layer. */
export function samplePixels(app: App, all: boolean): ImageData {
  const d = app.doc!, l = d.primary;
  return imageData(all || !l ? app.comp.render(d) : app.comp.render(d, undefined, 1, [{ ...l, visible: true, clip: false, opacity: 1, blend: 'normal' }]));
}
/** Dragging inside an existing selection with "New" moves its outline. */
abstract class SelTool implements Tool {
  abstract id: string; abstract name: string; abstract icon: string; group = 'marquee'; sc?: string; params = [OPS, FEATHER]; opt?: Tool['opt']; cursor = 'crosshair';
  protected a: Pt | null = null; protected op: SelOp = 'replace'; private mv: { from: Pt; sel: Selection } | null = null;
  constructor(protected app: App) {}
  protected abstract begin(p: PtrInfo): void; protected abstract moveTo(p: PtrInfo): void; protected abstract finish(p: PtrInfo): void;
  down(p: PtrInfo) {
    const s = this.app.doc!.sel, d = this.app.doc!; this.op = selOp(this, p);
    if (this.op === 'replace' && s && inRect({ x: 0, y: 0, w: d.w, h: d.h }, p) && s.data[Math.floor(p.y) * s.w + Math.floor(p.x)] > 127 && !this.pending()) { this.mv = { from: p, sel: s }; return; }
    this.begin(p);
  }
  drag(p: PtrInfo) { if (this.mv) { this.app.doc!.sel = this.mv.sel.translate(p.x - this.mv.from.x, p.y - this.mv.from.y); this.app.redraw(); } else this.moveTo(p); }
  up(p: PtrInfo) {
    if (!this.mv) { this.finish(p); return; }
    const far = dist(p, this.mv.from) * this.app.doc!.view.scale > 3 * this.app.dpr; this.mv = null;
    if (far) this.app.commit('Move selection'); else { this.app.doc!.sel = null; this.app.commit('Deselect'); }
  }
  pending() { return false; }
  protected apply(s: Selection, label: string) { const f = this.opt!.feather; setSel(this.app, f ? s.feather(f) : s, label, this.op); }
}
class Marquee extends SelTool {
  sc = 'M'; private b: Pt | null = null;
  constructor(app: App, readonly id: string, readonly name: string, readonly icon: string, private ell: boolean) { super(app); }
  params = [OPS, FEATHER, O('style', 'Style', ['Free', 'Square ratio'])];
  begin(p: PtrInfo) { this.a = snapPt(this.app, p); this.b = this.a; }
  private rect(): Rect { const r = normRect(this.a!, this.b!); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }; }
  moveTo(p: PtrInfo) {
    let q = snapPt(this.app, p);
    // Shift/Alt act as modifiers only after the drag started without them.
    if (this.opt!.style !== 'Free' || (p.shift && this.op !== 'add' && this.op !== 'intersect')) { const k = Math.max(Math.abs(q.x - this.a!.x), Math.abs(q.y - this.a!.y)); q = { x: this.a!.x + Math.sign(q.x - this.a!.x) * k, y: this.a!.y + Math.sign(q.y - this.a!.y) * k }; }
    this.b = q; this.app.redraw();
  }
  finish() {
    const d = this.app.doc!, r = this.rect(); this.a = null;
    if (r.w < 1 || r.h < 1) { if (this.op === 'replace') setSel(this.app, null, 'Deselect'); this.app.redraw(); return; }
    this.apply(Selection.fromDraw(d.w, d.h, r, g => { g.beginPath(); if (this.ell) g.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, 7); else g.rect(r.x, r.y, r.w, r.h); g.fill(); }), this.name);
  }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    if (!this.a) return; const r = this.rect(), a = S(r), b = S({ x: r.x + r.w, y: r.y + r.h }), d = this.app.dpr;
    for (const [w, c] of [[2, 'rgba(0,0,0,.5)'], [1, '#fff']] as const) { g.lineWidth = w * d; g.strokeStyle = c; g.beginPath(); if (this.ell) g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, (b.x - a.x) / 2, (b.y - a.y) / 2, 0, 0, 7); else g.rect(a.x, a.y, b.x - a.x, b.y - a.y); g.stroke(); }
    g.font = `${11 * d}px system-ui`; g.fillStyle = '#fff'; g.shadowColor = '#000'; g.shadowBlur = 3 * d; g.fillText(`${r.w} x ${r.h}`, b.x + 8 * d, b.y + 14 * d); g.shadowBlur = 0;
  }
}
class Lasso extends SelTool {
  id = 'lasso'; name = 'Lasso'; icon = icons.lasso; group = 'lasso'; sc = 'L'; private pts: Pt[] = [];
  begin(p: PtrInfo) { this.pts = [p]; }
  moveTo(p: PtrInfo) { this.pts.push({ x: p.x, y: p.y }); this.app.redraw(); }
  finish() { const ps = this.pts; this.pts = []; if (ps.length < 3) { if (this.op === 'replace') setSel(this.app, null, 'Deselect'); return; } this.apply(poly(this.app, ps), 'Lasso'); }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) { polyline(g, this.pts.map(S), false, this.app.dpr); }
}
const poly = (app: App, ps: Pt[]) => { const d = app.doc!; return Selection.fromDraw(d.w, d.h, ptsBounds(ps), g => { g.beginPath(); ps.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); g.fill(); }); };
class PolyLasso extends SelTool {
  id = 'polylasso'; name = 'Polygonal Lasso'; icon = icons.poly; group = 'lasso'; sc = 'L'; hint = 'Click to add points. Click the first point or press Enter to close, Esc to cancel.';
  private pts: Pt[] = []; private cur: Pt | null = null;
  pending() { return this.pts.length > 0; }
  down(p: PtrInfo) {
    if (!this.pts.length) { super.down(p); return; }
    if (dist(p, this.pts[0]) * this.app.doc!.view.scale < 9 * this.app.dpr && this.pts.length > 2) return this.close();
    this.pts.push({ x: p.x, y: p.y }); this.app.redraw();
  }
  begin(p: PtrInfo) { this.pts = [{ x: p.x, y: p.y }]; this.cur = p; } moveTo() {} finish() {}
  hover(p: PtrInfo) { if (this.pts.length) { this.cur = p; this.app.redraw(); } }
  drag(p: PtrInfo) { if (this.pts.length) this.hover(p); else super.drag(p); }
  dbl() { this.close(); }
  private close() { const ps = this.pts; this.pts = []; if (ps.length > 2) this.apply(poly(this.app, ps), 'Polygonal lasso'); this.app.redraw(); }
  commit() { this.close(); } cancel() { this.pts = []; this.app.redraw(); }
  key(e: KeyboardEvent) { if (!this.pts.length) return false; if (e.key === 'Enter') this.close(); else if (e.key === 'Escape') this.cancel(); else if (e.key === 'Backspace') { this.pts.pop(); this.app.redraw(); } else return false; return true; }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) { if (this.pts.length) polyline(g, [...this.pts, this.cur ?? this.pts[0]].map(S), false, this.app.dpr); }
}
const ALL = B('all', 'Sample all layers', true);
class Wand extends SelTool {
  id = 'wand'; name = 'Magic Wand'; icon = icons.wand; group = 'wand'; sc = 'W';
  params = [OPS, R('tol', 'Tolerance', 0, 255, 32), B('contig', 'Contiguous', true), B('aa', 'Anti-alias', true), ALL, FEATHER];
  down(p: PtrInfo) { this.op = selOp(this, p); this.begin(p); } drag() {} up() {}
  begin(p: PtrInfo) { const o = this.opt!; this.apply(wand(samplePixels(this.app, o.all), p.x, p.y, o.tol, o.contig, o.aa), 'Magic wand'); }
  moveTo() {} finish() {}
}
/** Paints a selection that grows over similar colors and stops at edges. */
class QuickSelect implements Tool {
  id = 'quick'; name = 'Quick Selection'; icon = icons.quick; group = 'wand'; sc = 'W'; cursor = 'none'; opt: Tool['opt'];
  params = [O('op', 'Mode', ['Add', 'Subtract']), R('size', 'Size', 2, 500, 40, 1, 'px'), R('tol', 'Edge sensitivity', 1, 100, 40), ALL];
  private img: ImageData | null = null; private mask: Uint8Array | null = null; private base: Selection | null = null; private sub = false; private last: Pt | null = null;
  constructor(private app: App) {}
  ring() { return this.opt!.size; }
  down(p: PtrInfo) { const d = this.app.doc!; this.img = samplePixels(this.app, this.opt!.all); this.mask = new Uint8Array(d.w * d.h); this.base = d.sel; this.sub = p.alt || (this.opt!.op === 'Subtract' && !p.shift); this.last = null; this.drag(p); }
  drag(p: PtrInfo) {
    if (this.last && dist(p, this.last) < this.opt!.size / 5) return;
    this.last = { x: p.x, y: p.y };
    const img = this.img!, { width: w, height: h, data: d } = img, m = this.mask!, r = this.opt!.size / 2, lim = r * 3.5, cx = p.x, cy = p.y;
    let n = 0; const mean = [0, 0, 0], sq = [0, 0, 0], st: number[] = [], R0 = Math.max(1, r * .6);
    for (let y = Math.max(0, Math.floor(cy - R0)); y < Math.min(h, cy + R0); y++) for (let x = Math.max(0, Math.floor(cx - R0)); x < Math.min(w, cx + R0); x++) {
      if ((x + .5 - cx) ** 2 + (y + .5 - cy) ** 2 > R0 * R0) continue;
      const o = y * w + x, i = o * 4; n++; for (let k = 0; k < 3; k++) { mean[k] += d[i + k]; sq[k] += d[i + k] ** 2; } m[o] = 255; st.push(o);
    }
    if (!n) return;
    const sens = this.opt!.tol / 100, tol = [0, 1, 2].map(k => { mean[k] /= n; return 14 + (1 - sens) * 50 + 2.2 * Math.sqrt(Math.max(0, sq[k] / n - mean[k] ** 2)); }), step = 70 * (1.15 - sens);
    while (st.length) {
      const o = st.pop()!, x = o % w, y = (o / w) | 0, i = o * 4;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const q = ny * w + nx; if (m[q] || (nx - cx) ** 2 + (ny - cy) ** 2 > lim * lim) continue;
        const j = q * 4; let ok = Math.abs(d[j] - d[i]) + Math.abs(d[j + 1] - d[i + 1]) + Math.abs(d[j + 2] - d[i + 2]) < step;
        for (let k = 0; k < 3 && ok; k++) ok = Math.abs(d[j + k] - mean[k]) < tol[k];
        if (ok) { m[q] = 255; st.push(q); }
      }
    }
    this.show(false);
  }
  private show(final: boolean) {
    const doc = this.app.doc!; let s = new Selection(doc.w, doc.h, new Uint8Array(this.mask!));
    if (final) s = s.smooth(1.5);
    doc.sel = this.base ? this.base.combine(s, this.sub ? 'subtract' : 'add') : this.sub ? null : s; this.app.redraw();
  }
  up() { this.show(true); this.img = this.mask = null; const d = this.app.doc!; if (d.sel && !d.sel.bounds) d.sel = null; this.app.commit('Quick selection'); }
}
export const selectTools = (app: App): Tool[] => [
  new Marquee(app, 'marquee', 'Rectangular Marquee', icons.marquee, false), new Marquee(app, 'ellmarquee', 'Elliptical Marquee', icons.ellmarquee, true),
  new Lasso(app), new PolyLasso(app), new QuickSelect(app), new Wand(app),
];
