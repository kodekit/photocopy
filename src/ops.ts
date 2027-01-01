import type { App } from './app';
import { Doc, duplicateLayer, newLayer } from './core/doc';
import type { Effects, FillProps, FilterInst, Layer, Params, ShapeProps, TextProps } from './core/types';
import type { Mat3, Rect } from './core/geom';
import { IDENT, around, intersect, isAffine, mul, outset, rotation, scaling, translate, union } from './core/geom';
import { canvasRect, cloneCanvas, ctx2d, imageData, makeCanvas, opaqueBounds, recanvas, trim } from './core/pixels';
import { Selection, type SelOp } from './core/selection';
import { Compositor } from './gpu/compositor';
import { adjustDef } from './gpu/adjust';
import { filterDef, filterPad } from './gpu/filters';
import { FX, fxPad, hasFx } from './gpu/effects';
import { defaults } from './gpu/params';

export const bounds = (l: Layer, d: Doc) => Compositor.bounds(l, d);
/** Everything a layer can touch, including filter spread and styles. */
export function extent(l: Layer, d: Doc): Rect {
  if (l.kind === 'adjust') return { x: 0, y: 0, w: d.w, h: d.h };
  if (l.children) return l.children.map(c => extent(c, d)).reduce((a, b) => union(a, b), { x: 0, y: 0, w: 0, h: 0 });
  const r = bounds(l, d), p = filterPad(l.filters, r, d.w, d.h), f = hasFx(l.fx) ? fxPad(l.fx!) : 0;
  return { x: r.x - p[0] - f, y: r.y - p[1] - f, w: r.w + p[0] + p[2] + 2 * f, h: r.h + p[1] + p[3] + 2 * f };
}
export const leaves = (ls: Layer[]): Layer[] => ls.flatMap(l => l.children ? leaves(l.children) : [l]);

// ---- creation ----
export function createDoc(app: App, name: string, w: number, h: number, bg: string | null): Doc {
  const max = Math.min(app.comp.g.maxSize, 16384);
  if (w > max || h > max) throw new Error(`Maximum document size on this device is ${max} px per side`);
  const d = new Doc(name, w, h), c = makeCanvas(bg ? w : 1, bg ? h : 1);
  if (bg) { const g = ctx2d(c); g.fillStyle = bg; g.fillRect(0, 0, w, h); }
  d.layers = [newLayer('raster', bg ? 'Background' : 'Layer 1', { canvas: c })];
  d.active = [d.layers[0].id];
  d.commit('New'); d.markSaved();
  return d;
}
export function docFromCanvas(app: App, name: string, c: HTMLCanvasElement): Doc {
  const max = Math.min(app.comp.g.maxSize, 16384);
  if (c.width > max || c.height > max) throw new Error(`Image is ${c.width} x ${c.height}; the limit on this device is ${max} px per side`);
  const d = new Doc(name, c.width, c.height);
  d.layers = [newLayer('raster', 'Background', { canvas: c })];
  d.active = [d.layers[0].id];
  d.commit('Open'); d.markSaved();
  return d;
}
function uniqueName(d: Doc, base: string) { const s = new Set([...d.walk()].map(l => l.name)); let i = 1; while (s.has(`${base} ${i}`)) i++; return `${base} ${i}`; }
export function addLayer(app: App) {
  const d = app.doc!; d.insertAbove(newLayer('raster', uniqueName(d, 'Layer'), { canvas: makeCanvas(1, 1) })); app.commit('New layer');
}
export function addRaster(app: App, name: string, c: HTMLCanvasElement, x: number, y: number, label = name) {
  const d = app.doc!; d.insertAbove(newLayer('raster', name, { canvas: c, x, y })); app.commit(label);
}
export function addAdjust(app: App, type: string) {
  const d = app.doc!, def = adjustDef(type)!, l = newLayer('adjust', def.name, { adjust: { type, params: defaults(def.params) } });
  if (d.sel) l.mask = maskFromSel(d);
  d.insertAbove(l); app.commit(def.name);
}
export function addFill(app: App, type: 'solid' | 'gradient') {
  const d = app.doc!, f: FillProps = { type, color: app.fg, style: 'linear', angle: 90, scale: 100, stops: [{ pos: 0, color: app.fg, alpha: 1 }, { pos: 1, color: app.bg, alpha: 1 }] };
  const l = newLayer('fill', type === 'solid' ? 'Color Fill' : 'Gradient Fill', { fillp: f });
  app.rasterize(l); if (d.sel) l.mask = maskFromSel(d);
  d.insertAbove(l); app.commit(l.name);
}
export const textDefaults = (app: App): TextProps => ({ text: '', font: 'sans-serif', size: 48, weight: 400, italic: false, underline: false, color: app.fg, align: 'left', leading: 1.2, tracking: 0, box: 0, m: IDENT });
export const shapeDefaults = (app: App): ShapeProps => ({ type: 'rect', w: 0, h: 0, radius: 0, sides: 5, inner: 50, paths: [], fill: app.fg, stroke: null, strokeWidth: 4, dash: 0, m: IDENT });
export function addGroup(app: App, fromSelected = false) {
  const d = app.doc!, sel = fromSelected ? d.selected : [], g = newLayer('group', uniqueName(d, 'Group'));
  if (sel.length) {
    const top = sel[sel.length - 1], sib = d.siblings(top.id)!;
    sib.splice(sib.indexOf(top) + 1, 0, g);
    for (const l of sel) { d.remove(l.id); g.children!.push(l); }
    d.active = [g.id];
  } else d.insertAbove(g);
  app.commit('Group layers');
}
export function ungroup(app: App) {
  const d = app.doc!, gs = d.selected.filter(l => l.children); if (!gs.length) return;
  const ids: number[] = [];
  for (const g of gs) { const s = d.siblings(g.id)!; ids.push(...g.children!.map(c => c.id)); s.splice(s.indexOf(g), 1, ...g.children!); }
  d.active = ids; app.commit('Ungroup');
}
export function duplicate(app: App) {
  const d = app.doc!, ids: number[] = [];
  for (const l of d.selected) { const c = duplicateLayer(l, cloneCanvas); c.name = l.name + ' copy'; const s = d.siblings(l.id)!; s.splice(s.indexOf(l) + 1, 0, c); ids.push(c.id); }
  if (ids.length) { d.active = ids; app.commit('Duplicate'); }
}
export function removeLayers(app: App) {
  const d = app.doc!, sel = d.selected; if (!sel.length) return;
  if (d.onMask && d.primary?.mask) { d.primary.mask = null; d.onMask = false; app.commit('Delete mask'); return; }
  const s = d.siblings(sel[0].id)!, i = s.indexOf(sel[0]);
  for (const l of sel) d.remove(l.id);
  const next = s[Math.max(0, i - 1)] ?? d.layers[d.layers.length - 1];
  d.active = next ? [next.id] : []; d.onMask = false; app.commit('Delete layer');
}
export function reorder(app: App, dir: 1 | -1 | 'top' | 'bottom') {
  const d = app.doc!, l = d.primary; if (!l) return;
  const s = d.siblings(l.id)!, i = s.indexOf(l), j = dir === 'top' ? s.length - 1 : dir === 'bottom' ? 0 : i + dir;
  if (j < 0 || j >= s.length || j === i) return;
  s.splice(i, 1); s.splice(j, 0, l); app.commit('Reorder layer');
}

