import type { App } from '../app';
import type { Effects, FilterInst, Params } from '../core/types';
import { exportName, encode, type ExportOpts, download } from '../io/files';
import { FX } from '../gpu/effects';
import { filterDef } from '../gpu/filters';
import { C, O, R, defaults, type ParamDef } from '../gpu/params';
import { FilterSession, canFilter, createDoc, crop, imageSize, selCanvas, selOf } from '../ops';
import { brushTip } from '../tools/paint';
import { dialog, h } from './dom';
import { paramForm } from './widgets';
import { store } from '../app';

const size = (b: number) => b > 1e6 ? (b / 1e6).toFixed(2) + ' MB' : Math.round(b / 1e3) + ' KB';
/** One-shot form dialog. */
export function ask(title: string, ps: ParamDef[], onok: (v: Params) => void, init: Params = {}) { let v = { ...defaults(ps), ...init }; dialog(title, paramForm(ps, v, x => { v = x; }).el, { onok: () => onok(v) }); }
const num = (key: string, label: string, v: number, max: number) => { const i = h('input', { type: 'number', min: 1, max, step: 1 }); i.value = String(v); return { i, el: h('label', { class: 'f' }, h('span', { text: label }), h('span', { class: 'num wide' }, i, h('i', { text: 'px' }))), key }; };

export function newDialog(app: App) {
  const P: Record<string, [number, number]> = { 'Full HD': [1920, 1080], '4K UHD': [3840, 2160], 'Square post': [1080, 1080], 'Portrait post': [1080, 1350], 'Story / Reel': [1080, 1920], 'Thumbnail': [1280, 720], 'A4 300 dpi': [2480, 3508], 'Letter 300 dpi': [2550, 3300], 'Icon': [512, 512] };
  const last = store.get('new', { w: 1920, h: 1080, bg: 'White' }), max = app.comp.g.maxSize, w = num('w', 'Width', last.w, max), g = num('h', 'Height', last.h, max), n = h('input', { type: 'text' }); n.value = 'Untitled'; let bg = last.bg;
  const sel = h('select', {}, ...['White', 'Transparent', 'Black', 'Background color'].map(o => h('option', { value: o, text: o }))); sel.value = bg; sel.onchange = () => { bg = sel.value; };
  dialog('New document', h('div', { class: 'form' }, h('div', { class: 'presets' }, ...Object.entries(P).map(([k, [a, b]]) => h('button', { type: 'button', class: 'btn sm', title: `${a} x ${b}`, text: k, onclick: () => { w.i.value = String(a); g.i.value = String(b); } }))),
    h('label', { class: 'f' }, h('span', { text: 'Name' }), n), w.el, g.el, h('label', { class: 'f' }, h('span', { text: 'Background' }), sel)), {
    ok: 'Create', onok: () => { const W = Math.round(w.i.valueAsNumber), H = Math.round(g.i.valueAsNumber); if (!(W > 0 && H > 0)) { app.toast('Enter a width and height'); return false; } try { app.addDoc(createDoc(app, n.value || 'Untitled', W, H, bg === 'White' ? '#ffffff' : bg === 'Black' ? '#000000' : bg === 'Transparent' ? null : app.bg)); store.set('new', { w: W, h: H, bg }); } catch (e) { app.toast((e as Error).message); return false; } } });
}
export function imageSizeDialog(app: App) {
  const d = app.doc!, max = Math.min(app.comp.g.maxSize, 16384), w = num('w', 'Width', d.w, max), g = num('h', 'Height', d.h, max), pc = h('input', { type: 'number', min: 1, max: 1000, step: .1 }), lock = h('input', { type: 'checkbox', checked: true }); pc.value = '100';
  w.i.oninput = () => { if (lock.checked) g.i.value = String(Math.max(1, Math.round(w.i.valueAsNumber * d.h / d.w))); }; g.i.oninput = () => { if (lock.checked) w.i.value = String(Math.max(1, Math.round(g.i.valueAsNumber * d.w / d.h))); }; pc.oninput = () => { const k = pc.valueAsNumber / 100; w.i.value = String(Math.max(1, Math.round(d.w * k))); g.i.value = String(Math.max(1, Math.round(d.h * k))); };
  dialog('Image size', h('div', { class: 'form' }, h('p', { class: 'dim', text: `Current: ${d.w} x ${d.h} px` }), w.el, g.el, h('label', { class: 'f' }, h('span', { text: 'Scale' }), h('span', { class: 'num wide' }, pc, h('i', { text: '%' }))), h('label', { class: 'f bool' }, lock, h('span', { text: 'Keep proportions' }))), {
    ok: 'Resize', onok: () => { const W = Math.round(w.i.valueAsNumber), H = Math.round(g.i.valueAsNumber); if (!(W > 0 && H > 0 && W <= max && H <= max)) { app.toast(`Size must be between 1 and ${max} px`); return false; } void app.busy('Resizing', () => imageSize(app, W, H)); } });
}
export function canvasSizeDialog(app: App) {
  const d = app.doc!, max = Math.min(app.comp.g.maxSize, 16384), w = num('w', 'Width', d.w, max), g = num('h', 'Height', d.h, max); let ax = 1, ay = 1;
  const grid = h('div', { class: 'anchor', role: 'group', 'aria-label': 'Anchor' }); for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) { const b = h('button', { type: 'button', 'aria-label': `Anchor ${['top', 'middle', 'bottom'][y]} ${['left', 'center', 'right'][x]}`, class: x === 1 && y === 1 ? 'on' : '', onclick: () => { ax = x; ay = y; [...grid.children].forEach(c => c.classList.toggle('on', c === b)); } }); grid.append(b); }
  dialog('Canvas size', h('div', { class: 'form' }, w.el, g.el, h('div', { class: 'f' }, h('span', { text: 'Anchor' }), grid)), { ok: 'Apply', onok: () => { const W = Math.round(w.i.valueAsNumber), H = Math.round(g.i.valueAsNumber); if (!(W > 0 && H > 0 && W <= max && H <= max)) { app.toast(`Size must be between 1 and ${max} px`); return false; } crop(app, { x: -Math.round((W - d.w) * ax / 2), y: -Math.round((H - d.h) * ay / 2), w: W, h: H }, 0, false, 'Canvas size'); } });
}

