import { icons, type IconName } from './icons';
type Child = Node | string | null | undefined | false;
type Props = { class?: string; title?: string; text?: string; style?: string; [k: string]: unknown };
/** Tiny element helper: on* props are listeners, known DOM properties are assigned, the rest become attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const k in props) {
    const v = props[k]; if (v === undefined || v === null) continue;
    if (k === 'class') e.className = v as string; else if (k === 'text') e.textContent = v as string; else if (k === 'style') e.style.cssText = v as string;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k in e && typeof v !== 'string') (e as never as Record<string, unknown>)[k] = v;
    else if (v !== false) e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c || c === '') e.append(c as Node | string);
  return e;
}
export function icon(n: IconName | string, size = 18): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('width', String(size)); s.setAttribute('height', String(size)); s.setAttribute('aria-hidden', 'true'); s.classList.add('ic');
  p.setAttribute('d', (icons as Record<string, string>)[n] ?? n); s.append(p);
  return s;
}
export const iconBtn = (n: IconName, title: string, onclick: (e: MouseEvent) => void, cls = '') => h('button', { class: 'ib ' + cls, title, 'aria-label': title, type: 'button', onclick }, icon(n));
/** Pointer drag with capture; coordinates are relative to el. */
export function dragOn(el: HTMLElement, move: (x: number, y: number, e: PointerEvent, first: boolean) => void, end?: () => void) {
  el.addEventListener('pointerdown', e => {
    if (e.button) return; e.preventDefault(); el.setPointerCapture(e.pointerId);
    const f = (q: PointerEvent, first = false) => { const r = el.getBoundingClientRect(); move(q.clientX - r.left, q.clientY - r.top, q, first); }, m = (q: PointerEvent) => f(q);
    f(e, true); el.addEventListener('pointermove', m);
    const up = () => { el.removeEventListener('pointermove', m); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); end?.(); };
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
}
let pop: HTMLElement | null = null, popClose: (() => void) | null = null;
export function closePopover() { pop?.remove(); pop = null; const c = popClose; popClose = null; c?.(); }
/** Anchored popover; closes on outside press or Escape. */
export function popover(anchor: Element, content: HTMLElement, onclose?: () => void) {
  closePopover();
  const p = pop = h('div', { class: 'pop' }, content); document.body.append(p); popClose = onclose ?? null;
  const a = anchor.getBoundingClientRect(), r = p.getBoundingClientRect();
  p.style.left = Math.max(6, Math.min(innerWidth - r.width - 6, a.left)) + 'px';
  p.style.top = (a.bottom + 4 + r.height > innerHeight ? Math.max(6, a.top - r.height - 4) : a.bottom + 4) + 'px';
  return p;
}
addEventListener('pointerdown', e => { if (pop && !pop.contains(e.target as Node)) closePopover(); }, true);
addEventListener('keydown', e => { if (pop && e.key === 'Escape') { closePopover(); e.stopPropagation(); } }, true);

/** Floating, draggable dialog. Non-modal dialogs leave the canvas visible and pannable for live preview. */
export function dialog(title: string, body: HTMLElement, o: { ok?: string; cancel?: string | null; modal?: boolean; wide?: boolean; onok?: () => void | false | Promise<void | false>; oncancel?: () => void; extra?: HTMLElement[] } = {}) {
  const box = h('div', { class: 'dlg' + (o.wide ? ' wide' : ''), role: 'dialog', 'aria-label': title, 'aria-modal': o.modal !== false ? 'true' : 'false' }), back = h('div', { class: 'dlgback' + (o.modal === false ? ' live' : '') }, box), prev = document.activeElement as HTMLElement | null;
  const close = () => { back.remove(); removeEventListener('keydown', key, true); prev?.focus?.(); };
  const cancel = () => { close(); o.oncancel?.(); }, ok = async () => { if (await o.onok?.() === false) return; close(); };
  const key = (e: KeyboardEvent) => {
    if (document.querySelector('.pop')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); e.stopPropagation(); (document.activeElement as HTMLElement)?.blur(); void ok(); }
    else if (!back.contains(e.target as Node) || e.ctrlKey || e.metaKey) { if (!(e.target instanceof HTMLInputElement)) e.stopPropagation(); }
    if (e.key === 'Tab') { const f = [...box.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex]')].filter(x => x.offsetParent), i = f.indexOf(document.activeElement as HTMLElement); if (f.length && (i < 0 || (e.shiftKey ? i === 0 : i === f.length - 1))) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); } }
  };
  const head = h('div', { class: 'dlghead' }, h('span', { text: title }), iconBtn('close', 'Close', cancel));
  box.append(head, h('div', { class: 'dlgbody' }, body), h('div', { class: 'dlgfoot' }, ...(o.extra ?? []), h('span', { class: 'grow' }), o.cancel === null ? null : h('button', { class: 'btn', type: 'button', text: o.cancel ?? 'Cancel', onclick: cancel }), h('button', { class: 'btn primary', type: 'button', text: o.ok ?? 'OK', onclick: () => void ok() })));
  document.body.append(back);
  if (o.modal === false) { box.style.left = Math.max(70, innerWidth - 300 - box.offsetWidth - 20) + 'px'; box.style.top = '96px'; }
  let sx = 0, sy = 0;
  head.addEventListener('pointerdown', e => { if ((e.target as Element).closest('button')) return; const r = box.getBoundingClientRect(); sx = e.clientX - r.left; sy = e.clientY - r.top; head.setPointerCapture(e.pointerId); const m = (q: PointerEvent) => { box.style.position = 'fixed'; box.style.margin = '0'; box.style.left = Math.max(0, Math.min(innerWidth - 80, q.clientX - sx)) + 'px'; box.style.top = Math.max(0, Math.min(innerHeight - 40, q.clientY - sy)) + 'px'; }; head.addEventListener('pointermove', m); head.addEventListener('pointerup', () => head.removeEventListener('pointermove', m), { once: true }); });
  addEventListener('keydown', key, true);
  requestAnimationFrame(() => { const f = box.querySelector<HTMLElement>('.dlgbody input[type=text],.dlgbody input[type=number],.dlgbody select') ?? box.querySelector<HTMLElement>('.primary'); f?.focus(); if (f instanceof HTMLInputElement) f.select(); });
  return { close, cancel, box };
}