// ---- rendering helpers ----
/** Render layers alone on transparency; x,y is the canvas origin. */
export function renderLayers(app: App, ls: Layer[], r?: Rect): { canvas: HTMLCanvasElement; x: number; y: number } {
  const d = app.doc!, q = r ?? outset(ls.filter(l => l.kind !== 'adjust').map(l => extent(l, d)).reduce((a, b) => union(a, b), { x: 0, y: 0, w: 0, h: 0 }));
  if (q.w < 1 || q.h < 1) return { canvas: makeCanvas(1, 1), x: q.x, y: q.y };
  return trim(app.comp.render(d, q, 1, ls), q.x, q.y);
}
const plain = (l: Layer): Layer => ({ ...l, opacity: 1, blend: l.kind === 'group' ? 'pass through' : 'normal', clip: false, visible: true });
/** Turn into pixels. `styles` also bakes filters, styles and mask. */
export function rasterizeLayer(app: App, l: Layer, styles = false) {
  if (l.kind === 'adjust') return;
  if (styles || l.kind === 'group') { Object.assign(l, renderLayers(app, [plain(l)]), { filters: [], fx: null, mask: null, fill: 1 }); if (l.blend === 'pass through') l.blend = 'normal'; }
  else if (l.kind === 'fill') { const d = app.doc!, c = makeCanvas(d.w, d.h); ctx2d(c).drawImage(l.canvas!, 0, 0, d.w, d.h); l.canvas = c; l.x = l.y = 0; }
  else if (l.canvas) l.canvas = cloneCanvas(l.canvas);
  Object.assign(l, { kind: 'raster', text: null, shape: null, smart: null, fillp: null, children: null });
}
export function rasterizeSelected(app: App, styles: boolean) { for (const l of app.doc!.selected) rasterizeLayer(app, l, styles); app.commit(styles ? 'Rasterize style' : 'Rasterize layer'); }
/** Returns a paintable layer, or explains why there is none. */
export function paintable(app: App): Layer | null {
  const d = app.doc!, l = d.primary;
  if (!l) { app.toast('Select a layer first'); return null; }
  if (l.locked) { app.toast('This layer is locked'); return null; }
  if (d.onMask && l.mask) return l;
  if (l.kind !== 'raster') { app.toast(l.kind === 'group' ? 'Select a pixel layer inside the group' : `Rasterize the ${l.kind} layer to edit its pixels (Layer > Rasterize)`); return null; }
  if (!d.visibleDeep(l.id)) { app.toast('The layer is hidden'); return null; }
  return l;
}
export function mergeDown(app: App) {
  const d = app.doc!, sel = d.selected; if (!sel.length) return;
  if (sel.length > 1) {
    const top = sel[sel.length - 1], r = renderLayers(app, sel), m = newLayer('raster', top.name, r), s = d.siblings(top.id)!;
    s.splice(s.indexOf(top) + 1, 0, m); for (const l of sel) d.remove(l.id);
    d.active = [m.id]; return app.commit('Merge layers');
  }
  const l = sel[0];
  if (l.kind === 'group') { rasterizeLayer(app, l, true); return app.commit('Merge group'); }
  const s = d.siblings(l.id)!, b = s[s.indexOf(l) - 1];
  if (!b) return app.toast('There is no layer below to merge into');
  if (b.kind === 'adjust') return app.toast('Cannot merge into an adjustment layer');
  Object.assign(b, renderLayers(app, [plain(b), l]), { kind: 'raster', filters: [], fx: null, mask: null, fill: 1, text: null, shape: null, smart: null, fillp: null, children: null });
  if (b.blend === 'pass through') b.blend = 'normal';
  d.remove(l.id); d.active = [b.id]; app.commit('Merge down');
}
export function flatten(app: App, stamp = false) {
  const d = app.doc!, c = app.comp.render(d);
  if (stamp) { const t = d.layers[d.layers.length - 1]; d.active = t ? [t.id] : []; const l = newLayer('raster', uniqueName(d, 'Stamp'), { canvas: c }); d.layers.push(l); d.active = [l.id]; return app.commit('Stamp visible'); }
  const o = makeCanvas(d.w, d.h), g = ctx2d(o); g.fillStyle = '#fff'; g.fillRect(0, 0, d.w, d.h); g.drawImage(c, 0, 0);
  const l = newLayer('raster', 'Background', { canvas: o }); d.layers = [l]; d.active = [l.id]; d.onMask = false; app.commit('Flatten image');
}
export function toSmart(app: App) {
  const d = app.doc!, sel = d.selected; if (!sel.length) return;
  const top = sel[sel.length - 1];
  if (sel.length === 1 && top.canvas && ['raster', 'text', 'shape'].includes(top.kind)) {
    const src = top.canvas; Object.assign(top, { kind: 'smart', text: null, shape: null, smart: { src, m: translate(top.x, top.y) } });
  } else {
    const r = renderLayers(app, sel), s = d.siblings(top.id)!, l = newLayer('smart', top.name, { ...r, smart: { src: r.canvas, m: translate(r.x, r.y) } });
    s.splice(s.indexOf(top) + 1, 0, l); for (const q of sel) d.remove(q.id); d.active = [l.id];
  }
  app.commit('Convert to smart object');
}

