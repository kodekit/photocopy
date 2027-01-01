import type { App } from '../app';
import type { Doc } from '../core/doc';
import { canvasBlob, ctx2d, makeCanvas } from '../core/pixels';
import { addRaster, docFromCanvas } from '../ops';
import { forget, isNative, loadNative, saveNative } from './native';

export const ACCEPT = 'image/*,.psd,.psb,.photocopy,.cube,.svg';
const base = (n: string) => n.replace(/\.[^.]+$/, '');

export async function decodeImage(blob: Blob): Promise<HTMLCanvasElement> {
  let src: ImageBitmap | HTMLImageElement;
  try { if (/svg/.test(blob.type)) throw 0; src = await createImageBitmap(blob); }
  catch {
    // SVG, and formats only <img> can decode.
    const url = URL.createObjectURL(blob), im = new Image();
    try { im.src = url; await im.decode(); } catch { throw new Error('This image format is not supported by your browser'); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    src = im;
  }
  let w = 'naturalWidth' in src ? src.naturalWidth || 1024 : src.width, h = 'naturalHeight' in src ? src.naturalHeight || 1024 : src.height;
  // Small vector art is opened at a useful resolution.
  if (/svg/.test(blob.type) && Math.max(w, h) < 1024) { const k = 1024 / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
  const c = makeCanvas(w, h), g = ctx2d(c); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, w, h);
  if ('close' in src) src.close();
  return c;
}
export async function openFile(app: App, f: File, handle: FileSystemFileHandle | null = null, place = false) {
  await app.busy(`Opening ${f.name}`, async () => {
    const buf = await f.arrayBuffer(), u = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
    if (isNative(u)) { const d = await loadNative(buf); d.name = f.name; d.fileHandle = handle; d.commit('Open'); d.markSaved(); app.addDoc(d); return; }
    if (u[0] === 0x38 && u[1] === 0x42 && u[2] === 0x50 && u[3] === 0x53) {
      const { importPsd } = await import('./psd'), { doc, notes } = importPsd(app, f.name, buf); doc.commit('Open'); doc.markSaved(); app.addDoc(doc);
      if (notes.length) app.toast('Not fully supported: ' + notes.join(', '), 8000);
      return;
    }
    const c = await decodeImage(f);
    if (place && app.doc) { const d = app.doc; addRaster(app, base(f.name), c, Math.round((d.w - c.width) / 2), Math.round((d.h - c.height) / 2), 'Place image'); }
    else { const d = docFromCanvas(app, f.name, c); app.addDoc(d); }
  });
}
interface PickerWindow { showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]>; showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> }
const W = window as unknown as PickerWindow;
export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = multiple; i.onchange = () => res([...i.files ?? []]); i.oncancel = () => res([]); i.click(); });
}
export async function openDialog(app: App, place = false) { for (const f of await pickFile(ACCEPT, true)) await openFile(app, f, null, place); }

export function download(b: Blob, name: string) { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); }
async function write(h: FileSystemFileHandle, b: Blob) { const w = await h.createWritable(); await w.write(b); await w.close(); }
export async function saveProject(app: App, as = false) {
  const d = app.doc; if (!d) return;
  const name = base(d.name) + '.photocopy'; let h = as ? null : d.fileHandle;
  // The picker needs the click's user activation, so ask before encoding.
  if (!h && W.showSaveFilePicker) { try { h = await W.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Photocopy project', accept: { 'application/x-photocopy': ['.photocopy'] } }] }); } catch (e) { if ((e as Error).name === 'AbortError') return; } }
  await app.busy('Saving', async () => {
    const e = d.history[d.index], b = await saveNative(app, d);
    if (h) { await write(h, b); d.fileHandle = h; d.name = h.name; } else { download(b, name); d.name = name; }
    d.savedAt = e; void forget(d.uid); app.toast('Project saved'); app.emit('docs');
  });
}
export async function savePsd(app: App) {
  const d = app.doc; if (!d) return;
  await app.busy('Writing PSD', async () => {
    const { exportPsd } = await import('./psd'), { data, notes } = exportPsd(app);
    download(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/vnd.adobe.photoshop' }), base(d.name) + '.psd');
    if (notes.length) app.toast(`PSD has no equivalent for: ${notes.join(', ')}. Those layers were left out; save a project to keep them.`, 9000);
  });
}
export interface ExportOpts { type: 'png' | 'jpeg' | 'webp'; quality: number; scale: number; matte: string }
export async function encode(app: App, d: Doc, o: ExportOpts): Promise<Blob> {
  const k = o.scale / 100; let c = app.comp.render(d, { x: 0, y: 0, w: d.w, h: d.h }, k);
  if (o.type === 'jpeg') { const m = makeCanvas(c.width, c.height), g = ctx2d(m); g.fillStyle = o.matte; g.fillRect(0, 0, m.width, m.height); g.drawImage(c, 0, 0); c = m; }
  const b = await canvasBlob(c, 'image/' + o.type, o.type === 'png' ? undefined : o.quality / 100);
  if (b.type !== 'image/' + o.type) throw new Error(`Your browser cannot write ${o.type.toUpperCase()} files`);
  return b;
}
export const exportName = (d: Doc, o: ExportOpts) => `${base(d.name)}.${o.type === 'jpeg' ? 'jpg' : o.type}`;
