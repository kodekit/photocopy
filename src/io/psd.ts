import { readPsd, writePsdUint8Array, type Layer as PL, type Psd, type Color, type PixelData, type LayerEffectsInfo, type AdjustmentLayer, type BezierPath, type ColorStop, type OpacityStop } from 'ag-psd';
import type { App } from '../app';
import { Doc, newLayer } from '../core/doc';
import { BLENDS, type Blend, type Effects, type GradStop, type Layer, type Params, type SubPath } from '../core/types';
import type { Mat3 } from '../core/geom';
import { IDENT, translate, mul } from '../core/geom';
import { hex, rgb, type RGB } from '../core/color';
import { fromImageData, imageData, makeCanvas, trim } from '../core/pixels';
import { layoutText, mapPaths, pathBounds, shapePaths, textFrame } from '../core/raster';
import { FX } from '../gpu/effects';
import { adjustDef, LEVELS0 } from '../gpu/adjust';
import { defaults } from '../gpu/params';
import { renderLayers } from '../ops';

const toCanvas = (p: PixelData): HTMLCanvasElement => {
  const { data, width, height } = p; let d: Uint8ClampedArray<ArrayBuffer>;
  if (data instanceof Uint16Array) { d = new Uint8ClampedArray(data.length); for (let i = 0; i < d.length; i++) d[i] = data[i] >> 8; }
  // 32-bit PSDs are linear light.
  else if (data instanceof Float32Array) { d = new Uint8ClampedArray(data.length); for (let i = 0; i < d.length; i++) d[i] = (i & 3) === 3 ? data[i] * 255 : 255 * Math.pow(Math.max(0, data[i]), 1 / 2.2); }
  else d = new Uint8ClampedArray(data as Uint8ClampedArray<ArrayBuffer>);
  return fromImageData(new ImageData(d, width, height));
};
const col = (c: Color | undefined, d = '#000000'): string => {
  if (!c) return d;
  if ('r' in c) return hex([c.r, c.g, c.b]);
  if ('fr' in c) return hex([c.fr * 255, c.fg * 255, c.fb * 255]);
  if ('c' in c) return hex([c.c, c.m, c.y].map(v => 255 * (1 - Math.min(1, v / 255)) * (1 - Math.min(1, c.k / 255))) as RGB);
  if ('k' in c) return hex([255 - c.k, 255 - c.k, 255 - c.k]);
  return d;
};
const C = (s: string) => { const [r, g, b] = rgb(s); return { r, g, b }; };
const blend = (b: string | undefined): Blend => b === 'pass through' ? b : (BLENDS as readonly string[]).includes(b ?? '') ? b as Blend : 'normal';
const px = (v: { value: number } | undefined, d = 0) => v?.value ?? d, U = (value: number) => ({ units: 'Pixels' as const, value });
const grad = (g: { colorStops?: ColorStop[]; opacityStops?: OpacityStop[] } | undefined): GradStop[] => {
  const cs = g?.colorStops ?? [], os = g?.opacityStops ?? [];
  if (!cs.length) return [{ pos: 0, color: '#000000', alpha: 1 }, { pos: 1, color: '#ffffff', alpha: 1 }];
  const alpha = (t: number) => { const s = [...os].sort((a, b) => a.location - b.location); if (!s.length) return 1; if (t <= s[0].location) return s[0].opacity; for (let i = 1; i < s.length; i++) if (t <= s[i].location) return s[i - 1].opacity + (s[i].opacity - s[i - 1].opacity) * (t - s[i - 1].location) / Math.max(1e-6, s[i].location - s[i - 1].location); return s[s.length - 1].opacity; };
  return cs.map(c => ({ pos: c.location, color: col(c.color), alpha: alpha(c.location) }));
};
const gradOut = (s: GradStop[]) => ({ name: 'Gradient', type: 'solid' as const, smoothness: 1, colorStops: s.map(x => ({ color: C(x.color), location: x.pos, midpoint: .5 })), opacityStops: s.map(x => ({ opacity: x.alpha, location: x.pos, midpoint: .5 })) });