// ---- masks ----
function maskFromSel(d: Doc, inv = false) {
  const s = inv ? d.sel!.invert() : d.sel!;
  return { canvas: selCanvas(s, { x: 0, y: 0, w: d.w, h: d.h }, true), x: 0, y: 0, outside: inv ? 255 : 0, enabled: true, linked: true };
}
export function addMask(app: App, mode: 'reveal' | 'hide' | 'sel' | 'selInv') {
  const d = app.doc!, l = d.primary; if (!l) return;
  if (l.mask) return app.toast('The layer already has a mask');
  if (mode.startsWith('sel') && d.sel) { l.mask = maskFromSel(d, mode === 'selInv'); d.sel = null; }
  else { const v = mode === 'hide' ? 0 : 255, c = makeCanvas(1, 1), g = ctx2d(c); g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(0, 0, 1, 1); l.mask = { canvas: c, x: 0, y: 0, outside: v, enabled: true, linked: true }; }
  d.onMask = true; app.commit('Add mask');
}
export function invertMask(app: App) {
  const l = app.doc!.primary; if (!l?.mask) return;
  const c = cloneCanvas(l.mask.canvas), g = ctx2d(c); g.globalCompositeOperation = 'difference'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  l.mask = { ...l.mask, canvas: c, outside: 255 - l.mask.outside }; app.commit('Invert mask');
}
export function applyMask(app: App) {
  const d = app.doc!, l = d.primary; if (!l?.mask) return;
  if (l.kind !== 'raster') rasterizeLayer(app, l);
  const m = l.mask, r = canvasRect(l.canvas!, l.x, l.y), s = Selection.fromCanvas(r.w, r.h, m.canvas, m.x - r.x, m.y - r.y, 0, m.outside);
  l.canvas = cutout(l.canvas!, 0, 0, s, true); l.mask = null; d.onMask = false; app.commit('Apply mask');
}

