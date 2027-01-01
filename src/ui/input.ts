import type { App, Tool } from '../app';
import type { PtrInfo, Guide } from '../core/types';
import type { Pt } from '../core/geom';
import { decodeImage, openFile } from '../io/files';
import { paste } from '../ops';
import type { Commands } from './commands';

export function bindInput(app: App, cmd: Commands) {
  const el = app.overlay; let active: Tool | null = null, panning: { x: number; y: number; tx: number; ty: number } | null = null, space = false, guide: Guide | null = null; const touches = new Map<number, Pt>(); let pinch: { d: number; c: Pt } | null = null, lastUp = 0, lastPt: Pt = { x: 0, y: 0 };
  const info = (e: PointerEvent): PtrInfo => { const r = el.getBoundingClientRect(), d = app.dpr, sx = (e.clientX - r.left) * d, sy = (e.clientY - r.top) * d, p = app.doc ? app.toDoc(sx, sy) : { x: 0, y: 0 }; return { ...p, sx, sy, pressure: e.pointerType === 'pen' ? e.pressure : 1, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, button: e.button }; };
  const cursor = () => { el.style.cursor = !app.doc ? 'default' : panning ? 'grabbing' : space || app.tool.id === 'hand' ? 'grab' : app.tool.cursor ?? 'default'; }; app.on(['tool', 'docs'], cursor);
  const nearGuide = (p: PtrInfo) => app.show.guides && app.tool.id === 'move' ? app.doc!.guides.find(g => Math.abs((g.axis === 'x' ? p.x : p.y) - g.pos) * app.doc!.view.scale < 4 * app.dpr) : undefined;

  el.addEventListener('mousedown', e => e.preventDefault()); // keep focus in the text editor when a click opens it
  el.addEventListener('pointerdown', e => {
    if (!app.doc) return; if (document.activeElement instanceof HTMLElement && document.activeElement !== el) { const t = document.activeElement; if (!t.classList.contains('textedit')) t.blur(); }
    el.setPointerCapture(e.pointerId); const p = info(e);
    if (e.pointerType === 'touch') { touches.set(e.pointerId, { x: p.sx, y: p.sy }); if (touches.size === 2) { if (active) { active.cancel?.(); active = null; } const [a, b] = [...touches.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; return; } }
    if (e.button === 1 || (e.button === 0 && (space || app.tool.id === 'hand'))) { panning = { x: p.sx, y: p.sy, tx: app.doc.view.tx, ty: app.doc.view.ty }; cursor(); e.preventDefault(); return; }
    if (e.button) return;
    if (app.show.rulers) { const n = 18 * app.dpr; if (p.sx < n !== p.sy < n) { guide = { axis: p.sx < n ? 'x' : 'y', pos: 0 }; app.doc.guides = [...app.doc.guides, guide]; return; } }
    const g = nearGuide(p); if (g) { guide = { ...g }; app.doc.guides = app.doc.guides.map(q => q === g ? guide! : q); return; }
    active = app.tool; app.pointer = { x: p.x, y: p.y }; active.down?.(p);
  });
  el.addEventListener('pointermove', e => {
    if (!app.doc) return; const p = info(e); app.pointer = { x: p.x, y: p.y }; app.pointerIn = true;
    if (touches.has(e.pointerId)) { touches.set(e.pointerId, { x: p.sx, y: p.sy }); if (pinch && touches.size === 2) { const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y), c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v = app.doc.view; app.setView(v.scale, v.tx + c.x - pinch.c.x, v.ty + c.y - pinch.c.y); app.zoomAt(d / pinch.d, c.x, c.y); pinch = { d, c }; return; } }
    const pos = document.getElementById('pos')!; pos.textContent = `${Math.floor(p.x)}, ${Math.floor(p.y)}`;
    if (panning) { app.setView(app.doc.view.scale, panning.tx + p.sx - panning.x, panning.ty + p.sy - panning.y); return; }
    if (guide) { guide.pos = Math.round(guide.axis === 'x' ? p.x : p.y); app.redraw(); return; }
    if (active) { for (const q of active.ring && e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) active.drag?.(info(q)); }
    else { app.tool.hover?.(p); if (app.tool.id === 'move') { const g = nearGuide(p); el.style.cursor = g ? g.axis === 'x' ? 'col-resize' : 'row-resize' : 'default'; } }
    if (app.tool.ring) app.redraw();
  });
  const up = (e: PointerEvent) => {
    touches.delete(e.pointerId); if (pinch) { if (!touches.size) pinch = null; return; } if (panning) { panning = null; cursor(); return; } if (!app.doc) return; const p = info(e);
    if (guide) { const g = guide, s = g.axis === 'x' ? p.sx : p.sy, n = app.show.rulers ? 18 * app.dpr : 0; guide = null; if (s < n || s > (g.axis === 'x' ? app.view.width : app.view.height)) app.doc.guides = app.doc.guides.filter(q => q !== g); app.commit('Guide'); return; }
    const t = active; active = null; if (!t) return; if (e.type === 'pointercancel') { t.cancel?.(); return; } t.up?.(p);
    const now = performance.now(); if (now - lastUp < 350 && Math.hypot(p.sx - lastPt.x, p.sy - lastPt.y) < 6 * app.dpr) { t.dbl?.(p); lastUp = 0; } else { lastUp = now; lastPt = { x: p.sx, y: p.sy }; }
  };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('pointerleave', () => { app.pointerIn = false; if (app.tool.ring) app.redraw(); });
  el.addEventListener('contextmenu', e => e.preventDefault());
  app.view.parentElement!.addEventListener('wheel', e => {
    if (!app.doc) return; e.preventDefault(); const r = el.getBoundingClientRect(), d = app.dpr, k = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? 400 : 1, v = app.doc.view;
    if (e.ctrlKey || e.metaKey || e.altKey) app.zoomAt(Math.exp(-Math.max(-60, Math.min(60, (e.deltaY || e.deltaX) * k)) * (e.ctrlKey && Math.abs(e.deltaY) < 30 ? .012 : .004)), (e.clientX - r.left) * d, (e.clientY - r.top) * d);
    else { const x = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX, y = e.shiftKey && !e.deltaX ? 0 : e.deltaY; app.setView(v.scale, v.tx - x * k * d, v.ty - y * k * d); }
  }, { passive: false });

  const typing = (t: EventTarget | null) => t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && !['checkbox', 'range', 'button'].includes(t.type));
  let opT = 0;
  addEventListener('keydown', e => {
    if (typing(e.target) || document.querySelector('.dlgback,.palback')) return;
    if (e.code === 'Space') { if (e.target instanceof HTMLButtonElement) return; if (!space) { space = true; cursor(); } e.preventDefault(); return; }
    if (app.doc && !e.ctrlKey && !e.metaKey && app.tool.key?.(e)) { e.preventDefault(); return; }
    if (cmd.key(e)) { e.preventDefault(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key, o = app.tool.opt;
    if (k === 'x' || k === 'X') app.swapColors(); else if (k === 'd' || k === 'D') { app.setColor('fg', '#000000'); app.setColor('bg', '#ffffff'); }
    else if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && o && 'size' in o) { const s = e.code === 'BracketLeft' ? -1 : 1; if (e.shiftKey) { if ('hardness' in o) app.setOpt('hardness', Math.max(0, Math.min(100, o.hardness + s * 25))); } else app.setOpt('size', Math.max(1, Math.min(1000, Math.round(o.size + s * Math.max(1, o.size * .12))))); }
    else if (/^\d$/.test(k) && o && 'opacity' in o) { const now = performance.now(), n = +k; app.setOpt('opacity', now - opT < 600 && opT ? Math.max(1, Math.round(o.opacity / 10) % 10 * 10 + n) : n ? n * 10 : 100); opT = now; }
    else if (k === 'Tab') document.body.classList.toggle('nodock'); else if (k === 'Escape' && app.doc) app.tool.cancel?.();
    else if (!(k.length === 1 && (app as unknown as { cycle(k: string): boolean }).cycle(k.toUpperCase()))) return;
    e.preventDefault();
  });
  addEventListener('keyup', e => { if (e.code === 'Space') { space = false; cursor(); } }); addEventListener('blur', () => { space = false; });
  document.addEventListener('paste', e => { if (typing(e.target) || document.querySelector('.dlgback')) return; e.preventDefault(); const f = [...e.clipboardData?.items ?? []].find(i => i.type.startsWith('image/'))?.getAsFile(); app.tool.commit?.(); void app.busy('Pasting', async () => paste(app, f ? await decodeImage(f) : null)); });
  addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } }); addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
  addEventListener('drop', e => { document.body.classList.remove('dropping'); const fs = [...e.dataTransfer?.files ?? []]; if (!fs.length) return; e.preventDefault(); void (async () => { for (const f of fs) await openFile(app, f, null, !!app.doc && e.shiftKey); })(); });
  addEventListener('beforeunload', e => { if (app.docs.some(d => d.dirty)) e.preventDefault(); });
}