// ---- effects ----
function fxIn(e: LayerEffectsInfo | undefined): Effects | null {
  if (!e) return null;
  const o: Effects = {}, put = (id: string, src: { enabled?: boolean } | undefined, p: Params) => { if (src) o[id] = { ...defaults(FX.find(f => f.id === id)!.params), ...p, on: src.enabled !== false && !e.disabled }; };
  const ds = e.dropShadow?.[0], is = e.innerShadow?.[0], og = e.outerGlow, ig = e.innerGlow, b = e.bevel, sf = e.solidFill?.[0], sa = e.satin, st = e.stroke?.[0], g = e.gradientOverlay?.[0];
  const pct = (v: number | undefined) => Math.round((v ?? 1) * 100);
  put('dropShadow', ds, { blend: blend(ds?.blendMode), color: col(ds?.color), opacity: pct(ds?.opacity), angle: ds?.angle ?? 120, dist: px(ds?.distance), size: px(ds?.size), spread: px(ds?.choke) });
  put('innerShadow', is, { blend: blend(is?.blendMode), color: col(is?.color), opacity: pct(is?.opacity), angle: is?.angle ?? 120, dist: px(is?.distance), size: px(is?.size), choke: px(is?.choke) });
  put('outerGlow', og, { blend: blend(og?.blendMode), color: col(og?.color, '#ffffbe'), opacity: pct(og?.opacity), size: px(og?.size), spread: px(og?.choke) });
  put('innerGlow', ig, { blend: blend(ig?.blendMode), color: col(ig?.color, '#ffffbe'), opacity: pct(ig?.opacity), size: px(ig?.size), choke: px(ig?.choke), src: ig?.source ?? 'edge' });
  put('bevel', b, { size: px(b?.size, 5), depth: b?.strength ?? 100, dir: b?.direction ?? 'up', angle: b?.angle ?? 120, alt: b?.altitude ?? 30, hi: col(b?.highlightColor, '#ffffff'), hiOp: pct(b?.highlightOpacity), lo: col(b?.shadowColor), loOp: pct(b?.shadowOpacity) });
  put('colorOverlay', sf, { blend: blend(sf?.blendMode), color: col(sf?.color), opacity: pct(sf?.opacity) });
  put('satin', sa, { blend: blend(sa?.blendMode), color: col(sa?.color), opacity: pct(sa?.opacity), angle: sa?.angle ?? 19, dist: px(sa?.distance, 11), size: px(sa?.size, 14), inv: sa?.invert ?? true });
  put('stroke', st, { size: px(st?.size, 3), pos: st?.position ?? 'outside', color: col(st?.color), opacity: pct(st?.opacity) });
  put('gradOverlay', g, { blend: blend(g?.blendMode), opacity: pct(g?.opacity), stops: grad(g?.gradient?.type === 'solid' ? g.gradient : undefined), style: ['linear', 'radial', 'angle', 'reflected'].includes(g?.type ?? '') ? g!.type : 'linear', angle: g?.angle ?? 90, scale: g?.scale ?? 100, rev: !!g?.reverse });
  return Object.keys(o).length ? o : null;
}
function fxOut(f: Effects | null): LayerEffectsInfo | undefined {
  if (!f) return undefined;
  const o: LayerEffectsInfo = {}, { dropShadow: d, innerShadow: i, outerGlow: og, innerGlow: ig, bevel: b, colorOverlay: c, satin: s, stroke: st, gradOverlay: g } = f;
  const base = (p: Params & { on: boolean }) => ({ present: true, showInDialog: true, enabled: p.on, blendMode: p.blend, color: p.color && C(p.color), opacity: p.opacity / 100 });
  if (d) o.dropShadow = [{ ...base(d), angle: d.angle, distance: U(d.dist), size: U(d.size), choke: U(d.spread), useGlobalLight: false }];
  if (i) o.innerShadow = [{ ...base(i), angle: i.angle, distance: U(i.dist), size: U(i.size), choke: U(i.choke), useGlobalLight: false }];
  if (og) o.outerGlow = { ...base(og), size: U(og.size), choke: U(og.spread) };
  if (ig) o.innerGlow = { ...base(ig), size: U(ig.size), choke: U(ig.choke), source: ig.src };
  if (b) o.bevel = { present: true, showInDialog: true, enabled: b.on, size: U(b.size), strength: b.depth, direction: b.dir, angle: b.angle, altitude: b.alt, useGlobalLight: false, style: 'inner bevel', technique: 'smooth', highlightBlendMode: 'screen', shadowBlendMode: 'multiply', highlightColor: C(b.hi), shadowColor: C(b.lo), highlightOpacity: b.hiOp / 100, shadowOpacity: b.loOp / 100, soften: U(0) };
  if (c) o.solidFill = [base(c)];
  if (s) o.satin = { ...base(s), angle: s.angle, distance: U(s.dist), size: U(s.size), invert: s.inv };
  if (st) o.stroke = [{ ...base(st), blendMode: 'normal', size: U(st.size), position: st.pos, fillType: 'color' }];
  if (g) o.gradientOverlay = [{ present: true, showInDialog: true, enabled: g.on, blendMode: g.blend, opacity: g.opacity / 100, gradient: gradOut(g.stops), type: g.style, angle: g.angle, scale: g.scale, reverse: g.rev, align: true }];
  return o;
}

