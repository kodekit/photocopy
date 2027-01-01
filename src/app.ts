import { Doc } from './core/doc';
import type { Layer, Params, PtrInfo, View } from './core/types';
import type { Mat3, Pt, Rect } from './core/geom';
import { clamp } from './core/geom';
import { ctx2d, makeCanvas } from './core/pixels';
import { rasterize } from './core/raster';
import { Compositor } from './gpu/compositor';
import type { Target } from './gpu/gl';
import { defaults, type ParamDef } from './gpu/params';

export interface Tool {
  id: string; name: string; group: string; sc?: string; icon: string; cursor?: string; hint?: string;
  params?: ParamDef[]; opt?: Params;
  /** Extra option-bar content. */
  bar?(host: HTMLElement): void;
  activate?(): void;
  /** Called before switching tools, documents or running commands: finish pending work. */
  commit?(): void; cancel?(): void; pending?(): boolean;
  down?(p: PtrInfo): void; drag?(p: PtrInfo): void; up?(p: PtrInfo): void; hover?(p: PtrInfo): void; dbl?(p: PtrInfo): void;
  key?(e: KeyboardEvent): boolean;
  draw?(g: CanvasRenderingContext2D, s: (p: Pt) => Pt): void;
  /** Shows a round brush cursor of this diameter in document pixels. */
  ring?(): number;
}

type Ev = 'ui' | 'layers' | 'tool' | 'view' | 'docs' | 'color' | 'busy';
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('pc.' + k); return v ? JSON.parse(v) as T : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem('pc.' + k, JSON.stringify(v)); } catch { /* storage blocked */ } },
};
export { store };

export class App {
  readonly comp: Compositor;
  readonly g2: CanvasRenderingContext2D;
  docs: Doc[] = []; doc: Doc | null = null;
  fg = store.get('fg', '#000000'); bg = store.get('bg', '#ffffff');
  tools = new Map<string, Tool>(); tool!: Tool;
  channel = 0;
  show = store.get('show', { rulers: false, grid: true, guides: true, ants: true, edges: true, snap: true });
  busyText = ''; busyPct: number | null = null;
  /** Last pointer position over the canvas in document space. */
  pointer: Pt | null = null; pointerIn = false;
  private subs = new Map<Ev, Set<() => void>>(); private queued = new Set<Ev>();
  private composed: Target | null = null; private compDirty = true; private raf = 0;
  private antTimer = 0;
  lastFrameMs = 0;

  constructor(readonly view: HTMLCanvasElement, readonly overlay: HTMLCanvasElement) {
    this.comp = new Compositor(view);
    this.g2 = overlay.getContext('2d')!;
    const resize = () => {
      const d = devicePixelRatio || 1, r = view.parentElement!.getBoundingClientRect(), w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
      if (view.width === w && view.height === h) return;
      const dx = Math.round((w - view.width) / 2), dy = Math.round((h - view.height) / 2);
      for (const doc of this.docs) { doc.view.tx += dx; doc.view.ty += dy; }
      view.width = overlay.width = w; view.height = overlay.height = h;
      this.invalidate();
    };
    new ResizeObserver(resize).observe(view.parentElement!);
    resize();
    view.addEventListener('webglcontextlost', e => { e.preventDefault(); this.comp.g.lost = true; });
    // Every texture is rebuilt from CPU canvases, so recovery is a reload of the compositor state; autosave covers the rest.
    view.addEventListener('webglcontextrestored', () => location.reload());
    this.antTimer = window.setInterval(() => { if (this.doc?.sel && this.show.ants && !document.hidden && !this.raf) this.frame(); }, 90);
  }
  dispose() { clearInterval(this.antTimer); }

