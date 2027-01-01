import type { App } from '../app';
import type { Layer, Params, ShapeProps } from '../core/types';
import { BLENDS, type Blend } from '../core/types';
import { imageData } from '../core/pixels';
import { ADJUST, adjustDef } from '../gpu/adjust';
import { FX } from '../gpu/effects';
import { filterDef } from '../gpu/filters';
import { C, B, O, R, type ParamDef } from '../gpu/params';
import * as ops from '../ops';
import { TEXT_PARAMS, type TextTool } from '../tools/vector';
import { scText, type Commands } from './commands';
import { filterDialog, fxDialog } from './dialogs';
import { closePopover, h, icon, iconBtn, popover } from './dom';
import type { IconName } from './icons';
import { colorPicker, histSource, paramForm, range, type Field } from './widgets';

const KIND_ICON: Partial<Record<Layer['kind'], IconName>> = { group: 'folder', adjust: 'half', text: 'text' };

// ---- layers ----
export function layersPanel(app: App, cmd: Commands): HTMLElement {
  const blend = h('select', { 'aria-label': 'Blend mode', title: 'Blend mode' }), op = range(R('o', 'Opacity', 0, 100, 100, 1, '%'), 100, (v, f) => each(l => { l.opacity = v / 100; }, 'Opacity', f)), fill = range(R('f', 'Fill', 0, 100, 100, 1, '%'), 100, (v, f) => each(l => { l.fill = v / 100; }, 'Fill', f));
  const each = (fn: (l: Layer) => void, label: string, final = true) => { const d = app.doc; if (!d) return; d.selected.forEach(fn); if (final) app.commit(label); else app.invalidate(); };
  blend.onchange = () => each(l => { l.blend = blend.value as Blend; }, 'Blend mode');
  const lockA = iconBtn('half', 'Lock transparent pixels', () => { const v = !app.doc?.primary?.lockAlpha; each(l => { l.lockAlpha = v; }, 'Lock transparency'); }), lock = iconBtn('lock', 'Lock layer', () => { const v = !app.doc?.primary?.locked; each(l => { l.locked = v; }, 'Lock layer'); });
  const list = h('div', { class: 'layers', role: 'listbox', 'aria-label': 'Layers', tabindex: 0 }), thumbs = new WeakMap<HTMLCanvasElement, { key: string; t: HTMLCanvasElement }>();
  const thumb = (c: HTMLCanvasElement, x: number, y: number) => { const d = app.doc!, key = `${app.comp.g.version(c)},${x},${y},${d.w},${d.h}`; let e = thumbs.get(c); if (e?.key !== key) thumbs.set(c, e = { key, t: app.thumb(c, x, y, { x: 0, y: 0, w: d.w, h: d.h }, 36) }); return e.t; };
  let drag: number[] = [];
  const row = (l: Layer, depth: number): HTMLElement => {
    const d = app.doc!, on = d.active.includes(l.id), prim = d.primary === l;
    const eye = h('button', { class: 'eye' + (l.visible ? '' : ' off'), type: 'button', title: 'Show or hide (Alt: solo)', 'aria-label': (l.visible ? 'Hide ' : 'Show ') + l.name, onclick: (e: MouseEvent) => { e.stopPropagation(); if (e.altKey) { const s = d.siblings(l.id)!, solo = s.every(q => q === l || !q.visible); for (const q of s) q.visible = solo || q === l; } else l.visible = !l.visible; app.commit('Visibility'); } }, icon('eye', 15));
    let th: HTMLElement; const ic = KIND_ICON[l.kind];
    if (l.kind === 'fill' && l.fillp!.type === 'solid') th = h('span', { class: 'th', style: `background:${l.fillp!.color}` }); else th = h('span', { class: 'th' + (ic ? ' icon' : ' chk') }, ic ? icon(ic) : l.canvas ? copy(thumb(l.canvas, l.kind === 'fill' ? 0 : l.x, l.kind === 'fill' ? 0 : l.y)) : null);
    th.classList.toggle('sel', prim && !d.onMask && !!l.mask); th.title = 'Ctrl/Cmd-click selects its pixels';
    th.onclick = e => { if (e.ctrlKey || e.metaKey) { e.stopPropagation(); ops.selectLayerPixels(app, l, e.shiftKey ? 'add' : e.altKey ? 'subtract' : 'replace'); } else if (prim && d.onMask) { d.onMask = false; app.emit('layers', 'ui'); } };
    th.ondblclick = e => { e.stopPropagation(); if (l.kind === 'text') { app.setTool('text'); (app.tools.get('text') as unknown as TextTool).edit(l); } else if (l.kind !== 'group' && l.kind !== 'adjust' && l.kind !== 'fill') fxDialog(app); };
    const mask = l.mask && h('span', { class: 'th' + (prim && d.onMask ? ' sel' : '') + (l.mask.enabled ? '' : ' disabled'), title: 'Mask. Shift-click disables, Ctrl/Cmd-click selects', onclick: (e: MouseEvent) => { e.stopPropagation(); if (e.shiftKey) { d.setMask(l, { enabled: !l.mask!.enabled }); app.commit('Toggle mask'); } else if (e.ctrlKey || e.metaKey) ops.selectLayerPixels(app, l, 'replace', true); else { d.active = [l.id]; d.onMask = true; app.emit('layers', 'ui'); } }, style: `background:rgb(${l.mask.outside},${l.mask.outside},${l.mask.outside})` }, copy(thumb(l.mask.canvas, l.mask.x, l.mask.y)));
    const name = h('span', { class: 'nm', text: l.name, title: l.name, ondblclick: (e: Event) => { e.stopPropagation(); rename(l, name); } }), badge = [l.filters.length && 'filters', l.fx && Object.values(l.fx).some(f => f.on) && 'fx'].filter(Boolean).join(' ');
    const r = h('div', { class: 'ly' + (on ? ' on' : '') + (l.visible ? '' : ' hid'), role: 'option', 'aria-selected': String(on), draggable: 'true', style: `padding-left:${depth * 14}px`, 'data-id': l.id }, eye,
      l.children ? h('button', { class: 'caret' + (l.open ? ' open' : ''), type: 'button', 'aria-label': l.open ? 'Collapse' : 'Expand', onclick: (e: Event) => { e.stopPropagation(); l.open = !l.open; app.emit('layers'); } }, icon('caret', 14)) : l.clip ? h('span', { class: 'clip', title: 'Clipped to the layer below' }, icon('clip', 14)) : null, th, mask, name, badge ? h('span', { class: 'bdg', text: badge }) : null, l.locked || l.lockAlpha ? h('span', { class: 'lk', title: l.locked ? 'Locked' : 'Transparency locked' }, icon(l.locked ? 'lock' : 'half', 13)) : null);
    r.onclick = e => {
      if (e.detail > 1) return; // second click of a double click: redrawing now would drop the dblclick
      if (app.tool.pending?.()) app.tool.commit?.();
      if (e.shiftKey && d.primary) { const ids = [...list.children].map(c => +(c as HTMLElement).dataset.id!), a = ids.indexOf(d.primary.id), b = ids.indexOf(l.id); d.active = ids.slice(Math.min(a, b), Math.max(a, b) + 1).filter(i => i !== l.id).concat(l.id); }
      else if (e.ctrlKey || e.metaKey) d.active = on && d.active.length > 1 ? d.active.filter(i => i !== l.id) : [...d.active.filter(i => i !== l.id), l.id]; else d.active = [l.id];
      if (!d.primary?.mask || !on) d.onMask = false; app.emit('layers', 'ui'); app.redraw();
    };
    r.ondragstart = e => { if (!d.active.includes(l.id)) d.active = [l.id]; drag = d.selected.map(q => q.id); e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', l.name); };
    const where = (e: DragEvent) => { const b = r.getBoundingClientRect(), y = (e.clientY - b.top) / b.height; return l.children && y > .25 && y < .75 ? 'in' : y < .5 ? 'up' : 'dn'; };
    r.ondragover = e => { if (!drag.length) return; e.preventDefault(); r.dataset.drop = where(e); }; r.ondragleave = () => { delete r.dataset.drop; };
    r.ondrop = e => {
      if (!drag.length) return; e.preventDefault(); e.stopPropagation(); const w = where(e), moving = d.selected; delete r.dataset.drop; drag = [];
      if (moving.some(m => m === l || (m.children && [...d.walk(m.children)].includes(l)))) return;
      for (const m of moving) d.remove(m.id);
      if (w === 'in') l.children!.push(...moving); else { const s = d.siblings(l.id)!; s.splice(s.indexOf(l) + (w === 'up' ? 1 : 0), 0, ...moving); }
      app.commit('Reorder layers');
    };
    r.ondragend = () => { drag = []; };
    r.oncontextmenu = e => { e.preventDefault(); if (!on) { d.active = [l.id]; app.emit('layers', 'ui'); } const m = menuOf(cmd, ['dup', 'del', '-', 'fx', 'clip', 'mr', 'smart', 'rast', '-', 'fxcopy', 'fxpaste', '-', 'group', 'merge', 'flat']), p = popover(r, m); p.style.left = Math.min(e.clientX, innerWidth - p.offsetWidth - 8) + 'px'; p.style.top = Math.min(e.clientY, innerHeight - p.offsetHeight - 8) + 'px'; };
    return r;
  };
  const copy = (c: HTMLCanvasElement) => { const n = document.createElement('canvas'); n.width = c.width; n.height = c.height; n.getContext('2d')!.drawImage(c, 0, 0); return n; };
  const rename = (l: Layer, el: HTMLElement) => { const i = h('input', { type: 'text', class: 'rn', 'aria-label': 'Layer name' }); i.value = l.name; el.replaceWith(i); i.focus(); i.select(); let done = false; const fin = (ok: boolean) => { if (done) return; done = true; i.replaceWith(el); if (ok && i.value.trim() && i.value !== l.name) { l.name = i.value.trim(); app.commit('Rename layer'); } else app.emit('layers'); }; i.onblur = () => fin(true); i.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); }; };
  const draw = () => {
    const d = app.doc, l = d?.primary; const rows: HTMLElement[] = [], rec = (ls: Layer[], k: number) => { for (let i = ls.length - 1; i >= 0; i--) { rows.push(row(ls[i], k)); if (ls[i].children && ls[i].open) rec(ls[i].children!, k + 1); } };
    if (list.querySelector('.rn')) return;
    if (d) rec(d.layers, 0); const st = list.scrollTop; list.replaceChildren(...rows); list.scrollTop = st;
    const opts = l?.kind === 'group' ? ['pass through', ...BLENDS] : [...BLENDS]; if (blend.options.length !== opts.length) blend.replaceChildren(...opts.map(b => h('option', { value: b, text: b[0].toUpperCase() + b.slice(1) })));
    head.inert = !l; head.classList.toggle('dis', !l); blend.value = l?.blend ?? 'normal'; op.set(Math.round((l?.opacity ?? 1) * 100)); fill.set(Math.round((l?.fill ?? 1) * 100)); lockA.classList.toggle('on', !!l?.lockAlpha); lock.classList.toggle('on', !!l?.locked);
  };
  const head = h('div', { class: 'lyhead' }, h('div', { class: 'row' }, blend, lockA, lock), op.el, fill.el);
  const adj = iconBtn('half', 'New adjustment layer', () => popover(adj, menuOf(cmd, ['fs', 'fg', '-', ...ADJUST.map(a => 'al:' + a.id)])));
  const msk = iconBtn('mask', 'Add mask (from the selection if there is one)', () => void cmd.run(app.doc?.sel ? 'ms' : 'mr'));
  app.on(['layers', 'docs'], draw); draw();
  return h('div', { class: 'pn lypanel' }, head, list, h('div', { class: 'lyfoot' }, iconBtn('fx', 'Layer style', () => void cmd.run('fx')), msk, adj, iconBtn('folder', 'Group', () => void cmd.run('group')), iconBtn('plus', 'New layer', () => void cmd.run('nl')), iconBtn('trash', 'Delete', () => void cmd.run('del'))));
}
export function menuOf(cmd: Commands, items: import('./commands').MenuItem[], done: () => void = closePopover): HTMLElement {
  return h('div', { class: 'menu', role: 'menu' }, ...items.map(it => {
    if (it === '-') return h('hr');
    if (typeof it !== 'string') { const sub = h('div', { class: 'sub' }), b = h('div', { class: 'hassub', role: 'menuitem', tabindex: -1 }, h('span', { text: it.label }), icon('caret', 13), sub); const fillSub = () => { if (!sub.firstChild) sub.append(menuOf(cmd, it.items, done)); sub.classList.remove('flip'); const r = sub.getBoundingClientRect(); if (r.right > innerWidth) sub.classList.add('flip'); sub.style.top = ''; const q = sub.getBoundingClientRect(); if (q.bottom > innerHeight - 6) sub.style.top = Math.max(-b.getBoundingClientRect().top + 6, innerHeight - 6 - q.bottom) + 'px'; }; b.onpointerenter = fillSub; b.onclick = fillSub; return b; }
    const c = cmd.map.get(it)!; const on = cmd.enabled(c);
    return h('button', { type: 'button', role: 'menuitem', disabled: !on, onclick: () => { done(); void cmd.run(it); } }, h('span', { class: 'ck' }, c.check && on && c.check() ? icon('check', 13) : null), h('span', { text: c.label }), c.sc ? h('kbd', { text: cmdSc(c.sc) }) : null);
  }));
}
const cmdSc = (s: string) => scText(s.split(' ')[0]);