// ---- adjustments ----
function adjIn(a: AdjustmentLayer): { type: string; params: Params } | null {
  const P = (type: string, p: Params) => ({ type, params: { ...defaults(adjustDef(type)!.params), ...p } });
  switch (a.type) {
    case 'brightness/contrast': return P('brightness', { b: a.brightness ?? 0, c: a.contrast ?? 0 });
    case 'levels': { const q = (i: number) => { const c = a.channels?.[i]; return c ? { ib: c.shadowInput, iw: c.highlightInput, g: c.midtoneInput, ob: c.shadowOutput, ow: c.highlightOutput } : LEVELS0; }; return P('levels', { levels: { rgb: q(0), r: q(1), g: q(2), b: q(3) } }); }
    case 'curves': { const q = (i: number) => a.channels?.[i]?.length ? a.channels[i].map(p => [p.input, p.output]) : [[0, 0], [255, 255]]; return P('curves', { curves: { rgb: q(0), r: q(1), g: q(2), b: q(3) } }); }
    case 'exposure': return P('exposure', { ev: a.exposure ?? 0, offset: a.offset ?? 0, gamma: a.gamma ?? 1 });
    case 'vibrance': return P('vibrance', { v: a.vibrance ?? 0, s: a.saturation ?? 0 });
    case 'hue/saturation': { const m = a.colorize ? a.colorization : a.master; return P('hue', { h: m?.hue ?? 0, s: a.colorize ? (m?.saturation ?? 50) * 2 - 100 : m?.saturation ?? 0, l: m?.lightness ?? 0, colorize: !!a.colorize }); }
    case 'color balance': { const o: Params = { keep: a.preserveLuminosity !== false };[a.shadows, a.midtones, a.highlights].forEach((v, i) => { o['r' + i] = v?.cyanRed ?? 0; o['g' + i] = v?.magentaGreen ?? 0; o['b' + i] = v?.yellowBlue ?? 0; }); return P('balance', o); }
    case 'black & white': return P('bw', { r: a.reds ?? 40, y: a.yellows ?? 60, g: a.greens ?? 40, c: a.cyans ?? 60, b: a.blues ?? 20, m: a.magentas ?? 80, tint: !!a.useTint, color: col(a.tintColor, '#e1d3b3') });
    case 'photo filter': return P('photo', { color: col(a.color, '#ec8a00'), d: a.density ?? 25, keep: a.preserveLuminosity !== false });
    case 'channel mixer': { const o: Params = { mono: !!a.monochrome };(a.monochrome ? [a.gray, a.gray, a.gray] : [a.red, a.green, a.blue]).forEach((c, i) => { if (c) { o['r' + i] = c.red; o['g' + i] = c.green; o['b' + i] = c.blue; o['k' + i] = c.constant; } }); return P('chmix', o); }
    case 'invert': return P('invert', {});
    case 'posterize': return P('posterize', { n: a.levels ?? 4 });
    case 'threshold': return P('threshold', { t: a.level ?? 128 });
    case 'gradient map': return a.gradientType === 'solid' ? P('gradmap', { stops: grad(a), rev: !!a.reverse }) : null;
    default: return null;
  }
}
function adjOut(type: string, p: Params): AdjustmentLayer | null {
  switch (type) {
    case 'brightness': return { type: 'brightness/contrast', brightness: p.b, contrast: p.c };
    case 'levels': return { type: 'levels', channels: ['rgb', 'r', 'g', 'b'].map(k => { const c = p.levels[k]; return { shadowInput: c.ib, highlightInput: c.iw, midtoneInput: c.g, shadowOutput: c.ob, highlightOutput: c.ow }; }) };
    case 'curves': return { type: 'curves', channels: ['rgb', 'r', 'g', 'b'].map(k => p.curves[k].map((q: number[]) => ({ input: Math.round(q[0]), output: Math.round(q[1]) }))) };
    case 'exposure': return { type: 'exposure', exposure: p.ev, offset: p.offset, gamma: p.gamma };
    case 'vibrance': return { type: 'vibrance', vibrance: p.v, saturation: p.s };
    case 'hue': { const v = { hue: p.h, saturation: p.colorize ? Math.round((p.s + 100) / 2) : p.s, lightness: p.l }, z = { hue: 0, saturation: 0, lightness: 0 }; return { type: 'hue/saturation', colorize: p.colorize, colorization: p.colorize ? v : { hue: 0, saturation: 25, lightness: 0 }, master: p.colorize ? z : v }; }
    case 'balance': { const q = (i: number) => ({ cyanRed: p['r' + i], magentaGreen: p['g' + i], yellowBlue: p['b' + i] }); return { type: 'color balance', shadows: q(0), midtones: q(1), highlights: q(2), preserveLuminosity: p.keep }; }
    case 'bw': return { type: 'black & white', reds: p.r, yellows: p.y, greens: p.g, cyans: p.c, blues: p.b, magentas: p.m, useTint: p.tint, tintColor: C(p.color) };
    case 'photo': return { type: 'photo filter', color: C(p.color), density: p.d, preserveLuminosity: p.keep };
    case 'chmix': { const q = (i: number) => ({ red: p['r' + i], green: p['g' + i], blue: p['b' + i], constant: p['k' + i] }); return { type: 'channel mixer', monochrome: p.mono, red: q(0), green: q(1), blue: q(2), gray: q(0) }; }
    case 'invert': return { type: 'invert' };
    case 'posterize': return { type: 'posterize', levels: p.n };
    case 'threshold': return { type: 'threshold', level: p.t };
    case 'gradmap': { const g = gradOut(p.stops); return { type: 'gradient map', name: 'Custom', gradientType: 'solid', smoothness: 1, reverse: p.rev, colorStops: g.colorStops, opacityStops: g.opacityStops }; }
    default: return null;
  }
}

