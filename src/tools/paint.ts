import type { App, Tool } from '../app';
import type { FillProps, PtrInfo } from '../core/types';
import type { Pt } from '../core/geom';
import { hex, type RGB } from '../core/color';
import { imageData } from '../core/pixels';
import { gradientStyle } from '../core/raster';
import { wand } from '../core/selection';
import { Stroke, type BrushOpts, type StrokeMode } from '../core/stroke';
import { B, O, R, type ParamDef } from '../gpu/params';
import { fillColor, paintFill, paintable } from '../ops';
import { icons } from '../ui/icons';
import { handle, polyline } from './common';
import { samplePixels } from './select';

const SIZE = R('size', 'Size', 1, 1000, 30, 1, 'px'), HARD = R('hardness', 'Hardness', 0, 100, 80, 1, '%'), OP = R('opacity', 'Opacity', 1, 100, 100, 1, '%'), FLOW = R('flow', 'Flow', 1, 100, 100, 1, '%');
const SMOOTH = R('smoothing', 'Smoothing', 0, 100, 10, 1, '%'), SYM = O('symmetry', 'Symmetry', ['Off', 'Vertical', 'Horizontal', 'Both']);
const DYN: ParamDef[] = [R('spacing', 'Spacing', 1, 200, 12, 1, '%'), R('roundness', 'Roundness', 5, 100, 100, 1, '%'), R('angle', 'Angle', -180, 180, 0, 1, '°'), R('scatter', 'Scatter', 0, 200, 0, 1, '%'), R('jitter', 'Size jitter', 0, 100, 0, 1, '%'), B('pressureSize', 'Pressure controls size', true), B('pressureOpacity', 'Pressure controls flow'), SYM];
/** Params shown in the brush popover instead of the option bar. */
export const DYNAMICS = new Set(DYN.map(d => d.key));
export const brushTip: { tip: BrushOpts['tip'] } = { tip: null };

class PaintTool implements Tool {
  cursor = 'none'; opt: Tool['opt']; hint?: string;
  private st: Stroke | null = null; private src: ImageData | null = null; private anchor: Pt | null = null; private off: Pt | null = null; private last: Pt | null = null; private waiting = false;
  constructor(private app: App, readonly id: string, readonly name: string, readonly icon: string, readonly group: string, readonly sc: string | undefined, readonly mode: StrokeMode, readonly params: ParamDef[], private variant?: string) {
    if (mode === 'clone' || mode === 'heal') this.hint = 'Alt-click to set the source point, then paint.';
    if (mode === 'spot') this.hint = 'Paint over a blemish or object; it is replaced with matching surroundings.';
  }
  ring() { return this.opt!.size; }
  pending() { return !!this.st; }
  down(p: PtrInfo) {
    const { app, mode } = this, o = this.opt!; if (this.waiting || this.st) return;
    if (p.alt && (mode === 'clone' || mode === 'heal')) { this.anchor = { x: Math.floor(p.x), y: Math.floor(p.y) }; this.off = null; app.redraw(); return; }
    if (p.alt && (mode === 'brush' || mode === 'pencil')) { pick(app, p, 1, true); return; }
    const l = paintable(app); if (!l) return;
    if ((mode === 'heal' || mode === 'spot') && app.doc!.onMask) return app.toast('Healing works on pixels, not masks');
    if (mode === 'clone' || mode === 'heal') {
      if (!this.anchor) return app.toast('Alt-click to set a source point first');
      if (!this.off || !o.aligned) this.off = { x: this.anchor.x - Math.floor(p.x), y: this.anchor.y - Math.floor(p.y) };
      this.src = app.doc!.onMask ? imageData(app.comp.render(app.doc!)) : samplePixels(app, o.all);
    }
    const q = mode === 'eraser' && app.doc!.onMask && l.mask ? 'brush' : mode, v = this.variant ?? 'variant';
    this.st = new Stroke({ touch: (c, r) => app.comp.g.touch(c, r), invalidate: app.invalidate, inpaint: (a, b, c, d) => app.inpaint(a, b, c, d) }, app.doc!, l, q, {
      size: o.size, hardness: o.hardness ?? 100, opacity: o.opacity ?? 100, flow: o.flow ?? 100, spacing: o.spacing ?? 12, smoothing: o.smoothing ?? 0, roundness: o.roundness ?? 100, angle: o.angle ?? 0, scatter: o.scatter ?? 0, jitter: o.jitter ?? 0,
      pressureSize: o.pressureSize ?? true, pressureOpacity: o.pressureOpacity ?? false, symmetry: o.symmetry ?? 'Off', variant: o[v] ?? '', color: q !== mode ? app.bg : app.fg, tip: mode === 'brush' || mode === 'eraser' ? brushTip.tip : null, source: this.src, off: this.off ?? { x: 0, y: 0 },
    });
    // Shift-click joins with a straight line from the previous stroke.
    if (p.shift && this.last) { this.st.move({ ...p, ...this.last }); }
    this.st.move(p);
  }
  drag(p: PtrInfo) { this.st?.move(p); }
  async up(p: PtrInfo) {
    const s = this.st; if (!s) return; this.last = { x: p.x, y: p.y };
    if (this.mode === 'spot') { this.waiting = true; await this.app.busy('Healing', () => s.end(this.name)); this.waiting = false; } else await s.end(this.name);
    this.st = null; this.src = null; this.app.changed();
  }
  cancel() { this.st?.cancel(); this.st = null; }
  commit() { if (this.st && !this.waiting) { void this.st.end(this.name); this.st = null; this.app.changed(); } }
  draw(g: CanvasRenderingContext2D, S: (p: Pt) => Pt) {
    if (this.mode !== 'clone' && this.mode !== 'heal' || !this.anchor) return;
    const q = this.off && this.app.pointer ? { x: this.app.pointer.x + this.off.x, y: this.app.pointer.y + this.off.y } : this.anchor, p = S(q), d = this.app.dpr, r = 7 * d;
    polyline(g, [{ x: p.x - r, y: p.y }, { x: p.x + r, y: p.y }], false, d); polyline(g, [{ x: p.x, y: p.y - r }, { x: p.x, y: p.y + r }], false, d);
  }
}