// ---- selection <-> pixels ----
/** Selection as a canvas: grayscale opaque, or a color with selection alpha. */
export function selCanvas(s: Selection, r: Rect, gray: boolean, color: [number, number, number] = [0, 0, 0]): HTMLCanvasElement {
  const img = new ImageData(r.w, r.h), d = img.data;
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const X = x + r.x, Y = y + r.y, v = X < 0 || Y < 0 || X >= s.w || Y >= s.h ? 0 : s.data[Y * s.w + X], i = (y * r.w + x) * 4;
    if (gray) { d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; } else { d[i] = color[0]; d[i + 1] = color[1]; d[i + 2] = color[2]; d[i + 3] = v; }
  }
  const c = makeCanvas(r.w, r.h); ctx2d(c).putImageData(img, 0, 0);
  return c;
}
/** Keep or remove the selected part of a canvas placed at x,y. */
export function cutout(c: HTMLCanvasElement, x: number, y: number, s: Selection, keep: boolean): HTMLCanvasElement {
  const o = cloneCanvas(c), g = ctx2d(o);
  g.globalCompositeOperation = keep ? 'destination-in' : 'destination-out';
  g.drawImage(selCanvas(s, { x, y, w: c.width, h: c.height }, false), 0, 0);
  return o;
}
export function setSel(app: App, s: Selection | null, label: string, op: SelOp = 'replace') {
  const d = app.doc!;
  let n = s && d.sel && op !== 'replace' ? d.sel.combine(s, op) : s && (op === 'replace' || op === 'add') ? s : s ? new Selection(d.w, d.h) : null;
  if (n && !n.bounds) n = null;
  if (!n && !d.sel) return;
  d.sel = n; app.commit(label);
}
export function selectLayerPixels(app: App, l = app.doc!.primary, op: SelOp = 'replace', mask = false) {
  const d = app.doc!; if (!l) return;
  if (mask && l.mask) return setSel(app, Selection.fromCanvas(d.w, d.h, l.mask.canvas, l.mask.x, l.mask.y, 0, l.mask.outside), 'Load mask as selection', op);
  const r = l.canvas && l.kind !== 'fill' ? l as { canvas: HTMLCanvasElement; x: number; y: number } : renderLayers(app, [l], { x: 0, y: 0, w: d.w, h: d.h });
  setSel(app, Selection.fromCanvas(d.w, d.h, r.canvas, r.x, r.y, 3), 'Load selection', op);
}