const pathsIn = (ps: BezierPath[]): SubPath[] => ps.filter(p => p.knots.length).map(p => ({ closed: !p.open, pts: p.knots.map(({ points: q }) => ({ ix: q[0], iy: q[1], x: q[2], y: q[3], ox: q[4], oy: q[5] })) }));

export function importPsd(app: App, name: string, buf: ArrayBuffer): { doc: Doc; notes: string[] } {
  const psd: Psd = readPsd(buf, { useImageData: true, skipThumbnail: true, skipLinkedFilesData: true }), notes = new Set<string>();
  if (Math.max(psd.width, psd.height) > app.comp.g.maxSize) throw new Error(`Document is larger than this GPU's ${app.comp.g.maxSize} px limit`);
  const doc = new Doc(name, psd.width, psd.height);
  const conv = (p: PL): Layer | null => {
    const l = newLayer(p.children ? 'group' : 'raster', p.name || 'Layer', {
      visible: !p.hidden, opacity: p.opacity ?? 1, fill: p.fillOpacity ?? 1, blend: blend(p.blendMode), clip: !!p.clipping, lockAlpha: !!p.transparencyProtected || !!p.protected?.transparency, locked: !!p.protected?.all,
      x: p.left ?? 0, y: p.top ?? 0, open: p.opened !== false, fx: fxIn(p.effects),
    });
    if (p.mask?.imageData || p.mask?.defaultColor !== undefined && p.mask) {
      const m = p.mask, v = m.defaultColor ?? 255, im = m.imageData;
      let c: HTMLCanvasElement; if (im && im.width && im.height) c = toCanvas(im); else { c = makeCanvas(1, 1); const g = c.getContext('2d')!; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(0, 0, 1, 1); }
      l.mask = { canvas: c, x: m.left ?? 0, y: m.top ?? 0, outside: v, enabled: !m.disabled, linked: true };
    }
    if (p.children) { if (l.fx) { notes.add('layer styles on groups'); l.fx = null; } l.children = p.children.map(conv).filter(x => !!x); return l; }
    if (p.adjustment) { const a = adjIn(p.adjustment); if (!a) { notes.add(`"${p.adjustment.type}" adjustment`); return null; } l.kind = 'adjust'; l.adjust = a; return l; }
    l.canvas = p.imageData && p.imageData.width && p.imageData.height ? toCanvas(p.imageData) : makeCanvas(1, 1);
    const f = p.vectorFill, paths = p.vectorMask && !p.vectorMask.disable ? pathsIn(p.vectorMask.paths) : null;
    if (f && !paths && (f.type === 'color' || f.type === 'solid')) {
      l.kind = 'fill'; l.x = l.y = 0;
      l.fillp = f.type === 'color' ? { type: 'solid', color: col(f.color), stops: grad(undefined), style: 'linear', angle: 90, scale: 100 } : { type: 'gradient', color: '#000000', stops: f.reverse ? grad(f).map(s => ({ ...s, pos: 1 - s.pos })) : grad(f), style: ['linear', 'radial', 'angle', 'reflected'].includes(f.style ?? '') ? f.style as 'linear' : 'linear', angle: f.angle ?? 90, scale: f.scale ?? 100 };
      app.rasterize(l, doc);
    } else if (f?.type === 'color' && paths?.length) {
      const s = p.vectorStroke, on = s?.strokeEnabled, had = l.canvas.width > 1;
      l.kind = 'shape'; l.shape = { type: 'path', w: 0, h: 0, radius: 0, sides: 5, inner: 50, paths, fill: s?.fillEnabled === false ? null : col(f.color), stroke: on ? col(s.content?.type === 'color' ? s.content.color : undefined) : null, strokeWidth: px(s?.lineWidth, 1), dash: 0, m: IDENT };
      // Keep Photoshop's own pixels when present; re-render only once the shape is edited.
      if (!had) app.rasterize(l, doc);
    } else if (paths?.length && !l.mask) {
      const b = pathBounds(paths), c = makeCanvas(Math.min(psd.width, b.w + 2), Math.min(psd.height, b.h + 2)), g = c.getContext('2d', { willReadFrequently: true })!; g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
      const x = Math.floor(b.x), y = Math.floor(b.y), t = newLayer('shape', '', { shape: { type: 'path', w: 0, h: 0, radius: 0, sides: 5, inner: 50, paths, fill: '#ffffff', stroke: null, strokeWidth: 0, dash: 0, m: IDENT } });
      app.rasterize(t, doc); g.drawImage(t.canvas!, t.x - x, t.y - y); l.mask = { canvas: c, x, y, outside: 0, enabled: true, linked: true };
    }
    if (p.text?.text) {
      const t = p.text, st = { ...t.style, ...t.styleRuns?.[0]?.style }, ps = { ...t.paragraphStyle, ...t.paragraphStyleRuns?.[0]?.style }, size = st.fontSize ?? 12, fn = st.font?.name ?? 'sans-serif', [fam, sty = ''] = fn.split('-');
      const weight = st.fauxBold || /bold|black|heavy/i.test(sty) ? 700 : /light|thin/i.test(sty) ? 300 : /medium|semi/i.test(sty) ? 500 : 400, tr = t.transform ?? [1, 0, 0, 1, p.left ?? 0, p.top ?? 0];
      const box = t.shapeType === 'box' && t.boxBounds ? t.boxBounds[2] - t.boxBounds[0] : 0, j = ps.justification ?? 'left';
      const text = { text: t.text.replace(/\r\n?|\u0003/g, '\n'), font: fam.replace(/(PS)?MT$/, '').replace(/([a-z])([A-Z])/g, '$1 $2'), size, weight, italic: !!st.fauxItalic || /italic|oblique/i.test(sty), underline: !!st.underline, color: col(st.fillColor), align: j.includes('center') ? 'center' as const : j.includes('right') ? 'right' as const : 'left' as const, leading: st.autoLeading === false && st.leading ? st.leading / size : 1.2, tracking: st.tracking ?? 0, box, m: IDENT as Mat3 };
      if ((t.styleRuns?.length ?? 0) > 1) notes.add('mixed text styles (kept as pixels until the text is edited)');
      const asc = box ? 0 : layoutText(text).asc;
      text.m = mul([tr[0], tr[2], tr[4], tr[1], tr[3], tr[5], 0, 0, 1], translate(box ? t.boxBounds![0] : 0, box ? t.boxBounds![1] : -asc));
      l.kind = 'text'; l.text = text;
    }
    if (p.placedLayer) { l.kind = 'smart'; l.smart = { src: l.canvas, m: translate(l.x, l.y) }; }
    return l;
  };
  doc.layers = (psd.children ?? []).map(conv).filter(x => !!x);
  if (!doc.layers.length && psd.imageData) doc.layers = [newLayer('raster', 'Background', { canvas: toCanvas(psd.imageData) })];
  if (psd.bitsPerChannel && psd.bitsPerChannel > 8) notes.add(`${psd.bitsPerChannel}-bit color (converted to 8-bit)`);
  if (psd.colorMode === 4) notes.add('CMYK (converted to RGB without color profile)');
  for (const g of psd.imageResources?.gridAndGuidesInformation?.guides ?? []) doc.guides.push({ axis: g.direction === 'vertical' ? 'x' : 'y', pos: g.location });
  doc.active = doc.layers.length ? [doc.layers[doc.layers.length - 1].id] : [];
  return { doc, notes: [...notes] };
}