/** Sample a color from the composite. */
export function pick(app: App, p: Pt, size: number, fg: boolean) {
  const d = app.doc!; if (p.x < 0 || p.y < 0 || p.x >= d.w || p.y >= d.h) return;
  const h = (size - 1) / 2, px = imageData(app.comp.render(d, { x: Math.floor(p.x) - h, y: Math.floor(p.y) - h, w: size, h: size })).data; let n = 0; const c: RGB = [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) { const a = px[i + 3]; n += a; for (let k = 0; k < 3; k++) c[k] += px[i + k] * a; }
  if (n) app.setColor(fg ? 'fg' : 'bg', hex(c.map(v => v / n) as RGB));
}
const eyedropper = (app: App): Tool => {
  const t: Tool = { id: 'eyedropper', name: 'Eyedropper', icon: icons.eyedropper, group: 'eyedropper', sc: 'I', cursor: 'crosshair', hint: 'Click to pick the foreground color, Alt-click for background.',
    params: [O('size', 'Sample', ['1 px', '3 x 3', '5 x 5', '11 x 11'])],
    down(p) { pick(app, p, parseInt(t.opt!.size), !p.alt); }, drag(p) { pick(app, p, parseInt(t.opt!.size), !p.alt); } };
  return t;
};
export function gradientStops(app: App, o: { src: string; stops: FillProps['stops'] }): FillProps['stops'] {
  return o.src === 'Custom' ? o.stops : [{ pos: 0, color: app.fg, alpha: 1 }, o.src === 'Foreground to transparent' ? { pos: 1, color: app.fg, alpha: 0 } : { pos: 1, color: app.bg, alpha: 1 }];
}
const gradient = (app: App): Tool => {
  let a: Pt | null = null, b: Pt | null = null;
  const end = (p: PtrInfo): Pt => { if (!p.shift || !a) return p; const t = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / (Math.PI / 4)) * Math.PI / 4, l = Math.hypot(p.x - a.x, p.y - a.y); return { x: a.x + Math.cos(t) * l, y: a.y + Math.sin(t) * l }; };
  const t: Tool = { id: 'gradient', name: 'Gradient', icon: icons.gradient, group: 'fill', sc: 'G', cursor: 'crosshair', hint: 'Drag to draw a gradient. Shift constrains to 45° steps.',
    params: [O('style', 'Style', ['linear', 'radial', 'angle', 'reflected']), O('src', 'Colors', ['Foreground to background', 'Foreground to transparent', 'Custom']), { key: 'stops', label: 'Stops', type: 'gradient', def: [{ pos: 0, color: '#3a1c71', alpha: 1 }, { pos: .5, color: '#d76d77', alpha: 1 }, { pos: 1, color: '#ffaf7b', alpha: 1 }] }, OP, B('rev', 'Reverse')],
    down(p) { if (paintable(app)) { a = b = { x: p.x, y: p.y }; } }, drag(p) { if (a) { b = end(p); app.redraw(); } },
    up() {
      const A = a, E = b, o = t.opt!; a = b = null; if (!A || !E || Math.hypot(A.x - E.x, A.y - E.y) < 1) return app.redraw();
      let stops = gradientStops(app, o as never); if (o.rev) stops = stops.map(s => ({ ...s, pos: 1 - s.pos }));
      paintFill(app, 'Gradient', (g, w, h) => { g.fillStyle = gradientStyle(g, { stops, style: o.style }, A.x, A.y, E.x, E.y); g.fillRect(0, 0, w, h); }, o.opacity / 100);
    },
    cancel() { a = b = null; }, pending: () => !!a,
    draw(g, S) { if (a && b) { polyline(g, [S(a), S(b)], false, app.dpr); handle(g, S(a), app.dpr, app.fg, true); handle(g, S(b), app.dpr, app.bg, true); } } };
  return t;
};
const bucket = (app: App): Tool => {
  const t: Tool = { id: 'bucket', name: 'Paint Bucket', icon: icons.bucket, group: 'fill', sc: 'G', cursor: 'crosshair',
    params: [R('tol', 'Tolerance', 0, 255, 32), B('contig', 'Contiguous', true), B('all', 'Sample all layers'), OP],
    down(p) {
      const d = app.doc!, o = t.opt!; if (!paintable(app)) return;
      const old = d.sel, s = wand(samplePixels(app, o.all), p.x, p.y, o.tol, o.contig); d.sel = old ? s.combine(old, 'intersect') : s;
      if (!d.sel.bounds) { d.sel = old; return; }
      fillColor(app, p.alt ? app.bg : app.fg, o.opacity / 100); d.sel = old; d.history[d.index].snap.sel = old; app.changed();
    } };
  return t;
};

