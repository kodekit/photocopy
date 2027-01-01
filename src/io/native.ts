import type { App } from '../app';
import { Doc, newLayer } from '../core/doc';
import type { Layer } from '../core/types';
import { Selection } from '../core/selection';
import { canvasBlob, ctx2d, makeCanvas } from '../core/pixels';
import { selCanvas } from '../ops';

/**
 * .photocopy: "PCPY" + version byte + u32 header length + JSON header + concatenated PNGs.
 * Canvases are replaced by {$c: index} and selections by {$s: index}, so every layer property survives.
 */
const MAGIC = [0x50, 0x43, 0x50, 0x59, 1];
const cache = new WeakMap<HTMLCanvasElement, { v: number; b: Blob }>();
async function png(app: App, c: HTMLCanvasElement): Promise<Blob> {
  const v = app.comp.g.version(c), h = cache.get(c); if (h?.v === v) return h.b;
  const b = await canvasBlob(c); cache.set(c, { v, b });
  return b;
}
export async function saveNative(app: App, d: Doc): Promise<Blob> {
  const list: HTMLCanvasElement[] = [], idx = new Map<HTMLCanvasElement, number>(), add = (c: HTMLCanvasElement) => { let i = idx.get(c); if (i === undefined) { idx.set(c, i = list.length); list.push(c); } return i; };
  const sels = new Map<Selection, number>();
  const rep = (_: string, v: unknown): unknown => {
    if (v instanceof HTMLCanvasElement) return { $c: add(v) };
    if (v instanceof Selection) { let i = sels.get(v); if (i === undefined) sels.set(v, i = add(selCanvas(v, { x: 0, y: 0, w: v.w, h: v.h }, true))); return { $s: i }; }
    return v;
  };
  const strip = (l: Layer): Layer => ({ ...l, xf: undefined, children: l.children && l.children.map(strip) });
  const body = JSON.parse(JSON.stringify({ name: d.name, w: d.w, h: d.h, layers: d.layers.map(strip), active: d.active, guides: d.guides, sel: d.sel }, rep));
  // Encode after the synchronous walk, so later edits cannot tear the snapshot's structure.
  const blobs = await Promise.all(list.map(c => png(app, c)));
  const head = new TextEncoder().encode(JSON.stringify({ ...body, blobs: blobs.map(b => b.size) })), pre = new Uint8Array(9); pre.set(MAGIC); new DataView(pre.buffer).setUint32(5, head.length, true);
  return new Blob([pre, head, ...blobs], { type: 'application/x-photocopy' });
}
export const isNative = (b: Uint8Array) => MAGIC.slice(0, 4).every((v, i) => b[i] === v);
export async function loadNative(buf: ArrayBuffer): Promise<Doc> {
  const u = new Uint8Array(buf); if (!isNative(u) || u[4] !== 1) throw new Error('Not a supported Photocopy project');
  const n = new DataView(buf).getUint32(5, true); if (9 + n > buf.byteLength) throw new Error('The project file is damaged');
  const head = JSON.parse(new TextDecoder().decode(u.subarray(9, 9 + n))); let off = 9 + n;
  const cs = await Promise.all((head.blobs as number[]).map(async size => {
    const part = buf.slice(off, off += size), bmp = await createImageBitmap(new Blob([part], { type: 'image/png' }), { colorSpaceConversion: 'none' }), c = makeCanvas(bmp.width, bmp.height);
    ctx2d(c).drawImage(bmp, 0, 0); bmp.close(); return c;
  }));
  const rev = (v: any): any => {
    if (Array.isArray(v)) return v.map(rev);
    if (!v || typeof v !== 'object') return v;
    if ('$c' in v) return cs[v.$c];
    if ('$s' in v) { const c = cs[v.$s]; return Selection.fromCanvas(c.width, c.height, c, 0, 0, 0); }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rev(x)]));
  };
  if (!(head.w > 0 && head.h > 0) || !Array.isArray(head.layers)) throw new Error('The project file is damaged');
  const d = new Doc(String(head.name), head.w, head.h), ids = new Map<number, number>();
  // Fresh ids: two open copies of one file must not share GPU cache entries.
  const fresh = (l: Layer): Layer => { const t = newLayer(l.kind, l.name), o = { ...t, ...l, id: t.id }; ids.set(l.id, t.id); if (o.children) o.children = o.children.map(fresh); return o; };
  d.layers = (rev(head.layers) as Layer[]).map(fresh); d.active = (head.active as number[]).map(i => ids.get(i)!).filter(Boolean); d.guides = head.guides ?? []; d.sel = rev(head.sel);
  return d;
}

// ---- crash recovery (IndexedDB, local only) ----
interface Rec { uid: string; name: string; time: number; data: ArrayBuffer }
const db = () => new Promise<IDBDatabase>((ok, no) => { const r = indexedDB.open('photocopy', 1); r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'uid' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db(); try { return await new Promise<T>((ok, no) => { const t = d.transaction('docs', mode), r = f(t.objectStore('docs')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); } finally { d.close(); }
}
export const recovered = () => tx<Rec[]>('readonly', s => s.getAll());
export const forget = (uid: string) => tx('readwrite', s => s.delete(uid)).catch(() => {});
export function startAutosave(app: App, every = 30000) {
  const done = new WeakMap<Doc, unknown>(); let busy = false;
  const run = async () => {
    if (busy) return; busy = true;
    try {
      for (const d of [...app.docs]) {
        const e = d.history[d.index]; if (!d.dirty || done.get(d) === e || app.tool.pending?.()) continue;
        const data = await (await saveNative(app, d)).arrayBuffer(); // Safari private windows refuse stored Blobs
        if (!app.docs.includes(d)) continue;
        await tx('readwrite', s => s.put({ uid: d.uid, name: d.name, time: Date.now(), data } satisfies Rec)); done.set(d, e);
      }
    } catch (e) { console.warn('Autosave failed', e); } finally { busy = false; }
  };
  setInterval(run, every); document.addEventListener('visibilitychange', () => { if (document.hidden) void run(); });
  return run;
}
