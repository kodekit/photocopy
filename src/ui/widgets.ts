import type { GradStop, Params } from '../core/types';
import type { ParamDef } from '../gpu/params';
import { R } from '../gpu/params';
import { LEVELS0, gradAt, parseCube, spline, type Curve, type LevelsCh } from '../gpu/adjust';
import { hex, hsv2rgb, parseHex, rgb, rgb2hsv, type RGB } from '../core/color';
import { clamp } from '../core/geom';
import { pickFile } from '../io/files';
import { dragOn, h, popover } from './dom';
import { fontList, loadFontFile, loadSystemFonts } from './fonts';

export interface Field<T = any> { el: HTMLElement; set(v: T): void }
type Change<T = any> = (v: T, final: boolean) => void;
/** Supplies histograms to the curves and levels widgets. */
export const histSource: { get: () => Uint32Array[] | null } = { get: () => null };

export function range(d: ParamDef, v: number, on: Change<number>): Field<number> {
  const min = d.min!, max = d.max!, step = d.step ?? 1, pow = min >= 0 && max >= 200 && (d.unit === 'px') ? 2.5 : 1, N = 1000;
  const toS = (x: number) => N * Math.pow((clamp(x, min, max) - min) / (max - min), 1 / pow), toV = (s: number) => { const x = min + (max - min) * Math.pow(s / N, pow); return +(Math.round(x / step) * step).toFixed(4); };
  const s = h('input', { type: 'range', min: 0, max: N, step: pow === 1 ? N * step / (max - min) : 1, 'aria-label': d.label }), n = h('input', { type: 'number', min, max, step, 'aria-label': d.label });
  const paint = (x: number) => { s.value = String(toS(x)); n.value = String(x); };
  s.oninput = () => { const x = toV(+s.value); n.value = String(x); on(x, false); }; s.onchange = () => on(toV(+s.value), true); s.ondblclick = () => { paint(d.def); on(d.def, true); };
  n.onchange = () => { const x = clamp(Number.isFinite(n.valueAsNumber) ? n.valueAsNumber : d.def, min, max); paint(x); on(x, true); };
  n.onkeydown = e => { if (e.key === 'Enter') { n.blur(); e.stopPropagation(); } };
  paint(v);
  return { el: h('label', { class: 'f range', title: 'Double-click the slider to reset' }, h('span', { text: d.label }), s, h('span', { class: 'num' }, n, d.unit ? h('i', { text: d.unit }) : null)), set: paint };
}
export function select(label: string, opts: readonly string[], v: string, on: Change<string>): Field<string> {
  const cap = (s: string) => ({ png: 'PNG', jpeg: 'JPEG', webp: 'WebP' } as Record<string, string>)[s] ?? s[0].toUpperCase() + s.slice(1), s = h('select', { 'aria-label': label }, ...opts.map(o => h('option', { value: o, text: cap(o) }))); s.value = v; s.onchange = () => on(s.value, true);
  return { el: h('label', { class: 'f' }, h('span', { text: label }), s), set: x => { s.value = x; } };
}
export function toggle(label: string, v: boolean, on: Change<boolean>): Field<boolean> {
  const c = h('input', { type: 'checkbox' }); c.checked = v; c.onchange = () => on(c.checked, true);
  return { el: h('label', { class: 'f bool' }, c, h('span', { text: label })), set: x => { c.checked = x; } };
}

