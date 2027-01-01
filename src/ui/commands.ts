import type { App } from '../app';
import { store } from '../app';
import { ADJUST } from '../gpu/adjust';
import { FILTERS } from '../gpu/filters';
import { FX } from '../gpu/effects';
import { O, R, defaults, type ParamDef } from '../gpu/params';
import { paramForm } from './widgets';
import * as ops from '../ops';
import { openDialog, decodeImage, saveProject, savePsd } from '../io/files';
import { forget } from '../io/native';
import type { TransformTool } from '../tools/move';
import { aboutDialog, ask, canvasSizeDialog, defineBrush, exportDialog, filterDialog, fxDialog, imageSizeDialog, newDialog, repeatFilter } from './dialogs';
import { dialog, h } from './dom';
import { brushTip } from '../tools/paint';
import { shapeToSelection } from '../tools/vector';
import { scaling } from '../core/geom';
import { Selection } from '../core/selection';

export interface Command { id: string; label: string; sc?: string; run: () => unknown; doc?: boolean; on?: () => boolean; check?: () => boolean; /** keep pending tool work (view changes) */ keep?: boolean }
export type MenuItem = string | '-' | { label: string; items: MenuItem[] };
export const isMac = /Mac|iP(hone|ad)/.test(navigator.platform);
export const scText = (s: string) => s.split('+').map(k => k === 'Mod' ? isMac ? '⌘' : 'Ctrl' : k === 'Alt' && isMac ? '⌥' : k === 'Shift' && isMac ? '⇧' : k).join(isMac ? '' : '+');

