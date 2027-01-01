import type { App, Tool } from '../app';
import type { Layer, PtrInfo } from '../core/types';
import type { Mat3, Pt, Rect } from '../core/geom';
import { intersect, union } from '../core/geom';
import { canvasRect, ctx2d, recanvas, trim } from '../core/pixels';
import { Selection, type SelOp } from '../core/selection';
import { newLayer } from '../core/doc';
import { bounds, cutout, leaves, selCanvas, transformLayer } from '../ops';

export const withXf = (ls: Layer[], m: Mat3 | null) => { for (const l of ls) { l.xf = m; if (l.children) withXf(l.children, m); } };

/** Selected pixels lifted onto a temporary layer while they are moved or transformed. */
export class Floating {
  readonly layer: Layer; readonly rect: Rect;
  private old: { canvas: HTMLCanvasElement; x: number; y: number };
  constructor(private app: App, private l: Layer) {
    const d = app.doc!, s = d.sel!;
    this.old = { canvas: l.canvas!, x: l.x, y: l.y };
    const f = trim(cutout(l.canvas!, l.x, l.y, s, true), l.x, l.y);
    this.layer = newLayer('raster', 'Floating', { ...f, opacity: l.opacity, blend: l.blend, clip: l.clip });
    this.rect = canvasRect(f.canvas, f.x, f.y);
    l.canvas = cutout(l.canvas!, l.x, l.y, s, false);
    const sib = d.siblings(l.id)!; sib.splice(sib.indexOf(l) + 1, 0, this.layer);
  }
  commit(m: Mat3, label: string) {
    const d = this.app.doc!, { l, layer } = this, s = d.sel!, sb = s.bounds!;
    transformLayer(this.app, layer, m);
    d.remove(layer.id);
    const r = union(canvasRect(l.canvas!, l.x, l.y), canvasRect(layer.canvas!, layer.x, layer.y)), c = recanvas(l.canvas, l.x, l.y, r);
    ctx2d(c).drawImage(layer.canvas!, layer.x - r.x, layer.y - r.y);
    Object.assign(l, trim(c, r.x, r.y));
    const w = this.app.comp.warp(selCanvas(s, sb, false), sb.x, sb.y, m), n = Selection.fromCanvas(d.w, d.h, w.canvas, w.x, w.y, 3);
    d.sel = n.bounds ? n : null;
    this.app.commit(label);
  }
  cancel() { this.app.doc!.remove(this.layer.id); Object.assign(this.l, this.old); this.app.changed(); }
}

export const selOp = (t: Tool, p: PtrInfo): SelOp => p.shift && p.alt ? 'intersect' : p.shift ? 'add' : p.alt ? 'subtract' : ({ New: 'replace', Add: 'add', Subtract: 'subtract', Intersect: 'intersect' } as const)[t.opt!.op as 'New'] ?? 'replace';

const TOL = 7;
/** Snap candidate edges/centers of r to document edges, center, guides and other layers. */
export function snapRect(app: App, r: Rect, skip: Layer[] = []): { dx: number; dy: number; lines: { axis: 'x' | 'y'; pos: number }[] } {
  const d = app.doc!, tol = TOL * app.dpr / d.view.scale, out = { dx: 0, dy: 0, lines: [] as { axis: 'x' | 'y'; pos: number }[] };
  if (!app.show.snap) return out;
  const X = [0, d.w / 2, d.w], Y = [0, d.h / 2, d.h];
  if (app.show.guides) for (const g of d.guides) (g.axis === 'x' ? X : Y).push(g.pos);
  const no = new Set(leaves(skip).map(l => l.id));
  for (const l of leaves(d.layers)) if (!no.has(l.id) && l.visible && l.kind !== 'adjust' && l.kind !== 'fill' && l.canvas && l.canvas.width > 1) { const b = bounds(l, d); X.push(b.x, b.x + b.w / 2, b.x + b.w); Y.push(b.y, b.y + b.h / 2, b.y + b.h); }
  const best = (cs: number[], ts: number[]) => { let m = tol, res: [number, number] | null = null; for (const c of cs) for (const t of ts) if (Math.abs(t - c) < m) { m = Math.abs(t - c); res = [t - c, t]; } return res; };
  const bx = best(r.w ? [r.x, r.x + r.w / 2, r.x + r.w] : [r.x], X), by = best(r.h ? [r.y, r.y + r.h / 2, r.y + r.h] : [r.y], Y);
  if (bx) { out.dx = bx[0]; out.lines.push({ axis: 'x', pos: bx[1] }); } if (by) { out.dy = by[0]; out.lines.push({ axis: 'y', pos: by[1] }); }
  return out;
}
export function snapPt(app: App, p: Pt): Pt { const s = snapRect(app, { x: p.x, y: p.y, w: 0, h: 0 }); return { x: p.x + s.dx, y: p.y + s.dy }; }
export function drawSnap(app: App, g: CanvasRenderingContext2D, lines: { axis: 'x' | 'y'; pos: number }[], S: (p: Pt) => Pt) {
  g.strokeStyle = '#ff4fa3'; g.lineWidth = app.dpr; g.beginPath();
  for (const l of lines) { const p = S({ x: l.pos, y: l.pos }); if (l.axis === 'x') { g.moveTo(Math.round(p.x) + .5, 0); g.lineTo(Math.round(p.x) + .5, app.view.height); } else { g.moveTo(0, Math.round(p.y) + .5); g.lineTo(app.view.width, Math.round(p.y) + .5); } }
  g.stroke();
}
export function polyline(g: CanvasRenderingContext2D, pts: Pt[], close: boolean, dpr: number) {
  if (!pts.length) return;
  const path = () => { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); if (close) g.closePath(); };
  g.lineWidth = dpr * 2; g.strokeStyle = 'rgba(0,0,0,.5)'; path(); g.stroke(); g.lineWidth = dpr; g.strokeStyle = '#fff'; path(); g.stroke();
}
export function handle(g: CanvasRenderingContext2D, p: Pt, dpr: number, fill = '#fff', round = false) {
  const r = 4 * dpr; g.beginPath(); if (round) g.arc(p.x, p.y, r, 0, 7); else g.rect(Math.round(p.x) - r, Math.round(p.y) - r, r * 2, r * 2);
  g.fillStyle = fill; g.fill(); g.lineWidth = dpr; g.strokeStyle = '#2f7df6'; g.stroke();
}
/** Topmost visible layer with content under a point. */
export function hitLayer(app: App, p: Pt): Layer | null {
  const d = app.doc!, x = Math.floor(p.x), y = Math.floor(p.y);
  const rec = (ls: Layer[]): Layer | null => {
    for (let i = ls.length - 1; i >= 0; i--) {
      const l = ls[i]; if (!l.visible) continue;
      if (l.children) { const r = rec(l.children); if (r) return r; continue; }
      if (!l.canvas || l.kind === 'adjust' || l.locked) continue;
      if (l.kind === 'fill') { if (!l.mask) return l; continue; }
      const q = intersect(bounds(l, d), { x, y, w: 1, h: 1 }); if (!q.w || !q.h) continue;
      if (l.kind === 'text') return l;
      if (ctx2d(l.canvas).getImageData(x - l.x, y - l.y, 1, 1).data[3] > 12) return l;
    }
    return null;
  };
  return rec(d.layers);
}