// ---- properties ----
const SHAPE_COMMON: ParamDef[] = [B('hasFill', 'Fill'), C('fill', 'Fill color', '#000000'), B('hasStroke', 'Stroke'), C('stroke', 'Stroke color', '#000000'), R('strokeWidth', 'Stroke width', 1, 200, 4, 1, 'px'), R('dash', 'Dash', 0, 200, 0, 1, 'px')];
export function propsPanel(app: App, cmd: Commands): HTMLElement {
  const el = h('div', { class: 'pn props' }); let key = '', form: Field<Params> | null = null, vals: () => Params = () => ({});
  const sect = (t: string, ...k: HTMLElement[]) => h('div', { class: 'psec' }, h('div', { class: 'sec', text: t }), ...k);
  const shapeVals = (s: ShapeProps): Params => ({ ...s, hasFill: !!s.fill, fill: s.fill ?? '#000000', hasStroke: !!s.stroke, stroke: s.stroke ?? '#000000' });
  const draw = () => {
    const d = app.doc, l = d?.primary; if (!d || !l) { key = ''; form = null; el.replaceChildren(h('p', { class: 'dim pad', text: d ? 'Select a layer to see its properties.' : 'No document open.' })); return; }
    const k = [l.id, l.kind, l.adjust?.type, l.shape?.type, l.fillp?.type, l.filters.map(f => f.type + f.enabled).join(), l.fx && Object.entries(l.fx).map(([a, b]) => a + b.on).join(), !!l.mask, d.onMask, d.active.length, l.filters.length].join('|');
    if (k === key) { if (form && !el.contains(document.activeElement)) form.set(vals()); pos(); return; }
    key = k; form = null; const out: HTMLElement[] = [], F = (ps: ParamDef[], v: () => Params, set: (p: Params) => void, label: string) => { vals = v; form = paramForm(ps, v(), (p, f) => { const L = app.doc?.get(l.id); if (!L) return; set(p); if (f) app.commit(label, label + l.id); else app.invalidate(); }); return form.el; };
    const cur = () => app.doc!.get(l.id)!;
    if (l.adjust) { const a = adjustDef(l.adjust.type)!; out.push(sect(a.name, a.params.length ? F(a.params, () => cur().adjust!.params, p => { cur().adjust = { ...cur().adjust!, params: p }; }, a.name) : h('p', { class: 'dim', text: 'No settings.' }))); }
    if (l.text) out.push(sect('Text', F(TEXT_PARAMS.concat(R('box', 'Box width (0 = none)', 0, 4000, 0, 1, 'px')), () => ({ ...cur().text!, weight: String(cur().text!.weight) }), p => { const q = cur(); q.text = { ...q.text!, ...p, weight: +p.weight } as never; const t = app.tools.get('text') as unknown as TextTool; if (t.editing === q) { t.restyled = true; t.refresh(); } else app.rasterize(q); }, 'Text style')));
    if (l.shape) { const t = l.shape.type, ps = [...(t === 'rect' ? [R('w', 'Width', 1, 8000, 1, 1, 'px'), R('h', 'Height', 1, 8000, 1, 1, 'px'), R('radius', 'Corner radius', 0, 1000, 0, 1, 'px')] : t === 'ellipse' ? [R('w', 'Width', 1, 8000, 1, 1, 'px'), R('h', 'Height', 1, 8000, 1, 1, 'px')] : t === 'polygon' ? [R('sides', 'Sides', 3, 50, 6)] : t === 'star' ? [R('sides', 'Points', 3, 50, 5), R('inner', 'Inner radius', 5, 95, 45, 1, '%')] : []), ...SHAPE_COMMON];
      out.push(sect('Shape', F(ps, () => shapeVals(cur().shape!), p => { const q = cur(); q.shape = { ...q.shape!, w: p.w, h: p.h, radius: p.radius, sides: p.sides, inner: p.inner, strokeWidth: p.strokeWidth, dash: p.dash, fill: p.hasFill ? p.fill : null, stroke: p.hasStroke ? p.stroke : null }; app.rasterize(q); }, 'Shape style'))); }
    if (l.fillp) out.push(sect('Fill', F(l.fillp.type === 'solid' ? [C('color', 'Color', '#000000')] : [{ key: 'stops', label: 'Gradient', type: 'gradient' }, O('style', 'Style', ['linear', 'radial', 'angle', 'reflected']), R('angle', 'Angle', -180, 180, 90, 1, '°'), R('scale', 'Scale', 10, 200, 100, 1, '%')], () => cur().fillp!, p => { const q = cur(); q.fillp = { ...q.fillp!, ...p } as never; app.rasterize(q); }, 'Edit fill')));
    if (l.filters.length) out.push(sect('Smart filters', ...l.filters.map((f, i) => { const c = h('input', { type: 'checkbox', 'aria-label': 'Enable filter' }); c.checked = f.enabled; c.onchange = () => { cur().filters = cur().filters.map((q, j) => j === i ? { ...q, enabled: c.checked } : q); app.commit('Toggle filter'); }; return h('div', { class: 'item' }, c, h('button', { type: 'button', class: 'lnk', text: filterDef(f.type)?.name ?? f.type, title: 'Edit', onclick: () => { if (filterDef(f.type)?.params.length) filterDialog(app, f.type, i); } }), iconBtn('trash', 'Remove filter', () => { cur().filters = cur().filters.filter((_, j) => j !== i); app.commit('Remove filter'); })); })));
    if (l.fx && Object.keys(l.fx).length) out.push(sect('Layer style', ...FX.filter(f => l.fx![f.id]).map(f => { const c = h('input', { type: 'checkbox', 'aria-label': 'Enable ' + f.name }); c.checked = l.fx![f.id].on; c.onchange = () => { cur().fx = { ...cur().fx!, [f.id]: { ...cur().fx![f.id], on: c.checked } }; app.commit('Toggle style'); }; return h('div', { class: 'item' }, c, h('button', { type: 'button', class: 'lnk', text: f.name, onclick: () => fxDialog(app, f.id) }), iconBtn('trash', 'Remove ' + f.name, () => { const { [f.id]: _, ...rest } = cur().fx!; cur().fx = Object.keys(rest).length ? rest : null; app.commit('Remove style'); })); })));
    if (l.mask) { const m = h('input', { type: 'checkbox' }), k2 = h('input', { type: 'checkbox' }); m.checked = l.mask.enabled; k2.checked = l.mask.linked; m.onchange = () => { app.doc!.setMask(cur(), { enabled: m.checked }); app.commit('Toggle mask'); }; k2.onchange = () => { app.doc!.setMask(cur(), { linked: k2.checked }); app.commit('Link mask'); };
      out.push(sect('Mask', h('p', { class: 'dim', text: d.onMask ? 'Painting on the mask: black hides, white reveals.' : 'Click the mask thumbnail to paint on it.' }), h('label', { class: 'f bool' }, m, h('span', { text: 'Enabled' })), h('label', { class: 'f bool' }, k2, h('span', { text: 'Moves with layer' })), h('div', { class: 'row wrap' }, ...['mi', 'ma', 'md'].map(i => h('button', { class: 'btn sm', type: 'button', text: cmd.map.get(i)!.label, onclick: () => void cmd.run(i) }))))); }
    if (l.kind !== 'adjust' && l.kind !== 'fill') {
      const ns = ['X', 'Y', 'W', 'H'].map(n => { const i = h('input', { type: 'number', 'aria-label': n, step: 1 }); i.readOnly = n === 'W' || n === 'H'; return i; });
      const mv = () => { const q = cur(), b = ops.contentBounds(q, app.doc!), dx = (ns[0].valueAsNumber || 0) - b.x, dy = (ns[1].valueAsNumber || 0) - b.y; if (dx || dy) { ops.moveLayers(app, [q], dx, dy); app.commit('Move'); } }; ns[0].onchange = mv; ns[1].onchange = mv;
      pos = () => { const q = app.doc?.primary; if (!q || el.contains(document.activeElement)) return; const b = ops.contentBounds(q, app.doc!);[b.x, b.y, b.w, b.h].forEach((v, i) => { ns[i].value = String(Math.round(v)); }); };
      out.push(sect('Position', h('div', { class: 'xywh' }, ...ns.flatMap((n, i) => [h('span', { text: 'XYWH'[i] }), n]))), sect('Align', h('div', { class: 'row wrap' }, ...[['left', 'Left'], ['hcenter', 'Center'], ['right', 'Right'], ['top', 'Top'], ['vcenter', 'Middle'], ['bottom', 'Bottom']].map(([a, t]) => h('button', { class: 'btn sm', type: 'button', text: t, onclick: () => void cmd.run('al-' + a) })))));
    } else pos = () => {};
    el.replaceChildren(...out); pos();
  };
  let pos = () => {};
  app.on(['ui', 'layers', 'docs'], draw); draw();
  return el;
}