export async function closeDoc(app: App, d = app.doc!) {
  app.tool.commit?.();
  const go = () => { void forget(d.uid); app.closeDoc(d); };
  if (d.dirty) dialog('Close without saving?', h('p', { text: `"${d.name}" has unsaved changes.` }), { ok: 'Close without saving', onok: go }); else go();
}
export class Commands {
  readonly map = new Map<string, Command>(); readonly menus: [string, MenuItem[]][];
  private keys = new Map<string, Command>();
  constructor(private app: App) {
    const D = () => app.doc!, prim = () => app.doc?.primary, has = () => !!prim(), sel = () => !!app.doc?.sel;
    const add = (id: string, label: string, run: () => unknown, o: Partial<Command> = {}) => { const c: Command = { id, label, run, doc: true, ...o }; this.map.set(id, c); for (const s of (c.sc ?? '').split(' ').filter(Boolean)) this.keys.set(s, c); return id; };
    const S = (f: (s: Selection, n: number) => Selection, label: string, def: number, max = 500) => () => ask(label, [R('n', label === 'Feather' ? 'Radius' : 'Amount', label === 'Feather' ? .1 : 1, max, def, label === 'Feather' ? .1 : 1, 'px')], v => ops.setSel(app, f(D().sel!, v.n), label));
    const T = (label: string, f: () => import('../core/geom').Mat3) => () => ops.transformSelected(app, f, label);
    const showT = (k: keyof App['show']) => ({ run: () => { app.show[k] = !app.show[k]; store.set('show', app.show); app.redraw(); }, check: () => app.show[k], keep: true });
    const L = (label: string, items: MenuItem[]): MenuItem => ({ label, items });
    const color = (p: { c: string; color: string }) => p.c === 'Foreground' ? app.fg : p.c === 'Background' ? app.bg : p.c === 'Custom' ? p.color : p.c === 'White' ? '#ffffff' : p.c === 'Black' ? '#000000' : '#808080';
    const flt = (id: string, name: string, more = true, sc?: string) => add('f:' + id, name + (more ? '…' : ''), () => filterDialog(app, id), { sc });
    const ASC: Record<string, string> = { levels: 'Mod+L', curves: 'Mod+M', hue: 'Mod+U', balance: 'Mod+B', invert: 'Mod+I', bw: 'Mod+Alt+Shift+B' };
    const cats = [...new Set(FILTERS.map(f => f.cat))].filter(c => c !== 'Adjust' && c !== 'Develop');
    const ui = { find: () => document.dispatchEvent(new Event('pc-palette')) };

    this.menus = [
      ['File', [add('new', 'New…', () => newDialog(app), { sc: 'Mod+Alt+N', doc: false }), add('open', 'Open…', () => openDialog(app), { sc: 'Mod+O', doc: false }), add('place', 'Place image…', () => openDialog(app, true)), '-',
        add('save', 'Save project', () => saveProject(app), { sc: 'Mod+S' }), add('saveas', 'Save project as…', () => saveProject(app, true), { sc: 'Mod+Shift+S' }), add('psd', 'Save as PSD', () => savePsd(app)), add('export', 'Export image…', () => exportDialog(app), { sc: 'Mod+Shift+E' }), '-', add('close', 'Close', () => closeDoc(app), { sc: 'Alt+W' })]],
      ['Edit', [add('undo', 'Undo', () => app.undo(), { sc: 'Mod+Z', keep: true }), add('redo', 'Redo', () => app.redo(), { sc: 'Mod+Shift+Z Mod+Y', on: () => D().index < D().history.length - 1 }), '-',
        add('cut', 'Cut', () => ops.copy(app, false, true), { sc: 'Mod+X', on: has }), add('copy', 'Copy', () => ops.copy(app), { sc: 'Mod+C', on: has }), add('copym', 'Copy merged', () => ops.copy(app, true), { sc: 'Mod+Shift+C' }), add('paste', 'Paste', () => pasteSystem(app), { doc: false }), add('clear', 'Clear', () => ops.clearSel(app), { sc: 'Delete Backspace', on: has }), '-',
        add('fill', 'Fill…', () => ask('Fill', [O('c', 'Contents', ['Foreground', 'Background', 'Content-aware', 'White', 'Black', '50% gray', 'Custom']), { key: 'color', label: 'Custom color', type: 'color', def: app.fg }, R('o', 'Opacity', 1, 100, 100, 1, '%')], v => v.c === 'Content-aware' ? void ops.contentFill(app) : ops.fillColor(app, color(v as never), v.o / 100)), { sc: 'Shift+F5' }),
        add('fillfg', 'Fill with foreground', () => ops.fillColor(app, app.fg), { sc: 'Alt+Backspace Alt+Delete' }), add('fillbg', 'Fill with background', () => ops.fillColor(app, app.bg), { sc: 'Mod+Backspace Mod+Delete' }),
        add('caf', 'Content-aware fill', () => ops.contentFill(app), { sc: 'Shift+Delete Shift+Backspace', on: sel }), add('stroke', 'Stroke selection…', () => ask('Stroke', [R('w', 'Width', 1, 250, 3, 1, 'px'), O('pos', 'Position', ['outside', 'center', 'inside']), { key: 'color', label: 'Color', type: 'color', def: app.fg }], v => ops.strokeSel(app, v.w, v.pos, v.color)), { on: sel }), '-',
        add('transform', 'Free transform', () => (app.tools.get('transform') as unknown as TransformTool).start(), { sc: 'Mod+T Mod+Alt+T', on: has }),
        L('Transform', [add('r90', 'Rotate 90° right', T('Rotate', () => [0, -1, 0, 1, 0, 0, 0, 0, 1]), { on: has }), add('r-90', 'Rotate 90° left', T('Rotate', () => [0, 1, 0, -1, 0, 0, 0, 0, 1]), { on: has }), add('r180', 'Rotate 180°', T('Rotate', () => [-1, 0, 0, 0, -1, 0, 0, 0, 1]), { on: has }), add('fh', 'Flip horizontal', T('Flip', () => scaling(-1, 1)), { on: has }), add('fv', 'Flip vertical', T('Flip', () => scaling(1, -1)), { on: has })]), '-',
        add('defbrush', 'Define brush from selection', () => defineBrush(app)), add('resetbrush', 'Reset brush tip to round', () => { brushTip.tip = null; app.toast('Round brush tip restored'); }, { doc: false }), add('find', 'Find command…', ui.find, { sc: 'Mod+K', doc: false, keep: true })]],
      ['Image', [L('Adjustments', [...ADJUST.map(a => flt('adj:' + a.id, a.name, a.params.length > 0, ASC[a.id])), '-', add('desat', 'Desaturate', () => { if (ops.canFilter(app)) new ops.FilterSession(app, 'adj:hue', { h: 0, s: -100, l: 0, colorize: false }).commit(false); }, { sc: 'Mod+Shift+U' })]),
        add('autotone', 'Auto tone', () => ops.auto(app, 'tone'), { sc: 'Mod+Shift+L' }), add('autocon', 'Auto contrast', () => ops.auto(app, 'contrast'), { sc: 'Mod+Alt+Shift+L' }), add('autocol', 'Auto color', () => ops.auto(app, 'color'), { sc: 'Mod+Shift+B' }), '-',
        add('imgsize', 'Image size…', () => imageSizeDialog(app), { sc: 'Mod+Alt+I' }), add('cvsize', 'Canvas size…', () => canvasSizeDialog(app), { sc: 'Mod+Alt+C' }),
        L('Rotate canvas', [add('d90', '90° right', () => ops.rotateDoc(app, 90)), add('d-90', '90° left', () => ops.rotateDoc(app, -90)), add('d180', '180°', () => ops.rotateDoc(app, 180)), add('dfh', 'Flip horizontal', () => ops.flipDoc(app, true)), add('dfv', 'Flip vertical', () => ops.flipDoc(app, false))]),
        add('cropsel', 'Crop to selection', () => ops.crop(app, D().sel!.bounds!), { on: sel }), add('trim', 'Trim', () => ops.trimDoc(app)), add('reveal', 'Reveal all', () => { const r = D().layers.map(l => ops.contentBounds(l, D())).reduce((a, b) => { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y); return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }; }, { x: 0, y: 0, w: D().w, h: D().h }); ops.crop(app, r, 0, false, 'Reveal all'); }), add('dupdoc', 'Duplicate document', () => { const d = ops.docFromCanvas(app, D().name.replace(/(\.[^.]+)?$/, ' copy$1'), app.comp.render(D())); app.addDoc(d); })]],
      ['Layer', [add('nl', 'New layer', () => ops.addLayer(app), { sc: 'Mod+Shift+N' }), add('dup', 'Duplicate', () => ops.duplicate(app), { on: has }), add('del', 'Delete', () => ops.removeLayers(app), { on: has }), add('vcopy', 'Layer via copy', () => ops.viaCopy(app, false), { sc: 'Mod+J', on: has }), add('vcut', 'Layer via cut', () => ops.viaCopy(app, true), { sc: 'Mod+Shift+J', on: sel }), '-',
        L('New adjustment layer', ADJUST.map(a => add('al:' + a.id, a.name, () => ops.addAdjust(app, a.id)))), L('New fill layer', [add('fs', 'Solid color', () => ops.addFill(app, 'solid')), add('fg', 'Gradient', () => ops.addFill(app, 'gradient'))]), L('Layer style', [add('fx', 'Blending options…', () => fxDialog(app), { on: has }), '-', ...FX.map(f => add('fx:' + f.id, f.name + '…', () => fxDialog(app, f.id), { on: has })), '-', add('fxcopy', 'Copy layer style', () => { fxClip = prim()!.fx; app.toast(fxClip ? 'Layer style copied' : 'The layer has no style'); }, { on: has }), add('fxpaste', 'Paste layer style', () => { for (const l of D().selected) if (l.kind !== 'group' && l.kind !== 'adjust') l.fx = fxClip; app.commit('Paste layer style'); }, { on: () => has() && !!fxClip }), add('fxclear', 'Clear layer style', () => { for (const l of D().selected) l.fx = null; app.commit('Clear layer style'); }, { on: () => !!prim()?.fx })]), '-',
        L('Mask', [add('mr', 'Reveal all', () => ops.addMask(app, 'reveal'), { on: has }), add('mh', 'Hide all', () => ops.addMask(app, 'hide'), { on: has }), add('ms', 'Reveal selection', () => ops.addMask(app, 'sel'), { on: () => has() && sel() }), add('msi', 'Hide selection', () => ops.addMask(app, 'selInv'), { on: () => has() && sel() }), '-', add('mi', 'Invert mask', () => ops.invertMask(app), { on: () => !!prim()?.mask }), add('ma', 'Apply mask', () => ops.applyMask(app), { on: () => !!prim()?.mask && !prim()!.children && prim()!.kind !== 'adjust' }), add('md', 'Delete mask', () => { prim()!.mask = null; D().onMask = false; app.commit('Delete mask'); }, { on: () => !!prim()?.mask })]),
        add('clip', 'Clipping mask', () => { for (const l of D().selected) l.clip = !l.clip; app.commit('Clipping mask'); }, { sc: 'Mod+Alt+G', on: has, check: () => !!prim()?.clip }), add('smart', 'Convert to smart object', () => ops.toSmart(app), { on: has }), add('rast', 'Rasterize', () => ops.rasterizeSelected(app, false), { on: () => has() && prim()!.kind !== 'raster' && prim()!.kind !== 'adjust' }), add('rasts', 'Rasterize with filters and style', () => ops.rasterizeSelected(app, true), { on: has }), '-',
        add('group', 'Group layers', () => ops.addGroup(app, true), { sc: 'Mod+G', on: has }), add('ungroup', 'Ungroup', () => ops.ungroup(app), { sc: 'Mod+Shift+G', on: () => !!prim()?.children }), L('Arrange', [add('top', 'Bring to front', () => ops.reorder(app, 'top'), { sc: 'Mod+Shift+]', on: has }), add('up', 'Bring forward', () => ops.reorder(app, 1), { sc: 'Mod+]', on: has }), add('down', 'Send backward', () => ops.reorder(app, -1), { sc: 'Mod+[', on: has }), add('bottom', 'Send to back', () => ops.reorder(app, 'bottom'), { sc: 'Mod+Shift+[', on: has })]),
        L('Align', [['left', 'Left edges'], ['hcenter', 'Horizontal centers'], ['right', 'Right edges'], ['top', 'Top edges'], ['vcenter', 'Vertical centers'], ['bottom', 'Bottom edges'], ['distH', 'Distribute horizontally'], ['distV', 'Distribute vertically']].map(([k, n]) => add('al-' + k, n, () => ops.align(app, k), { on: has }))), '-',
        add('merge', 'Merge down / selected', () => ops.mergeDown(app), { sc: 'Mod+E', on: has }), add('stamp', 'Stamp visible', () => ops.flatten(app, true), { sc: 'Mod+Alt+Shift+E' }), add('flat', 'Flatten image', () => ops.flatten(app))]],
      ['Select', [add('all', 'All', () => ops.setSel(app, Selection.all(D().w, D().h), 'Select all'), { sc: 'Mod+A' }), add('none', 'Deselect', () => ops.setSel(app, null, 'Deselect'), { sc: 'Mod+D', on: sel }), add('inv', 'Inverse', () => ops.setSel(app, ops.selOf(D()).invert(), 'Inverse'), { sc: 'Mod+Shift+I', on: sel }), '-',
        add('range', 'Color range…', () => colorRange(app)), add('sellayer', 'Load layer pixels', () => ops.selectLayerPixels(app), { on: has }), add('selmask', 'Load layer mask', () => ops.selectLayerPixels(app, prim(), 'replace', true), { on: () => !!prim()?.mask }), add('selshape', 'Path to selection', () => shapeToSelection(app, prim()!), { on: () => !!prim()?.shape }), '-',
        add('feather', 'Feather…', S((s, n) => s.feather(n), 'Feather', 5, 250), { sc: 'Shift+F6', on: sel }), add('expand', 'Expand…', S((s, n) => s.grow(n), 'Expand', 5), { on: sel }), add('contract', 'Contract…', S((s, n) => s.grow(-n), 'Contract', 5), { on: sel }), add('border', 'Border…', S((s, n) => s.border(n), 'Border', 5), { on: sel }), add('smooth', 'Smooth…', S((s, n) => s.smooth(n), 'Smooth', 5, 100), { on: sel })]],
      ['Filter', [add('again', 'Repeat last filter', () => repeatFilter(app), { sc: 'Mod+Alt+F' }), '-', flt('develop', 'Develop (Raw-style)', true, 'Mod+Shift+A'), '-', ...cats.map(c => L(c, FILTERS.filter(f => f.cat === c).map(f => flt(f.id, f.name))))]],
      ['View', [add('zin', 'Zoom in', () => app.zoomAt(1.25), { sc: 'Mod+= Mod++', keep: true }), add('zout', 'Zoom out', () => app.zoomAt(.8), { sc: 'Mod+-', keep: true }), add('fit', 'Fit on screen', () => app.fit(), { sc: 'Mod+0', keep: true }), add('100', 'Actual pixels (100%)', () => app.zoomTo(1), { sc: 'Mod+1', keep: true }), '-',
        add('rulers', 'Rulers', showT('rulers').run, { ...showT('rulers'), sc: 'Mod+R' }), add('guides', 'Guides', showT('guides').run, { ...showT('guides'), sc: 'Mod+;' }), add('pgrid', 'Pixel grid', showT('grid').run, showT('grid')), add('ants', 'Selection edges', showT('ants').run, { ...showT('ants'), sc: 'Mod+H' }), add('snap', 'Snapping', showT('snap').run, { ...showT('snap'), sc: 'Mod+Shift+;' }), '-',
        add('gnew', 'New guide…', () => ask('New guide', [O('axis', 'Orientation', ['Vertical', 'Horizontal']), R('pos', 'Position', 0, Math.max(D().w, D().h), 0, 1, 'px')], v => { D().guides = [...D().guides, { axis: v.axis === 'Vertical' ? 'x' : 'y', pos: v.pos }]; app.commit('New guide'); })), add('gclear', 'Clear guides', () => { D().guides = []; app.commit('Clear guides'); }, { on: () => !!D().guides.length }), '-',
        L('Channel', ['RGB', 'Red', 'Green', 'Blue', 'Alpha'].map((c, i) => add('ch' + i, c, () => { app.channel = i; app.redraw(); }, { check: () => app.channel === i, keep: true }))), add('fs2', 'Full screen', () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(), { doc: false, keep: true })]],
      ['Help', [add('about', 'About and shortcuts', aboutDialog, { doc: false })]],
    ];
    for (const t of app.tools.values()) if (t.group !== 'hidden') add('t:' + t.id, t.name + ' tool', () => app.setTool(t.id), { doc: false });
  }
  enabled(c: Command) { return (!c.doc || !!this.app.doc) && (!c.on || (!!this.app.doc && c.on())); }
  async run(id: string) {
    const c = this.map.get(id); if (!c) return;
    if (!c.keep && this.app.tool.pending?.() && c.id !== 'transform') this.app.tool.commit?.();
    if (!this.enabled(c)) return;
    try { await c.run(); } catch (e) { console.error(e); this.app.doc?.revert(); this.app.changed(); this.app.toast((e as Error).message || 'The command failed', 6000); }
  }
  /** Returns true when a shortcut matched. */
  key(e: KeyboardEvent): boolean {
    const k = e.key.length === 1 ? (e.altKey || e.shiftKey) && /^(Key|Digit)/.test(e.code) ? e.code.replace(/Key|Digit/, '') : ({ BracketLeft: '[', BracketRight: ']', Semicolon: ';' } as Record<string, string>)[e.code] ?? e.key.toUpperCase() : e.key;
    const s = (e.ctrlKey || e.metaKey ? 'Mod+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey && k !== '+' ? 'Shift+' : '') + k, c = this.keys.get(s); if (!c) return false;
    void this.run(c.id); return true;
  }
}
let fxClip: import('../core/types').Effects | null = null;
async function pasteSystem(app: App) {
  try { for (const it of await navigator.clipboard.read()) { const t = it.types.find(x => x.startsWith('image/')); if (t) return ops.paste(app, await decodeImage(await it.getType(t))); } } catch { /* not permitted: fall back to our own clipboard */ }
  ops.paste(app, null);
}
function colorRange(app: App) {
  const d = app.doc!, old = d.sel, img = app.comp.render(d).getContext('2d')!.getImageData(0, 0, d.w, d.h).data;
  const calc = (v: Record<string, any>) => { const n = parseInt(v.color.slice(1), 16), r = n >> 16, g = n >> 8 & 255, b = n & 255, o = new Uint8Array(d.w * d.h), t = v.fuzz * 1.7 + 1; for (let i = 0; i < o.length; i++) { const q = i * 4, dist = Math.sqrt((img[q] - r) ** 2 + (img[q + 1] - g) ** 2 + (img[q + 2] - b) ** 2); const k = Math.max(0, Math.min(1, (t - dist) / (t * .5))) * 255; o[i] = (v.inv ? 255 - k : k) * img[q + 3] / 255; } return new Selection(d.w, d.h, o); };
  ask2('Color range', [{ key: 'color', label: 'Color', type: 'color', def: app.fg }, R('fuzz', 'Fuzziness', 0, 200, 40), { key: 'inv', label: 'Invert', type: 'bool', def: false }], v => { const s = calc(v); d.sel = s.bounds ? s : null; app.redraw(); }, () => app.commit('Color range'), () => { d.sel = old; app.redraw(); });
}
function ask2(title: string, ps: ParamDef[], live: (v: Record<string, any>) => void, ok: () => void, cancel: () => void) { const v = defaults(ps); live(v); dialog(title, paramForm(ps, v, live).el, { modal: false, onok: ok, oncancel: cancel }); }