/** Replace pixels of the target (layer or its mask) by drawing within the selection. */
export function paintFill(app: App, label: string, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, opacity = 1, mode: GlobalCompositeOperation = 'source-over') {
  const d = app.doc!, l = paintable(app); if (!l) return;
  const full: Rect = { x: 0, y: 0, w: d.w, h: d.h }, art = makeCanvas(d.w, d.h), ag = ctx2d(art);
  draw(ag, d.w, d.h);
  if (d.sel) { ag.globalCompositeOperation = 'destination-in'; ag.drawImage(selCanvas(d.sel, full, false), 0, 0); }
  if (d.onMask && l.mask) {
    const v = l.mask.outside, c = recanvas(l.mask.canvas, l.mask.x, l.mask.y, full, `rgb(${v},${v},${v})`), g = ctx2d(c);
    g.globalAlpha = opacity; g.drawImage(art, 0, 0);
    const im = imageData(c); for (let i = 0; i < im.data.length; i += 4) im.data[i] = im.data[i + 1] = im.data[i + 2] = im.data[i] * .299 + im.data[i + 1] * .587 + im.data[i + 2] * .114;
    g.putImageData(im, 0, 0); l.mask = { ...l.mask, canvas: c, x: 0, y: 0 };
  } else {
    const r = union(l.canvas!.width * l.canvas!.height > 1 ? canvasRect(l.canvas!, l.x, l.y) : null, full), c = recanvas(l.canvas, l.x, l.y, r), g = ctx2d(c);
    g.globalAlpha = opacity; g.globalCompositeOperation = l.lockAlpha && mode === 'source-over' ? 'source-atop' : mode; g.drawImage(art, -r.x, -r.y);
    Object.assign(l, trim(c, r.x, r.y));
  }
  app.commit(label);
}
export const fillColor = (app: App, c: string, opacity = 1) => paintFill(app, 'Fill', (g, w, h) => { g.fillStyle = c; g.fillRect(0, 0, w, h); }, opacity);
export function clearSel(app: App) {
  const d = app.doc!;
  if (!d.sel) return removeLayers(app);
  if (d.onMask && d.primary?.mask) return fillColor(app, app.bg);
  const l = paintable(app); if (!l) return;
  Object.assign(l, trim(cutout(l.canvas!, l.x, l.y, d.sel, false), l.x, l.y)); app.commit('Clear');
}
export function strokeSel(app: App, width: number, pos: string, color: string) {
  const d = app.doc!, s = d.sel; if (!s) return app.toast('Make a selection first');
  const o = pos === 'outside' ? width : pos === 'center' ? Math.ceil(width / 2) : 0, i = width - o;
  const ring = (o ? s.grow(o) : s).combine(i ? s.grow(-i) : s, 'subtract');
  d.sel = ring; paintFill(app, 'Stroke', (g, w, h) => { g.fillStyle = color; g.fillRect(0, 0, w, h); });
  d.sel = s; d.history[d.index].snap.sel = s; app.changed();
}
export async function contentFill(app: App) {
  const d = app.doc!, l = paintable(app); if (!l) return;
  const b = d.sel?.bounds; if (!b) return app.toast('Select the area to replace first');
  if (d.onMask) return app.toast('Switch from the mask to the layer pixels first');
  await app.busy('Content-aware fill', async () => {
    const all = canvasRect(l.canvas!, l.x, l.y), r = intersect(outset(b, Math.max(64, Math.max(b.w, b.h))), intersect(all, { x: 0, y: 0, w: d.w, h: d.h }));
    if (r.w < 8 || r.h < 8) throw new Error('The layer has no pixels in that area');
    const img = imageData(l.canvas!, { ...r, x: r.x - l.x, y: r.y - l.y }), base = new Uint8ClampedArray(img.data), mask = new Uint8Array(r.w * r.h), s = d.sel!;
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) mask[y * r.w + x] = s.data[(y + r.y) * s.w + x + r.x] ? 1 : 0;
    const out = await app.inpaint(new Uint8ClampedArray(img.data), r.w, r.h, mask);
    for (let i = 0; i < mask.length; i++) if (mask[i]) { const k = s.data[(Math.floor(i / r.w) + r.y) * s.w + i % r.w + r.x] / 255; for (let q = 0; q < 4; q++) img.data[i * 4 + q] = base[i * 4 + q] + (out[i * 4 + q] - base[i * 4 + q]) * k; }
    const c = cloneCanvas(l.canvas!); ctx2d(c).putImageData(img, r.x - l.x, r.y - l.y); l.canvas = c; app.commit('Content-aware fill');
  });
}

// ---- clipboard ----
let clip: { canvas: HTMLCanvasElement; x: number; y: number } | null = null;
export function copy(app: App, merged = false, cut = false) {
  const d = app.doc!, ls = merged ? d.layers : d.selected; if (!ls.length) return;
  let r: { canvas: HTMLCanvasElement; x: number; y: number };
  const one = ls[0];
  if (!merged && ls.length === 1 && one.canvas && one.kind !== 'fill') r = { canvas: one.canvas, x: one.x, y: one.y };
  else r = renderLayers(app, ls, merged ? { x: 0, y: 0, w: d.w, h: d.h } : undefined);
  if (d.sel) {
    const c = cutout(r.canvas, r.x, r.y, d.sel, true); r = trim(c, r.x, r.y);
    if (r.canvas.width === 1 && !imageData(r.canvas).data[3]) return app.toast('The selected area is empty');
  }
  clip = { ...r };
  try { const c = r.canvas; void navigator.clipboard?.write([new ClipboardItem({ 'image/png': new Promise<Blob>((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('encode')), 'image/png')) })]).catch(() => {}); } catch { /* clipboard image write unsupported: internal copy still works */ }
  if (cut) { if (d.sel) clearSel(app); else removeLayers(app); }
}
/** External images win unless they are our own copy coming back, which would lose its position. */
export function paste(app: App, ext: HTMLCanvasElement | null) {
  const c = ext && !(clip && clip.canvas.width === ext.width && clip.canvas.height === ext.height) ? { canvas: ext, x: 0, y: 0, ext: true } : clip ? { ...clip, ext: false } : null;
  if (!c) return app.toast('Nothing to paste');
  if (!app.doc) return app.addDoc(docFromCanvas(app, 'Pasted image', cloneCanvas(c.canvas)));
  const d = app.doc, w = c.canvas.width, h = c.canvas.height;
  const vis = c.x < d.w && c.y < d.h && c.x + w > 0 && c.y + h > 0;
  if (c.ext || !vis) { c.x = Math.round((d.w - w) / 2); c.y = Math.round((d.h - h) / 2); }
  d.sel = null; addRaster(app, uniqueName(d, 'Layer'), cloneCanvas(c.canvas), c.x, c.y, 'Paste');
}
export const clipboardSize = () => clip && { w: clip.canvas.width, h: clip.canvas.height };
export function viaCopy(app: App, cut: boolean) {
  const d = app.doc!, l = d.primary; if (!l) return;
  if (!d.sel || !l.canvas || l.kind === 'fill') return duplicate(app);
  const r = trim(cutout(l.canvas, l.x, l.y, d.sel, true), l.x, l.y);
  if (cut) { if (!paintable(app)) return; Object.assign(l, trim(cutout(l.canvas, l.x, l.y, d.sel, false), l.x, l.y)); }
  d.sel = null; addRaster(app, uniqueName(d, 'Layer'), r.canvas, r.x, r.y, cut ? 'Layer via cut' : 'Layer via copy');
}