export const paintTools = (app: App): Tool[] => {
  const P = (id: string, name: string, icon: string, group: string, sc: string | undefined, mode: StrokeMode, ps: ParamDef[], v?: string) => new PaintTool(app, id, name, icon, group, sc, mode, ps, v);
  const STR = R('opacity', 'Strength', 1, 100, 50, 1, '%'), SOFT = { ...HARD, def: 0 }, ALIGN = B('aligned', 'Aligned', true), ALL = B('all', 'Sample all layers'), RANGE = O('range', 'Range', ['Midtones', 'Shadows', 'Highlights']);
  return [
    eyedropper(app),
    P('spot', 'Spot Healing / Remove', icons.spot, 'heal', 'J', 'spot', [SIZE, { ...HARD, def: 90 }]), P('heal', 'Healing Brush', icons.heal, 'heal', 'J', 'heal', [SIZE, HARD, ALIGN, ALL]),
    P('brush', 'Brush', icons.brush, 'brush', 'B', 'brush', [SIZE, HARD, OP, FLOW, SMOOTH, ...DYN]), P('pencil', 'Pencil', icons.pencil, 'brush', 'B', 'pencil', [{ ...SIZE, def: 1 }, OP, SYM]),
    P('clone', 'Clone Stamp', icons.clone, 'clone', 'S', 'clone', [SIZE, { ...HARD, def: 40 }, OP, FLOW, ALIGN, { ...ALL, def: true }]),
    P('eraser', 'Eraser', icons.eraser, 'eraser', 'E', 'eraser', [SIZE, HARD, OP, FLOW, SMOOTH, ...DYN]),
    gradient(app), bucket(app),
    P('blur', 'Blur', icons.blur, 'focus', 'R', 'blur', [SIZE, SOFT, STR]), P('sharpen', 'Sharpen', icons.sharpen, 'focus', 'R', 'sharpen', [SIZE, SOFT, { ...STR, def: 25 }]), P('smudge', 'Smudge', icons.smudge, 'focus', 'R', 'smudge', [SIZE, { ...SOFT, def: 40 }, { ...STR, def: 70 }]),
    P('liquify', 'Liquify', icons.liquify, 'focus', 'R', 'liquify', [{ ...SIZE, def: 150 }, O('mode', 'Mode', ['Push', 'Bloat', 'Pucker', 'Twirl left', 'Twirl right']), { ...STR, def: 80 }], 'mode'),
    P('dodge', 'Dodge', icons.dodge, 'tone', 'O', 'dodge', [{ ...SIZE, def: 80 }, SOFT, RANGE, { ...STR, label: 'Exposure', def: 30 }], 'range'), P('burn', 'Burn', icons.burn, 'tone', 'O', 'burn', [{ ...SIZE, def: 80 }, SOFT, RANGE, { ...STR, label: 'Exposure', def: 30 }], 'range'),
    P('sponge', 'Sponge', icons.sponge, 'tone', 'O', 'sponge', [{ ...SIZE, def: 80 }, SOFT, O('mode', 'Mode', ['Saturate', 'Desaturate']), STR], 'mode'),
  ];
};