  // ---- events ----
  on(e: Ev | Ev[], f: () => void) { for (const k of [e].flat()) { let s = this.subs.get(k); if (!s) this.subs.set(k, s = new Set()); s.add(f); } }
  emit(...es: Ev[]) {
    for (const e of es) this.queued.add(e);
    queueMicrotask(() => {
      const q = [...this.queued]; this.queued.clear();
      const fs = new Set(q.flatMap(e => [...this.subs.get(e) ?? []]));
      for (const f of fs) f();
    });
  }
  /** Recomposite on the next frame. */
  invalidate = () => { this.compDirty = true; this.redraw(); };
  /** Repaint overlay only. */
  redraw = () => { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.frame(); }); };
  /** Document changed: pixels and panels. */
  changed = () => { this.invalidate(); this.emit('ui', 'layers'); };

  private frame() {
    const { doc, view, comp } = this, g = comp.g;
    if (g.lost) return;
    const t0 = performance.now();
    this.overlay.getContext('2d')!.clearRect(0, 0, view.width, view.height);
    if (!doc) { const gl = g.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(.106, .11, .122, 1); gl.clear(gl.COLOR_BUFFER_BIT); return; }
    if (this.compDirty || !this.composed || this.composed.w !== view.width || this.composed.h !== view.height) {
      if (this.composed) g.release(this.composed);
      try { this.composed = comp.compose(doc, doc.view, view.width, view.height); }
      catch (e) { this.composed = null; this.toast(String((e as Error).message).split('\n')[0]); console.error(e); this.compDirty = false; return; }
      this.compDirty = false;
      comp.endFrame();
    }
    comp.present(this.composed, doc, doc.view, { time: performance.now() / 1000, channel: this.channel, grid: this.show.grid, ants: this.show.ants, bg: [.106, .11, .122] });
    this.drawOverlay();
    this.lastFrameMs = performance.now() - t0;
  }
  private drawOverlay() {
    const g = this.g2, doc = this.doc!, v = doc.view, S = (p: Pt): Pt => ({ x: p.x * v.scale + v.tx, y: p.y * v.scale + v.ty }), d = this.dpr;
    g.lineWidth = d;
    if (this.show.guides) { g.strokeStyle = '#22d3ee'; g.beginPath(); for (const q of doc.guides) { if (q.axis === 'x') { const x = Math.round(q.pos * v.scale + v.tx) + .5; g.moveTo(x, 0); g.lineTo(x, this.view.height); } else { const y = Math.round(q.pos * v.scale + v.ty) + .5; g.moveTo(0, y); g.lineTo(this.view.width, y); } } g.stroke(); }
    this.tool?.draw?.(g, S);
    const ring = this.tool?.ring?.();
    if (ring && this.pointer && this.pointerIn) {
      const p = S(this.pointer), r = Math.max(1.5, ring * v.scale / 2);
      g.lineWidth = d * 2; g.strokeStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.stroke();
      g.lineWidth = d; g.strokeStyle = '#fff'; g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.stroke();
    }
    if (this.show.rulers) this.drawRulers(g, v);
  }
  private drawRulers(g: CanvasRenderingContext2D, v: View) {
    const d = this.dpr, n = 18 * d, W = this.view.width, H = this.view.height;
    g.fillStyle = '#26282d'; g.fillRect(0, 0, W, n); g.fillRect(0, 0, n, H);
    g.strokeStyle = '#6b7079'; g.fillStyle = '#a8adb7'; g.font = `${9 * d}px system-ui`; g.lineWidth = d;
    const raw = 70 * d / v.scale, p10 = 10 ** Math.floor(Math.log10(raw)), step = Math.max(1, [1, 2, 5, 10].find(k => k * p10 >= raw)! * p10);
    g.beginPath();
    for (let i = Math.floor((n - v.tx) / v.scale / step) * step; i * v.scale + v.tx < W; i += step) { const x = Math.round(i * v.scale + v.tx) + .5; if (x < n) continue; g.moveTo(x, 0); g.lineTo(x, n); g.fillText(String(Math.round(i)), x + 3 * d, 9 * d); for (let k = 1; k < 5; k++) { const q = x + Math.round(k * step * v.scale / 5); g.moveTo(q, n * .7); g.lineTo(q, n); } }
    for (let i = Math.floor((n - v.ty) / v.scale / step) * step; i * v.scale + v.ty < H; i += step) { const y = Math.round(i * v.scale + v.ty) + .5; if (y < n) continue; g.moveTo(0, y); g.lineTo(n, y); g.save(); g.translate(9 * d, y + 3 * d); g.rotate(Math.PI / 2); g.fillText(String(Math.round(i)), 0, 0); g.restore(); for (let k = 1; k < 5; k++) { const q = y + Math.round(k * step * v.scale / 5); g.moveTo(n * .7, q); g.lineTo(n, q); } }
    g.stroke(); g.fillStyle = '#26282d'; g.fillRect(0, 0, n, n);
  }

  // ---- view ----
  get dpr() { return devicePixelRatio || 1; }
  toDoc(sx: number, sy: number): Pt { const v = this.doc!.view; return { x: (sx - v.tx) / v.scale, y: (sy - v.ty) / v.scale }; }
  setView(scale: number, tx: number, ty: number) {
    const d = this.doc; if (!d) return;
    d.view = { scale: clamp(scale, .01, 64), tx: Math.round(tx), ty: Math.round(ty) };
    this.invalidate(); this.emit('view');
  }
  zoomAt(factor: number, sx = this.view.width / 2, sy = this.view.height / 2) {
    if (!this.doc) return;
    const v = this.doc.view, s = clamp(v.scale * factor, .01, 64), k = s / v.scale;
    this.setView(s, sx - (sx - v.tx) * k, sy - (sy - v.ty) * k);
  }
  zoomTo(scale: number) { if (this.doc) this.zoomAt(scale / this.doc.view.scale); }
  fit(r?: Rect) {
    const d = this.doc; if (!d) return;
    const q = r ?? { x: 0, y: 0, w: d.w, h: d.h }, m = 32 * this.dpr, s = Math.min((this.view.width - m * 2) / q.w, (this.view.height - m * 2) / q.h, r ? 32 : 4);
    this.setView(s, (this.view.width - q.w * s) / 2 - q.x * s, (this.view.height - q.h * s) / 2 - q.y * s);
  }

  // ---- documents ----
  addDoc(d: Doc) {
    this.tool?.commit?.();
    d.onPatch = (c, r) => this.comp.g.touch(c, r);
    this.docs.push(d); this.doc = d; this.fit();
    this.emit('docs'); this.changed();
  }
  setDoc(d: Doc | null) { if (d === this.doc) return; this.tool?.commit?.(); this.doc = d; this.emit('docs', 'view'); this.changed(); }
  closeDoc(d: Doc) {
    if (d === this.doc) this.tool?.cancel?.();
    const i = this.docs.indexOf(d); this.docs.splice(i, 1);
    if (this.doc === d) this.doc = this.docs[Math.min(i, this.docs.length - 1)] ?? null;
    this.emit('docs', 'view'); this.changed();
  }

  // ---- tools ----
  addTool(t: Tool) {
    t.opt = { ...defaults(t.params ?? []), ...store.get<Params>('tool.' + t.id, {}) };
    this.tools.set(t.id, t);
  }
  setTool(id: string) {
    const t = this.tools.get(id); if (!t) return;
    if (this.tool !== t) this.tool?.commit?.();
    this.tool = t; t.activate?.();
    this.emit('tool'); this.redraw();
  }
  setOpt(k: string, v: any, t = this.tool) { t.opt![k] = v; store.set('tool.' + t.id, t.opt); this.emit('tool'); this.redraw(); }
  setColor(which: 'fg' | 'bg', c: string) { this[which] = c; store.set(which, c); this.emit('color'); }
  swapColors() { [this.fg, this.bg] = [this.bg, this.fg]; store.set('fg', this.fg); store.set('bg', this.bg); this.emit('color'); }

  // ---- layers ----
  rasterize(l: Layer, doc = this.doc!) { rasterize(l, doc, (c: HTMLCanvasElement, m: Mat3) => this.comp.warp(c, 0, 0, m)); }
  commit(label: string, key?: string) { this.doc!.commit(label, [], key); this.changed(); }
  undo() { if (this.tool.pending?.()) { this.tool.cancel?.(); return; } this.doc?.undo(); this.changed(); this.emit('view'); }
  redo() { this.doc?.redo(); this.changed(); this.emit('view'); }

  // ---- feedback ----
  toast(msg: string, ms = 3500) {
    const e = document.createElement('div'); e.className = 'toast'; e.setAttribute('role', 'status'); e.textContent = msg;
    document.getElementById('toasts')?.append(e); setTimeout(() => e.remove(), ms);
  }
  async busy<T>(text: string, f: () => Promise<T> | T): Promise<T | undefined> {
    this.busyText = text; this.emit('busy');
    await new Promise(r => setTimeout(r, 16));
    try { return await f(); }
    catch (e) { console.error(e); this.toast((e as Error).message || 'Something went wrong', 6000); return undefined; }
    finally { this.busyText = ''; this.emit('busy'); }
  }
  private worker: Worker | null = null; private jobs = new Map<number, (p: Uint8ClampedArray) => void>(); private job = 0;
  inpaint(px: Uint8ClampedArray, w: number, h: number, mask: Uint8Array): Promise<Uint8ClampedArray> {
    return new Promise((res, rej) => {
      if (!this.worker) {
        this.worker = new Worker(new URL('./worker/inpaint.worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = e => { this.jobs.get(e.data.id)?.(e.data.px); this.jobs.delete(e.data.id); };
      }
      this.worker.onerror = e => rej(new Error(e.message));
      const id = ++this.job; this.jobs.set(id, res);
      this.worker.postMessage({ id, px, w, h, mask });
    });
  }
  /** Small opaque preview of a layer or mask for panels. */
  thumb(c: HTMLCanvasElement | null, x: number, y: number, bounds: Rect, size: number): HTMLCanvasElement {
    const k = size / Math.max(bounds.w, bounds.h), t = makeCanvas(Math.max(1, bounds.w * k), Math.max(1, bounds.h * k)), g = ctx2d(t);
    g.imageSmoothingQuality = 'medium';
    if (c) g.drawImage(c, (x - bounds.x) * k, (y - bounds.y) * k, c.width * k, c.height * k);
    return t;
  }
}