// ---- transforms ----
export function transformLayer(app: App, l: Layer, m: Mat3, withMask = true) {
  if (l.children) for (const c of l.children) transformLayer(app, c, m);
  else if (l.kind === 'text' || l.kind === 'shape') {
    if (!isAffine(m)) rasterizeLayer(app, l);
    else if (l.text) { l.text = { ...l.text, m: mul(m, l.text.m) }; app.rasterize(l); }
    else if (l.shape) { l.shape = { ...l.shape, m: mul(m, l.shape.m) }; app.rasterize(l); }
  }
  if (l.kind === 'smart') { l.smart = { ...l.smart!, m: mul(m, l.smart!.m) }; app.rasterize(l); }
  else if (l.kind === 'raster' && l.canvas) Object.assign(l, app.comp.warp(l.canvas, l.x, l.y, m));
  if (l.mask && l.mask.linked && withMask) l.mask = { ...l.mask, ...app.comp.warp(l.mask.canvas, l.mask.x, l.mask.y, m, l.mask.outside) };
  l.xf = null;
}
export function moveLayers(app: App, ls: Layer[], dx: number, dy: number) { const m = translate(Math.round(dx), Math.round(dy)); for (const l of ls) transformLayer(app, l, m); }
export function transformDoc(app: App, m: Mat3, w: number, h: number, label: string, scaleFx = 1) {
  const d = app.doc!;
  for (const l of d.layers) transformLayer(app, l, m);
  if (scaleFx !== 1) for (const l of d.walk()) if (l.fx) {
    const fx: Effects = {};
    for (const k in l.fx) { fx[k] = { ...l.fx[k] }; for (const p of FX.find(f => f.id === k)?.params ?? []) if (p.unit === 'px') fx[k][p.key] = Math.max(p.min!, Math.round(fx[k][p.key] * scaleFx)); }
    l.fx = fx;
  }
  d.w = w; d.h = h; d.sel = null; d.guides = [];
  for (const l of d.walk()) if (l.kind === 'fill') app.rasterize(l);
  app.commit(label); app.fit();
}
export const imageSize = (app: App, w: number, h: number) => { const d = app.doc!; transformDoc(app, scaling(w / d.w, h / d.h), w, h, 'Image size', Math.sqrt(w * h / d.w / d.h)); };
export function rotateDoc(app: App, deg: 90 | -90 | 180) {
  const d = app.doc!, m = deg === 90 ? mul(translate(d.h, 0), rotation(Math.PI / 2)) : deg === -90 ? mul(translate(0, d.w), rotation(-Math.PI / 2)) : mul(translate(d.w, d.h), rotation(Math.PI));
  transformDoc(app, m.map(v => Math.abs(v) < 1e-12 ? 0 : v) as Mat3, deg === 180 ? d.w : d.h, deg === 180 ? d.h : d.w, 'Rotate canvas');
}
export const flipDoc = (app: App, horiz: boolean) => { const d = app.doc!; transformDoc(app, horiz ? [-1, 0, d.w, 0, 1, 0, 0, 0, 1] : [1, 0, 0, 0, -1, d.h, 0, 0, 1], d.w, d.h, 'Flip canvas'); };
export function transformSelected(app: App, f: (cx: number, cy: number) => Mat3, label: string) {
  const d = app.doc!, sel = d.selected.filter(l => !l.locked); if (!sel.length) return;
  const b = sel.map(l => contentBounds(app, l)).reduce((a, c) => union(a, c));
  for (const l of sel) transformLayer(app, l, around(f(0, 0), b.x + b.w / 2, b.y + b.h / 2));
  app.commit(label);
}
const tight = new WeakMap<HTMLCanvasElement, { v: number; b: Rect | null }>();
/** Bounds of the visible pixels, so text and shape padding never skews alignment, snapping or the transform frame. */
export function contentBounds(app: App, l: Layer): Rect {
  const none = { x: 0, y: 0, w: 0, h: 0 };
  if (l.children) return l.children.map(c => contentBounds(app, c)).reduce((a, c) => union(a, c), none);
  if (l.kind === 'adjust') return none; if (l.kind === 'fill' || !l.canvas) return bounds(l, app.doc!);
  const v = app.comp.g.version(l.canvas); let e = tight.get(l.canvas); if (e?.v !== v) tight.set(l.canvas, e = { v, b: opaqueBounds(l.canvas) });
  return e!.b ? { ...e!.b, x: e!.b.x + l.x, y: e!.b.y + l.y } : none;
}
/** Crop or extend to r; optionally rotated by `rad` about the rect center. */
export function crop(app: App, r: Rect, rad = 0, discard = false, label = 'Crop') {
  const d = app.doc!; r = { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) };
  const m = mul(translate(-r.x, -r.y), rad ? around(rotation(-rad), r.x + r.w / 2, r.y + r.h / 2) : IDENT), sel = rad ? null : d.sel?.translate(-r.x, -r.y, r.w, r.h) ?? null;
  for (const l of d.layers) transformLayer(app, l, m);
  d.w = r.w; d.h = r.h; d.sel = sel?.bounds ? sel : null; d.guides = d.guides.map(g => ({ ...g, pos: g.pos - (g.axis === 'x' ? r.x : r.y) }));
  for (const l of d.walk()) {
    if (l.kind === 'fill') app.rasterize(l);
    if (discard && l.kind === 'raster' && l.canvas) { const q = intersect(canvasRect(l.canvas, l.x, l.y), { x: 0, y: 0, w: d.w, h: d.h }); if (q.w && q.h) { l.canvas = recanvas(l.canvas, l.x, l.y, q); l.x = q.x; l.y = q.y; } else { l.canvas = makeCanvas(1, 1); l.x = l.y = 0; } }
  }
  app.commit(label); app.fit();
}
export function trimDoc(app: App) {
  const d = app.doc!, r = trim(app.comp.render(d), 0, 0);
  let q: Rect = { x: r.x, y: r.y, w: r.canvas.width, h: r.canvas.height };
  if (q.w === d.w && q.h === d.h) {
    // Nothing transparent: trim by the top-left color.
    const px = new Uint32Array(imageData(r.canvas).data.buffer), c = px[0], row = (y: number) => px.subarray(y * d.w, (y + 1) * d.w).every(v => v === c);
    const col = (x: number, a: number, b: number) => { for (let y = a; y < b; y++) if (px[y * d.w + x] !== c) return false; return true; };
    let t = 0, b = d.h, l = 0, e = d.w; while (t < b && row(t)) t++; if (t === b) return app.toast('Nothing to trim'); while (row(b - 1)) b--; while (col(l, t, b)) l++; while (col(e - 1, t, b)) e--;
    q = { x: l, y: t, w: e - l, h: b - t };
  }
  if (q.w === d.w && q.h === d.h) return app.toast('Nothing to trim');
  crop(app, q, 0, false, 'Trim');
}
export function align(app: App, how: string) {
  const d = app.doc!, ls = d.selected.filter(l => l.kind !== 'adjust' && l.kind !== 'fill' && !l.locked); if (!ls.length) return;
  const bs = ls.map(l => contentBounds(app, l)), ref = d.sel?.bounds ?? (ls.length > 1 ? bs.reduce((a, b) => union(a, b)) : { x: 0, y: 0, w: d.w, h: d.h });
  if (how === 'distH' || how === 'distV') {
    if (ls.length < 3) return app.toast('Select at least three layers to distribute');
    const h = how === 'distH', c = (b: Rect) => h ? b.x + b.w / 2 : b.y + b.h / 2, o = ls.map((l, i) => ({ l, c: c(bs[i]) })).sort((a, b) => a.c - b.c), a = o[0].c, z = o[o.length - 1].c;
    o.forEach((e, i) => { const t = a + (z - a) * i / (o.length - 1) - e.c; moveLayers(app, [e.l], h ? t : 0, h ? 0 : t); });
  } else ls.forEach((l, i) => {
    const b = bs[i]; let dx = 0, dy = 0;
    if (how === 'left') dx = ref.x - b.x; if (how === 'hcenter') dx = ref.x + ref.w / 2 - b.x - b.w / 2; if (how === 'right') dx = ref.x + ref.w - b.x - b.w;
    if (how === 'top') dy = ref.y - b.y; if (how === 'vcenter') dy = ref.y + ref.h / 2 - b.y - b.h / 2; if (how === 'bottom') dy = ref.y + ref.h - b.y - b.h;
    moveLayers(app, [l], dx, dy);
  });
  app.commit('Align');
}