export function exportPsd(app: App): { data: Uint8Array; notes: string[] } {
  const d = app.doc!, notes = new Set<string>(), img = (c: HTMLCanvasElement) => { const i = imageData(c); return { data: i.data, width: i.width, height: i.height }; };
  const conv = (l: Layer): PL | null => {
    const o: PL = { name: l.name, hidden: !l.visible, opacity: l.opacity, fillOpacity: l.fill, blendMode: l.blend, clipping: l.clip, transparencyProtected: l.lockAlpha, effects: fxOut(l.fx) };
    if (l.locked) o.protected = { all: true };
    if (l.mask) { const m = l.mask; o.mask = { left: m.x, top: m.y, right: m.x + m.canvas.width, bottom: m.y + m.canvas.height, defaultColor: m.outside > 127 ? 255 : 0, disabled: !m.enabled, imageData: img(m.canvas) }; }
    if (l.children) { o.opened = l.open; o.children = l.children.map(conv).filter(x => !!x); return o; }
    if (l.kind === 'adjust') { const a = adjOut(l.adjust!.type, l.adjust!.params); if (!a) { notes.add(l.name); return null; } o.adjustment = a; return o; }
    if (l.kind === 'fill') {
      const f = l.fillp!; o.vectorFill = f.type === 'solid' ? { type: 'color', color: C(f.color) } : { ...gradOut(f.stops), style: f.style, angle: f.angle, scale: f.scale, align: true };
      return o;
    }
    // Live filters have no PSD counterpart, so they are baked into the pixels.
    const live = l.filters.some(f => f.enabled), r = live ? renderLayers(app, [{ ...l, opacity: 1, fill: 1, blend: 'normal', clip: false, visible: true, mask: null, fx: null }]) : trim(l.canvas!, l.x, l.y);
    Object.assign(o, { left: r.x, top: r.y, right: r.x + r.canvas.width, bottom: r.y + r.canvas.height, imageData: img(r.canvas) });
    if (l.text && !live) {
      const t = l.text, f = textFrame(t), asc = t.box ? 0 : layoutText(t).asc, m = mul(t.m, translate(0, asc));
      o.text = { text: t.text, transform: [m[0], m[3], m[1], m[4], m[2], m[5]], antiAlias: 'smooth', shapeType: t.box ? 'box' : 'point', ...(t.box ? { boxBounds: [0, 0, t.box, f.h] } : {}), style: { font: { name: t.font.replace(/ /g, '') + (t.weight >= 600 ? t.italic ? '-BoldItalic' : '-Bold' : t.italic ? '-Italic' : '') }, fontSize: t.size, fillColor: C(t.color), tracking: t.tracking, autoLeading: false, leading: t.size * t.leading, underline: t.underline }, paragraphStyle: { justification: t.align } };
    }
    if (l.shape && !live && l.shape.type !== 'line' && l.shape.fill) {
      const s = l.shape; o.vectorFill = { type: 'color', color: C(s.fill!) };
      o.vectorMask = { paths: mapPaths(shapePaths(s), s.m).map(p => ({ open: !p.closed, operation: 'combine', fillRule: 'even-odd', knots: p.pts.map(q => ({ linked: true, points: [q.ix, q.iy, q.x, q.y, q.ox, q.oy] })) })) };
      if (s.stroke) o.vectorStroke = { strokeEnabled: true, fillEnabled: true, lineWidth: U(s.strokeWidth), lineAlignment: 'center', lineCapType: 'butt', lineJoinType: 'miter', miterLimit: 4, opacity: 1, blendMode: 'normal', content: { type: 'color', color: C(s.stroke) } };
    }
    return o;
  };
  const psd: Psd = { width: d.w, height: d.h, children: d.layers.map(conv).filter(x => !!x), imageData: img(app.comp.render(d)) };
  if (d.guides.length) psd.imageResources = { gridAndGuidesInformation: { grid: { horizontal: 576, vertical: 576 }, guides: d.guides.map(g => ({ location: g.pos, direction: g.axis === 'x' ? 'vertical' : 'horizontal' })) } };
  return { data: writePsdUint8Array(psd, { generateThumbnail: false, noBackground: true }), notes: [...notes] };
}
