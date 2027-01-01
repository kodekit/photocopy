import type { Guide, Layer, LayerKind, Mask, View } from './types';
import type { Rect } from './geom';
import type { Selection } from './selection';
import { imageData } from './pixels';

let nextId = 1;
export function newLayer(kind: LayerKind, name: string, p: Partial<Layer> = {}): Layer {
  return {
    id: nextId++, kind, name, visible: true, opacity: 1, fill: 1, blend: kind === 'group' ? 'pass through' : 'normal', clip: false,
    lockAlpha: false, locked: false, x: 0, y: 0, canvas: null, mask: null, children: kind === 'group' ? [] : null, open: true,
    filters: [], fx: null, text: null, shape: null, adjust: null, fillp: null, smart: null, ...p,
  };
}
const cloneTree = (ls: Layer[]): Layer[] => ls.map(l => ({ ...l, xf: null, children: l.children && cloneTree(l.children) }));
/** Deep copy with fresh ids. Canvases are copied lazily: they are shared until painted, so copy those we may paint. */
export function duplicateLayer(l: Layer, copyCanvas: (c: HTMLCanvasElement) => HTMLCanvasElement): Layer {
  return {
    ...l, id: nextId++, xf: null, canvas: l.canvas && copyCanvas(l.canvas),
    mask: l.mask && { ...l.mask, canvas: copyCanvas(l.mask.canvas) }, children: l.children && l.children.map(c => duplicateLayer(c, copyCanvas)),
  };
}

/** Pixels replaced in place. Undo/redo swap the stored tile with the live one, so one copy serves both. */
export interface Patch { canvas: HTMLCanvasElement; x: number; y: number; data: ImageData }
interface Snap { layers: Layer[]; w: number; h: number; sel: Selection | null; active: number[]; onMask: boolean; guides: Guide[] }
export interface HistoryEntry { label: string; snap: Snap; patches: Patch[]; time: number; key?: string }

const MAX_BYTES = 1.5e9, MAX_STEPS = 200;

export class Doc {
  layers: Layer[] = [];
  /** Selected layer ids; the last one is the primary. */
  active: number[] = [];
  /** Paint on the primary layer's mask rather than its pixels. */
  onMask = false;
  sel: Selection | null = null;
  guides: Guide[] = [];
  view: View = { scale: 1, tx: 0, ty: 0 };
  history: HistoryEntry[] = [];
  index = -1;
  savedAt: HistoryEntry | null = null;
  fileHandle: FileSystemFileHandle | null = null;
  readonly uid = crypto.randomUUID();
  onPatch: (c: HTMLCanvasElement, r: Rect) => void = () => {};

  constructor(public name: string, public w: number, public h: number) {}

  // ---- tree ----
  *walk(ls: Layer[] = this.layers): Generator<Layer> {
    for (const l of ls) { yield l; if (l.children) yield* this.walk(l.children); }
  }
  get(id: number): Layer | undefined { for (const l of this.walk()) if (l.id === id) return l; }
  get primary(): Layer | undefined { return this.active.length ? this.get(this.active[this.active.length - 1]) : undefined; }
  /** Selected layers in stacking order, without descendants of selected groups. */
  get selected(): Layer[] {
    const out: Layer[] = [], rec = (ls: Layer[]) => { for (const l of ls) if (this.active.includes(l.id)) out.push(l); else if (l.children) rec(l.children); };
    rec(this.layers);
    return out;
  }
  /** Array holding the layer (layers are ordered bottom to top). */
  siblings(id: number, ls: Layer[] = this.layers): Layer[] | null {
    for (const l of ls) { if (l.id === id) return ls; if (l.children) { const r = this.siblings(id, l.children); if (r) return r; } }
    return null;
  }
  parentOf(id: number): Layer | null { for (const l of this.walk()) if (l.children?.some(c => c.id === id)) return l; return null; }
  insertAbove(l: Layer, ref = this.primary) {
    if (ref?.children && ref.open) ref.children.push(l);
    else { const s = (ref && this.siblings(ref.id)) ?? this.layers; s.splice(ref ? s.indexOf(ref) + 1 : s.length, 0, l); }
    this.active = [l.id]; this.onMask = false;
  }
  remove(id: number): Layer | null {
    const s = this.siblings(id); if (!s) return null;
    return s.splice(s.findIndex(l => l.id === id), 1)[0];
  }
  count() { let n = 0; for (const _ of this.walk()) n++; return n; }
  visibleDeep(id: number): boolean {
    for (let l: Layer | null | undefined = this.get(id); l; l = this.parentOf(l.id)) if (!l.visible) return false;
    return true;
  }
  setMask(l: Layer, m: Partial<Mask>) { if (l.mask) l.mask = { ...l.mask, ...m }; }