// ---- filters ----
/** Live filter session on the primary layer or mask. */
export class FilterSession {
  readonly l: Layer; readonly onMask: boolean; readonly smartOnly: boolean; readonly canSmart: boolean;
  private old: FilterInst[]; private oldMask; private inst: FilterInst;
  constructor(private app: App, type: string, params: Params) {
    const d = app.doc!, l = d.primary!;
    this.l = l; this.onMask = d.onMask && !!l.mask; this.old = l.filters; this.oldMask = l.mask;
    this.smartOnly = !this.onMask && l.kind !== 'raster'; this.canSmart = !this.onMask;
    this.inst = { type, params, enabled: true, sel: d.sel };
  }
  private chain() { return this.smartOnly ? [...this.old, this.inst] : [this.inst, ...this.old]; }
  set(params: Params) {
    this.inst = { ...this.inst, params };
    if (this.onMask) { const m = this.oldMask!, w = m.canvas.width > 1 ? m : { canvas: recanvas(m.canvas, m.x, m.y, { x: 0, y: 0, w: this.app.doc!.w, h: this.app.doc!.h }, `rgb(${m.outside},${m.outside},${m.outside})`), x: 0, y: 0 };
      this.l.mask = { ...m, ...this.app.comp.bake(w.canvas, w.x, w.y, [this.inst], this.app.doc!, false) }; }
    else this.l.filters = this.chain();
    this.app.invalidate();
  }
  preview(on: boolean) { if (on) this.set(this.inst.params); else this.reset(); }
  private reset() { this.l.filters = this.old; this.l.mask = this.oldMask; this.app.invalidate(); }
  cancel() { this.reset(); this.app.changed(); }
  commit(smart: boolean) {
    const name = filterDef(this.inst.type)!.name;
    if (this.onMask) this.set(this.inst.params);
    else if (smart || this.smartOnly) this.l.filters = [...this.old, this.inst];
    else {
      const l = this.l, d = this.app.doc!; l.filters = this.old;
      if (l.canvas && l.canvas.width * l.canvas.height <= 1 && this.inst.type !== 'adj:invert') { l.canvas = makeCanvas(d.w, d.h); l.x = l.y = 0; }
      const r = this.app.comp.bake(l.canvas!, l.x, l.y, [this.inst], d);
      Object.assign(l, trim(r.canvas, r.x, r.y));
    }
    this.app.commit(name);
  }
}
export function canFilter(app: App): boolean {
  const d = app.doc, l = d?.primary; if (!d || !l) { app.toast('Select a layer first'); return false; }
  if (l.locked) { app.toast('This layer is locked'); return false; }
  if (d.onMask && l.mask) return true;
  if (l.kind === 'group' || l.kind === 'adjust') { app.toast(`Filters cannot be applied to ${l.kind === 'group' ? 'a group; convert it to a smart object first' : 'an adjustment layer'}`); return false; }
  return true;
}
/** One-click tonal corrections computed from the layer histogram. */
export function auto(app: App, mode: 'contrast' | 'tone' | 'color') {
  if (!canFilter(app)) return;
  const d = app.doc!, l = d.primary!, src = l.canvas!, k = Math.min(1, 512 / Math.max(src.width, src.height)), c = makeCanvas(src.width * k, src.height * k), g = ctx2d(c);
  g.drawImage(src, 0, 0, c.width, c.height);
  const px = imageData(c).data, h = [new Float64Array(256), new Float64Array(256), new Float64Array(256)]; let n = 0; const mean = [0, 0, 0];
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 127) { n++; for (let q = 0; q < 3; q++) { h[q][px[i + q]]++; mean[q] += px[i + q]; } }
  if (!n) return app.toast('The layer is empty');
  const edge = (a: Float64Array, hi: boolean) => { let s = 0; for (let i = 0; i < 256; i++) { const j = hi ? 255 - i : i; s += a[j]; if (s > n * .002) return j; } return hi ? 255 : 0; };
  const lo = h.map(a => edge(a, false)), hi = h.map(a => edge(a, true)), L = Math.min(...lo), Hh = Math.max(...hi), avg = (mean[0] + mean[1] + mean[2]) / 3 / n;
  const ch = [0, 1, 2].map(i => {
    const ib = mode === 'contrast' ? L : lo[i], iw = Math.max(ib + 1, mode === 'contrast' ? Hh : hi[i]);
    const gm = mode === 'color' ? Math.max(.5, Math.min(2, Math.log(Math.max(.01, Math.min(.99, (mean[i] / n - ib) / (iw - ib)))) / Math.log(Math.max(.01, Math.min(.99, (avg - L) / Math.max(1, Hh - L)))))) : 1;
    return { ib, iw, g: gm, ob: 0, ow: 255 };
  });
  const id = { ib: 0, iw: 255, g: 1, ob: 0, ow: 255 }, s = new FilterSession(app, 'adj:levels', { levels: { rgb: id, r: ch[0], g: ch[1], b: ch[2] } });
  s.commit(false);
}
export const selOf = (d: Doc) => d.sel ?? Selection.all(d.w, d.h);