/** HSV square + hue strip + hex/RGB entry. */
export function colorPicker(v: string, on: Change<string>): Field<string> {
  let [H, S, V] = rgb2hsv(rgb(v));
  const sv = h('div', { class: 'sv' }, h('b')), hu = h('div', { class: 'hue' }, h('b')), hx = h('input', { type: 'text', maxlength: 7, 'aria-label': 'Hex color', spellcheck: false }), ns = ['R', 'G', 'B'].map(c => h('input', { type: 'number', min: 0, max: 255, 'aria-label': c }));
  const cur = () => hex(hsv2rgb([H, S, V]));
  const paint = () => { sv.style.background = `linear-gradient(#0000,#000),linear-gradient(90deg,#fff,${hex(hsv2rgb([H, 1, 1]))})`; (sv.firstChild as HTMLElement).style.cssText = `left:${S * 100}%;top:${(1 - V) * 100}%`; (hu.firstChild as HTMLElement).style.left = H / 3.6 + '%'; const c = cur(); if (document.activeElement !== hx) hx.value = c; const r = rgb(c); ns.forEach((n, i) => { if (document.activeElement !== n) n.value = String(r[i]); }); };
  const emit = (f: boolean) => { paint(); on(cur(), f); }, put = (c: RGB) => { const n = rgb2hsv(c); if (n[1]) H = n[0]; S = n[1]; V = n[2]; };
  dragOn(sv, (x, y) => { S = clamp(x / sv.clientWidth, 0, 1); V = 1 - clamp(y / sv.clientHeight, 0, 1); emit(false); }, () => emit(true));
  dragOn(hu, x => { H = clamp(x / hu.clientWidth, 0, .9999) * 360; emit(false); }, () => emit(true));
  hx.oninput = () => { const c = parseHex(hx.value); if (c) { put(c); emit(true); } }; hx.onblur = paint;
  ns.forEach(n => n.oninput = () => { put(ns.map(q => clamp(q.valueAsNumber || 0, 0, 255)) as RGB); emit(true); });
  const E = (window as unknown as { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
  const el = h('div', { class: 'cp' }, sv, hu, h('div', { class: 'row' }, hx, ...ns, E ? h('button', { class: 'btn sm', type: 'button', text: 'Pick', title: 'Pick from anywhere on screen', onclick: () => void new E().open().then(r => { put(rgb(r.sRGBHex)); emit(true); }, () => {}) }) : null));
  paint();
  return { el, set: x => { if (x !== cur()) { put(rgb(x)); paint(); } } };
}
export function color(label: string, v: string, on: Change<string>): Field<string> {
  const b = h('button', { class: 'swatch', type: 'button', 'aria-label': label, title: label }); let c = v; const paint = () => { b.style.background = c; };
  b.onclick = () => popover(b, colorPicker(c, (x, f) => { c = x; paint(); on(x, f); }).el); paint();
  return { el: h('div', { class: 'f' }, h('span', { text: label }), b), set: x => { c = x; paint(); } };
}

const CH = ['rgb', 'r', 'g', 'b'] as const, CC = { rgb: '#d8dbe2', r: '#ff6b6b', g: '#58d68d', b: '#6ba8ff' };
function drawHist(g: CanvasRenderingContext2D, ch: typeof CH[number], W: number, H: number) {
  const hs = histSource.get(); if (!hs) return; const a = ch === 'rgb' ? hs[3] : hs[CH.indexOf(ch) - 1], s = [...a].sort((p, q) => p - q), m = Math.max(1, s[250]);
  g.fillStyle = 'rgba(255,255,255,.13)'; g.beginPath(); g.moveTo(0, H); for (let i = 0; i < 256; i++) g.lineTo(i / 255 * W, H - Math.min(1, a[i] / m) * H); g.lineTo(W, H); g.fill();
}
const chTabs = (cur: () => string, set: (c: typeof CH[number]) => void) => { const bs = CH.map(c => h('button', { type: 'button', class: 'tab' + (c === cur() ? ' on' : ''), text: c.toUpperCase(), onclick: () => { set(c); bs.forEach((b, i) => b.classList.toggle('on', CH[i] === c)); } })); return h('div', { class: 'tabs sm' }, ...bs); };
function curves(v: Record<string, Curve>, on: Change): Field {
  const W = 232, H = 180, c = h('canvas', { width: W * 2, height: H * 2, class: 'curve', title: 'Click to add a point, drag to move, double-click or drag out to remove' }), g = c.getContext('2d')!; let ch: typeof CH[number] = 'rgb', sel = -1;
  const draw = () => {
    g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, W, H); drawHist(g, ch, W, H); g.strokeStyle = 'rgba(255,255,255,.1)'; g.lineWidth = 1; g.beginPath(); for (let i = 1; i < 4; i++) { g.moveTo(W * i / 4, 0); g.lineTo(W * i / 4, H); g.moveTo(0, H * i / 4); g.lineTo(W, H * i / 4); } g.stroke();
    for (const k of [...CH].reverse()) { if (k !== ch && v[k].length === 2 && v[k][0][1] === 0 && v[k][1][1] === 255) continue; const f = spline(v[k]); g.strokeStyle = CC[k]; g.globalAlpha = k === ch ? 1 : .35; g.lineWidth = 1.5; g.beginPath(); for (let x = 0; x <= W; x++) g.lineTo(x, H - f(x / W * 255) / 255 * H); g.stroke(); } g.globalAlpha = 1;
    v[ch].forEach((p, i) => { g.beginPath(); g.arc(p[0] / 255 * W, H - p[1] / 255 * H, 4, 0, 7); g.fillStyle = i === sel ? '#4c8dff' : '#fff'; g.fill(); });
  };
  const upd = (pts: Curve, f: boolean) => { v = { ...v, [ch]: pts }; draw(); on(v, f); }; let gone = false;
  dragOn(c, (x, y, _, first) => {
    const k = W / c.clientWidth, X = clamp(x * k / W * 255, 0, 255), Y = clamp(255 - y * (H / c.clientHeight) / H * 255, 0, 255); let p = [...v[ch]];
    if (first) { gone = false; sel = p.findIndex(q => Math.hypot((q[0] - X) * W / 255, (q[1] - Y) * H / 255) < 10); if (sel < 0) { p.push([X, Y]); p.sort((a, b) => a[0] - b[0]); sel = p.findIndex(q => q[0] === X); } else { draw(); return; } }
    else { if (gone) return; if ((y < -25 || y > c.clientHeight + 25) && p.length > 2) { p.splice(sel, 1); gone = true; sel = -1; return upd(p, false); } const lo = sel ? p[sel - 1][0] + 1 : 0, hi = sel < p.length - 1 ? p[sel + 1][0] - 1 : 255; p[sel] = [clamp(X, lo, hi), Y]; }
    upd(p, false);
  }, () => on(v, true));
  c.ondblclick = () => { if (sel >= 0 && v[ch].length > 2) { const p = [...v[ch]]; p.splice(sel, 1); sel = -1; upd(p, true); } };
  draw();
  return { el: h('div', {}, chTabs(() => ch, k => { ch = k; sel = -1; draw(); }), c, h('button', { class: 'btn sm', type: 'button', text: 'Reset channel', onclick: () => { sel = -1; upd([[0, 0], [255, 255]], true); } })), set: x => { v = x; draw(); } };
}
function levels(v: Record<string, LevelsCh>, on: Change): Field {
  const W = 232, H = 80, c = h('canvas', { width: W * 2, height: H * 2, class: 'curve flat' }), g = c.getContext('2d')!, box = h('div'); let ch: typeof CH[number] = 'rgb';
  const P: [keyof LevelsCh, string, number, number, number][] = [['ib', 'Input black', 0, 253, 1], ['g', 'Gamma', .1, 9.99, .01], ['iw', 'Input white', 2, 255, 1], ['ob', 'Output black', 0, 255, 1], ['ow', 'Output white', 0, 255, 1]]; let fs: Field[] = [];
  const draw = () => { g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, W, H); drawHist(g, ch, W, H); const l = v[ch]; g.lineWidth = 1; for (const [x, col] of [[l.ib, '#111'], [l.iw, '#fff'], [l.ib + (l.iw - l.ib) * Math.pow(.5, l.g), '#999']] as const) { g.strokeStyle = col === '#111' ? '#4c8dff' : col; g.beginPath(); g.moveTo(x / 255 * W, 0); g.lineTo(x / 255 * W, H); g.stroke(); } };
  const build = () => { fs = P.map(([k, n, a, b, s]) => range(R(k, n, a, b, LEVELS0[k], s), v[ch][k], (x, f) => { const l = { ...v[ch], [k]: x }; if (k === 'ib') l.ib = Math.min(x, l.iw - 2); if (k === 'iw') l.iw = Math.max(x, l.ib + 2); v = { ...v, [ch]: l }; draw(); on(v, f); })); box.replaceChildren(...fs.map(f => f.el)); };
  build(); draw();
  return { el: h('div', {}, chTabs(() => ch, k => { ch = k; build(); draw(); }), c, box), set: x => { v = x; P.forEach(([k], i) => fs[i].set(v[ch][k])); draw(); } };
}
export const gradCss = (s: GradStop[]) => `linear-gradient(90deg,${Array.from({ length: 17 }, (_, i) => { const c = gradAt(s, i / 16); return `rgba(${c[0]},${c[1]},${c[2]},${c[3]}) ${i * 6.25}%`; }).join()}),repeating-conic-gradient(#999 0 25%,#ccc 0 50%) 0 0/10px 10px`;
const PRESETS: GradStop[][] = [['#000000', '#ffffff'], ['#1a2a6c', '#b21f1f', '#fdbb2d'], ['#0f2027', '#2c5364'], ['#fc466b', '#3f5efb'], ['#f6d365', '#fda085'], ['#11998e', '#38ef7d'], ['#231942', '#9f86c0', '#e0b1cb'], ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ff0000']].map(c => c.map((color, i) => ({ pos: i / (c.length - 1), color, alpha: 1 })));
function gradient(v: GradStop[], on: Change): Field {
  const bar = h('div', { class: 'gbar', title: 'Click to add a stop, drag to move, drag away to remove' }), ed = h('div'); let sel = 0;
  const paint = () => { bar.style.background = gradCss(v); bar.replaceChildren(...v.map((s, i) => h('b', { class: i === sel ? 'on' : '', style: `left:${s.pos * 100}%;background:${s.color}` }))); };
  const edit = () => { const s = v[sel]; if (!s) return; ed.replaceChildren(color('Stop color', s.color, (c, f) => put({ color: c }, f)).el, range(R('a', 'Opacity', 0, 100, 100, 1, '%'), Math.round(s.alpha * 100), (a, f) => put({ alpha: a / 100 }, f)).el, range(R('p', 'Position', 0, 100, 0, .5, '%'), +(s.pos * 100).toFixed(1), (p, f) => put({ pos: p / 100 }, f)).el); };
  const put = (p: Partial<GradStop>, f: boolean) => { v = v.map((s, i) => i === sel ? { ...s, ...p } : s); paint(); on(v, f); };
  dragOn(bar, (x, y, _, first) => {
    const p = clamp(x / bar.clientWidth, 0, 1);
    if (first) { sel = v.findIndex(s => Math.abs(s.pos - p) * bar.clientWidth < 8); if (sel < 0) { const c = gradAt(v, p); v = [...v, { pos: p, color: hex([c[0], c[1], c[2]]), alpha: c[3] }]; sel = v.length - 1; on(v, false); } paint(); edit(); return; }
    if (Math.abs(y - 10) > 50 && v.length > 2) { v = v.filter((_, i) => i !== sel); sel = 0; paint(); edit(); on(v, false); return; } put({ pos: p }, false);
  }, () => { edit(); on(v, true); });
  paint(); edit();
  const ps = h('div', { class: 'gpre' }, ...PRESETS.map(p => h('button', { type: 'button', 'aria-label': 'Gradient preset', style: `background:${gradCss(p)}`, onclick: () => { v = p; sel = 0; paint(); edit(); on(v, true); } })));
  return { el: h('div', { class: 'grad' }, bar, ps, ed), set: x => { v = x; sel = Math.min(sel, v.length - 1); paint(); edit(); } };
}
function font(label: string, v: string, on: Change<string>): Field<string> {
  const i = h('input', { type: 'text', list: 'fonts', 'aria-label': label, spellcheck: false }); i.value = v; i.onchange = () => { if (i.value.trim()) on(i.value.trim(), true); };
  i.onfocus = () => i.select(); i.onkeydown = e => { if (e.key === 'Enter') { i.blur(); e.stopPropagation(); } };
  const dl = () => { let d = document.getElementById('fonts'); if (!d) document.body.append(d = h('datalist', { id: 'fonts' })); d.replaceChildren(...fontList().map(f => h('option', { value: f }))); }; dl();
  const more = h('button', { class: 'btn sm', type: 'button', text: 'Add…', title: 'Use installed fonts or load a font file', onclick: () => popover(more, h('div', { class: 'menu' },
    'queryLocalFonts' in window ? h('button', { type: 'button', text: 'Use fonts installed on this computer', onclick: () => void loadSystemFonts().then(dl) }) : null,
    h('button', { type: 'button', text: 'Load font file (TTF, OTF, WOFF)', onclick: () => void pickFile('.ttf,.otf,.woff,.woff2', true).then(async fs => { for (const f of fs) { const n = await loadFontFile(f); i.value = n; on(n, true); } dl(); }) }))) });
  return { el: h('label', { class: 'f' }, h('span', { text: label }), h('span', { class: 'row' }, i, more)), set: x => { i.value = x; } };
}
function cube(v: { n: number } | null, on: Change): Field {
  const s = h('span', { class: 'dim' }), paint = () => { s.textContent = v ? `${v.n}³ LUT loaded` : 'No file'; }; paint();
  return { el: h('div', { class: 'f' }, h('button', { class: 'btn sm', type: 'button', text: 'Load .cube…', onclick: () => void pickFile('.cube').then(async ([f]) => { if (!f) return; try { v = parseCube(await f.text()); paint(); on(v, true); } catch (e) { s.textContent = (e as Error).message; } }) }), s), set: x => { v = x; paint(); } };
}

/** Form for a parameter list. Emits a fresh params object on every change. */
export function paramForm(ps: ParamDef[], v: Params, on: Change<Params>, compact = false): Field<Params> {
  const fs: [string, Field][] = [], el = h('div', { class: compact ? 'form compact' : 'form' });
  for (const p of ps) {
    if (p.type === 'section') { el.append(h('div', { class: 'sec', text: p.label })); continue; }
    const c: Change = (x, f) => { v = { ...v, [p.key]: x }; on(v, f); }, x = v[p.key] ?? p.def;
    const f = p.type === 'range' ? range(p, x, c) : p.type === 'select' ? select(p.label, p.options!, String(x), c) : p.type === 'bool' ? toggle(p.label, x, c) : p.type === 'color' ? color(p.label, x, c) : p.type === 'curves' ? curves(x, c) : p.type === 'levels' ? levels(x, c) : p.type === 'gradient' ? gradient(x, c) : p.type === 'font' ? font(p.label, x, c) : cube(x, c);
    fs.push([p.key, f]); el.append(f.el);
  }
  return { el, set: x => { v = x; for (const [k, f] of fs) if (x[k] !== undefined) f.set(x[k]); } };
}