  // ---- history ----
  private snap(): Snap {
    return { layers: cloneTree(this.layers), w: this.w, h: this.h, sel: this.sel, active: [...this.active], onMask: this.onMask, guides: [...this.guides] };
  }
  /** Record the current state. Entries sharing a `key` within 800 ms collapse (slider drags, nudges). */
  commit(label: string, patches: Patch[] = [], key?: string) {
    const top = this.history[this.index], now = performance.now();
    this.history.length = this.index + 1;
    if (key && top?.key === key && !patches.length && !top.patches.length && now - top.time < 800 && this.index > 0 && top !== this.savedAt) {
      top.snap = this.snap(); top.time = now;
      return;
    }
    this.history.push({ label, snap: this.snap(), patches, time: now, key });
    this.index++;
    this.evict();
  }
  private evict() {
    const seen = new Set<object>();
    let bytes = 0, keep = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const e = this.history[i];
      const add = (o: object | null | undefined, n: number) => { if (o && !seen.has(o)) { seen.add(o); bytes += n; } };
      for (const l of this.walk(e.snap.layers)) {
        if (l.canvas) add(l.canvas, l.canvas.width * l.canvas.height * 4);
        if (l.mask) add(l.mask.canvas, l.mask.canvas.width * l.mask.canvas.height * 4);
      }
      if (e.snap.sel) add(e.snap.sel, e.snap.sel.data.length);
      for (const p of e.patches) bytes += p.data.data.length;
      if ((bytes > MAX_BYTES || keep >= MAX_STEPS) && keep >= 2) {
        this.history.splice(0, i + 1); this.index -= i + 1;
        return;
      }
      keep++;
    }
  }
  private swap(ps: Patch[]) {
    for (const p of ps) {
      const g = p.canvas.getContext('2d', { willReadFrequently: true })!, { width: w, height: h } = p.data;
      const cur = imageData(p.canvas, { x: p.x, y: p.y, w, h });
      g.putImageData(p.data, p.x, p.y);
      p.data = cur;
      this.onPatch(p.canvas, { x: p.x, y: p.y, w, h });
    }
  }
  private restore() {
    const s = this.history[this.index].snap;
    this.layers = cloneTree(s.layers); this.w = s.w; this.h = s.h; this.sel = s.sel; this.active = [...s.active]; this.onMask = s.onMask; this.guides = [...s.guides];
  }
  goto(i: number) {
    i = Math.max(0, Math.min(this.history.length - 1, i));
    if (i === this.index) { this.restore(); return; }
    while (this.index > i) this.swap(this.history[this.index--].patches);
    while (this.index < i) this.swap(this.history[++this.index].patches);
    this.restore();
  }
  undo() { if (this.index > 0) this.goto(this.index - 1); }
  redo() { this.goto(this.index + 1); }
  /** Discard uncommitted live changes. */
  revert() { this.restore(); }
  get dirty() { return this.savedAt !== this.history[this.index]; }
  markSaved() { this.savedAt = this.history[this.index]; }
}