const lastFilter: { id: string; params: Params } = { id: '', params: {} };
const memo = new Map<string, Params>();
/** Live-preview filter dialog. With `edit`, changes an existing smart filter instead. */
export function filterDialog(app: App, id: string, edit?: number) {
  const def = filterDef(id)!; if (edit === undefined && !canFilter(app)) return; const l = app.doc!.primary!;
  if (edit !== undefined) {
    const old = l.filters, put = (p: Params) => { l.filters = old.map((f, i): FilterInst => i === edit ? { ...f, params: p } : f); app.invalidate(); };
    dialog(def.name, paramForm(def.params, old[edit].params, put).el, { modal: false, onok: () => app.commit(`Edit ${def.name}`), oncancel: () => { l.filters = old; app.changed(); } }); return;
  }
  let p = { ...defaults(def.params), ...(id.startsWith('adj:') ? {} : memo.get(id)) };
  if (id === 'clouds' && !memo.has(id)) { p.a = app.fg; p.b = app.bg; }
  const s = new FilterSession(app, id, p), smart = h('input', { type: 'checkbox' }), pv = h('input', { type: 'checkbox', checked: true }); smart.checked = s.smartOnly || store.get('smartf', false); smart.disabled = s.smartOnly;
  const done = () => { memo.set(id, p); lastFilter.id = id; lastFilter.params = p; s.commit(smart.checked && s.canSmart); if (!s.smartOnly) store.set('smartf', smart.checked); };
  if (!def.params.length) { smart.checked = s.smartOnly; done(); return; }
  s.set(p);
  const f = paramForm(def.params, p, x => { p = x; if (pv.checked) s.set(p); });
  dialog(def.name, f.el, { modal: false, onok: () => { if (!pv.checked) s.set(p); done(); }, oncancel: () => s.cancel(), extra: [h('label', { class: 'f bool' }, pv, h('span', { text: 'Preview' })), ...(s.canSmart ? [h('label', { class: 'f bool', title: 'Keep the filter editable on the layer' }, smart, h('span', { text: 'Smart' }))] : [])] });
  pv.onchange = () => { if (pv.checked) s.set(p); else s.preview(false); };
}
export function repeatFilter(app: App) { if (!lastFilter.id) return app.toast('No filter has been used yet'); if (!canFilter(app)) return; const s = new FilterSession(app, lastFilter.id, lastFilter.params); s.set(lastFilter.params); s.commit(s.smartOnly); }