// ---- history ----
export function historyPanel(app: App): HTMLElement {
  const el = h('div', { class: 'pn hist', role: 'listbox', 'aria-label': 'History' });
  const draw = () => { const d = app.doc; el.replaceChildren(...(d?.history ?? []).map((e, i) => h('button', { type: 'button', class: 'hi' + (i === d!.index ? ' on' : i > d!.index ? ' fut' : ''), text: e.label, onclick: () => { app.tool.commit?.(); d!.goto(i); app.changed(); } }))); el.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); };
  app.on(['ui', 'docs'], draw); draw(); return el;
}

// ---- color and histogram ----
export function colorPanel(app: App): HTMLElement {
  let which: 'fg' | 'bg' = 'fg'; const p = colorPicker(app.fg, c => app.setColor(which, c)), a = h('button', { type: 'button', class: 'sw on', 'aria-label': 'Foreground color', title: 'Foreground' }), b = h('button', { type: 'button', class: 'sw', 'aria-label': 'Background color', title: 'Background' });
  const draw = () => { a.style.background = app.fg; b.style.background = app.bg; a.classList.toggle('on', which === 'fg'); b.classList.toggle('on', which === 'bg'); p.set(app[which]); };
  a.onclick = () => { which = 'fg'; draw(); }; b.onclick = () => { which = 'bg'; draw(); }; app.on('color', draw); draw();
  return h('div', { class: 'pn colr' }, h('div', { class: 'sws' }, a, b, iconBtn('swap', 'Swap colors (X)', () => app.swapColors())), p.el);
}
export function histogramPanel(app: App): HTMLElement {
  const c = h('canvas', { width: 512, height: 200, class: 'curve flat' }), g = c.getContext('2d')!, info = h('div', { class: 'dim mono' }); let t = 0, last: Uint32Array[] | null = null, stale = true;
  const calc = () => {
    const d = app.doc; if (!d) return last = null; const k = Math.min(1, 384 / Math.max(d.w, d.h)), px = imageData(app.comp.render(d, undefined, k)).data, o = [0, 1, 2, 3].map(() => new Uint32Array(256));
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 8) { o[0][px[i]]++; o[1][px[i + 1]]++; o[2][px[i + 2]]++; o[3][Math.round(px[i] * .299 + px[i + 1] * .587 + px[i + 2] * .114)]++; } stale = false; return last = o;
  };
  histSource.get = () => stale ? calc() : last;
  const draw = () => {
    if (!c.offsetParent) return; const hs = histSource.get(); g.clearRect(0, 0, 512, 200); if (!hs) { info.textContent = ''; return; } const m = Math.max(1, ...hs.slice(0, 3).map(a => [...a].sort((p, q) => p - q)[250])); g.globalCompositeOperation = 'lighter';
    ['#a33', '#3a3', '#36c'].forEach((col, j) => { g.fillStyle = col; g.beginPath(); g.moveTo(0, 200); hs[j].forEach((v, i) => g.lineTo(i * 2.008, 200 - Math.min(1, v / m) * 195)); g.lineTo(512, 200); g.fill(); }); g.globalCompositeOperation = 'source-over';
    let n = 0, s = 0, q = 0; hs[3].forEach((v, i) => { n += v; s += v * i; q += v * i * i; }); const mean = s / (n || 1); info.textContent = `Mean ${mean.toFixed(1)}   Std dev ${Math.sqrt(Math.max(0, q / (n || 1) - mean * mean)).toFixed(1)}   Clipped ${((hs[3][0] + hs[3][255]) / (n || 1) * 100).toFixed(1)}%`;
  };
  app.on(['ui', 'docs'], () => { stale = true; clearTimeout(t); t = window.setTimeout(draw, 250); });
  const el = h('div', { class: 'pn' }, c, info); el.addEventListener('shown', draw); return el;
}