export function fxDialog(app: App, open?: string) {
  const l = app.doc?.primary; if (!l) return; if (l.kind === 'group' || l.kind === 'adjust') return app.toast('Layer styles need a layer with its own content; convert groups to a smart object first');
  const old = l.fx; let fx: Effects = { ...(old ?? {}) }, cur = open ?? FX.find(f => fx[f.id]?.on)?.id ?? 'dropShadow';
  const list = h('div', { class: 'fxlist' }), form = h('div', { class: 'fxform' }), live = () => { l.fx = { ...fx }; app.invalidate(); };
  const show = () => { const d = FX.find(f => f.id === cur)!; form.replaceChildren(h('div', { class: 'sec', text: d.name }), paramForm(d.params, fx[cur] ?? defaults(d.params), x => { fx = { ...fx, [cur]: { ...x, on: true } }; live(); paint(); }).el); };
  const paint = () => list.replaceChildren(...FX.map(f => { const c = h('input', { type: 'checkbox', 'aria-label': f.name }); c.checked = !!fx[f.id]?.on; c.onchange = () => { fx = { ...fx, [f.id]: { ...defaults(f.params), ...fx[f.id], on: c.checked } }; cur = f.id; live(); paint(); show(); }; return h('div', { class: 'fxrow' + (f.id === cur ? ' on' : '') }, c, h('button', { type: 'button', text: f.name, onclick: () => { cur = f.id; if (!fx[f.id]?.on) { fx = { ...fx, [f.id]: { ...defaults(f.params), ...fx[f.id], on: true } }; live(); } paint(); show(); } })); }));
  if (open && !fx[open]?.on) { fx = { ...fx, [open]: { ...defaults(FX.find(f => f.id === open)!.params), ...fx[open], on: true } }; live(); }
  paint(); show();
  dialog('Layer style', h('div', { class: 'fxdlg' }, list, form), { modal: false, wide: true, onok: () => app.commit('Layer style'), oncancel: () => { l.fx = old; app.changed(); } });
}

export function exportDialog(app: App) {
  const d = app.doc!; let o = store.get<ExportOpts>('export', { type: 'png', quality: 90, scale: 100, matte: '#ffffff' }), blob: Blob | null = null, run = 0, t = 0; o.scale = 100;
  const ps = [O('type', 'Format', ['png', 'jpeg', 'webp']), R('quality', 'Quality (JPEG, WebP)', 1, 100, 90, 1, '%'), R('scale', 'Scale', 5, 400, 100, 1, '%'), C('matte', 'Background (JPEG)', '#ffffff')], im = h('img', { alt: 'Export preview' }), info = h('div', { class: 'dim' });
  const upd = async () => { const id = ++run; info.textContent = 'Encoding…'; blob = null; try { const b = await encode(app, d, o); if (id !== run) return; blob = b; URL.revokeObjectURL(im.src); im.src = URL.createObjectURL(b); info.textContent = `${Math.round(d.w * o.scale / 100)} x ${Math.round(d.h * o.scale / 100)} px, ${size(b.size)}`; } catch (e) { if (id === run) info.textContent = (e as Error).message; } };
  dialog('Export image', h('div', { class: 'exp' }, h('div', { class: 'exppv' }, im), h('div', {}, paramForm(ps, o, x => { o = x as ExportOpts; clearTimeout(t); t = window.setTimeout(upd, 200); }).el, info)), { ok: 'Download', wide: true, onok: async () => { clearTimeout(t); store.set('export', o); const b = blob ?? await encode(app, d, o).catch(e => { app.toast((e as Error).message); return null; }); if (!b) return false; download(b, exportName(d, o)); }, oncancel: () => { run++; } });
  void upd();
}
export function defineBrush(app: App) {
  const d = app.doc!, b = d.sel?.bounds ?? { x: 0, y: 0, w: d.w, h: d.h }; if (Math.max(b.w, b.h) > 1000) return app.toast('Select an area up to 1000 px');
  const c = app.comp.render(d, b), m = selCanvas(selOf(d), b, true), p = c.getContext('2d')!.getImageData(0, 0, b.w, b.h).data, s = m.getContext('2d')!.getImageData(0, 0, b.w, b.h).data, a = new Uint8Array(b.w * b.h);
  for (let i = 0; i < a.length; i++) a[i] = (255 - (p[i * 4] * .299 + p[i * 4 + 1] * .587 + p[i * 4 + 2] * .114)) * p[i * 4 + 3] / 255 * s[i * 4] / 255;
  if (!a.some(v => v > 8)) return app.toast('The area is blank; dark pixels become the brush tip');
  brushTip.tip = { w: b.w, h: b.h, a }; app.setTool('brush'); app.setOpt('size', Math.max(b.w, b.h)); app.toast('Brush tip set from the selection. Reset it in the brush settings.');
}
export function aboutDialog() {
  const K = [['Zoom', 'Ctrl/Cmd + wheel, Ctrl/Cmd +/-'], ['Pan', 'Wheel, or hold Space and drag'], ['Brush size / hardness', '[ ] / Shift + [ ]'], ['Opacity', 'Number keys'], ['Swap / reset colors', 'X / D'], ['Find any command', 'Ctrl/Cmd + K']];
  dialog('About Photocopy', h('div', {}, h('p', { text: 'An image editor that runs entirely in this browser tab. Files never leave your computer: there is no account, no analytics and no server, and the page\'s security policy blocks requests to other sites.' }), h('table', { class: 'keys' }, ...K.map(([a, b]) => h('tr', {}, h('td', { text: a }), h('td', { text: b }))))), { cancel: null, ok: 'Close' });
}
