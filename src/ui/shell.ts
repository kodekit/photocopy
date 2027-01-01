import type { App, Tool } from '../app';
import { R } from '../gpu/params';
import type { CropTool, TransformTool } from '../tools/move';
import { DYNAMICS, brushTip } from '../tools/paint';
import type { TextTool } from '../tools/vector';
import { closeDoc, scText, type Commands } from './commands';
import { closePopover, h, icon, iconBtn, popover } from './dom';
import { colorPanel, histogramPanel, historyPanel, layersPanel, menuOf, propsPanel } from './panels';
import { colorPicker, paramForm, range } from './widgets';
import { forget, loadNative, recovered } from '../io/native';

export function buildShell(app: App, cmd: Commands) {
  const $ = (id: string) => document.getElementById(id)!;

  // ---- menu bar ----
  const bar = $('menubar'); let open = -1;
  const show = (i: number) => { open = i; const b = btns[i]; popover(b, menuOf(cmd, cmd.menus[i][1]), () => { b.classList.remove('on'); open = -1; }).classList.add('mpop'); b.classList.add('on'); };
  const btns = cmd.menus.map(([t], i) => h('button', { type: 'button', text: t, 'aria-haspopup': 'menu', onpointerdown: (e: Event) => { e.stopPropagation(); if (open === i) closePopover(); else show(i); }, onclick: (e: MouseEvent) => { if (!e.detail) show(i); }, onpointerenter: () => { if (open >= 0 && open !== i) show(i); } }));
  bar.append(...btns, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'findbtn', text: 'Find command', title: 'Search all commands', onclick: () => palette(app, cmd) }, h('kbd', { text: scText('Mod+K') })));
  document.addEventListener('pc-palette', () => palette(app, cmd));

  // ---- toolbar ----
  const tb = $('toolbar'), groups = new Map<string, Tool[]>(), current = new Map<string, string>();
  for (const t of app.tools.values()) if (t.group !== 'hidden') groups.set(t.group, [...groups.get(t.group) ?? [], t]);
  for (const g of ['rect', 'ellipse', 'polygon', 'star', 'line']) { const v = groups.get(g); if (v) { groups.set('shapes', [...groups.get('shapes') ?? [], ...v]); groups.delete(g); } }
  const tip = (t: Tool) => t.name + (t.sc ? ` (${t.sc})` : '');
  const tbtns = [...groups].map(([g, ts]) => {
    const b = h('button', { type: 'button', class: 'tool' + (ts.length > 1 ? ' more' : '') }); const cur = () => ts.find(t => t.id === current.get(g)) ?? ts[0]; let hold = 0;
    const menu = () => popover(b, h('div', { class: 'menu' }, ...ts.map(t => h('button', { type: 'button', onclick: () => { closePopover(); app.setTool(t.id); } }, icon(t.icon), h('span', { text: t.name }), t.sc ? h('kbd', { text: t.sc }) : null)))).classList.add('side');
    const place = () => { menu(); const p = document.querySelector<HTMLElement>('.pop.side')!, r = b.getBoundingClientRect(); p.style.left = r.right + 4 + 'px'; p.style.top = Math.min(r.top, innerHeight - p.offsetHeight - 6) + 'px'; };
    b.onpointerdown = () => { hold = window.setTimeout(() => { hold = 0; if (ts.length > 1) place(); }, 320); }; b.onclick = () => { const held = !hold; clearTimeout(hold); hold = 0; if (held && document.querySelector('.pop.side')) return; if (app.tool === cur() && ts.length > 1) place(); else app.setTool(cur().id); }; b.oncontextmenu = e => { e.preventDefault(); clearTimeout(hold); hold = 0; if (ts.length > 1) place(); };
    return { g, ts, paint: () => { if (ts.includes(app.tool)) current.set(g, app.tool.id); const t = cur(); b.replaceChildren(icon(t.icon, 20)); b.title = tip(t); b.setAttribute('aria-label', t.name); b.setAttribute('aria-pressed', String(ts.includes(app.tool))); b.classList.toggle('on', ts.includes(app.tool)); }, b };
  });
  const fg = h('button', { type: 'button', class: 'fg', title: 'Foreground color', 'aria-label': 'Foreground color' }), bg = h('button', { type: 'button', class: 'bg', title: 'Background color', 'aria-label': 'Background color' });
  for (const [b, k] of [[fg, 'fg'], [bg, 'bg']] as const) b.onclick = () => popover(b, colorPicker(app[k], c => app.setColor(k, c)).el);
  const paintC = () => { fg.style.background = app.fg; bg.style.background = app.bg; }; app.on('color', paintC); paintC();
  tb.append(...tbtns.map(t => t.b), h('div', { class: 'fgbg' }, bg, fg));
  app.on('tool', () => tbtns.forEach(t => t.paint()));
  (app as unknown as { cycle: (k: string) => boolean }).cycle = k => {
    const all = [...app.tools.values()].filter(t => t.sc === k && t.group !== 'hidden'); if (!all.length) return false;
    const i = all.indexOf(app.tool); app.setTool(i >= 0 ? all[(i + 1) % all.length].id : (all.find(t => [...current.values()].includes(t.id)) ?? all[0]).id); return true;
  };

  // ---- option bar ----
  const ob = $('optbar'); type Form = ReturnType<typeof paramForm>; let shown = '', form = null as Form | null, dyn = null as Form | null;
  const drawOpts = () => {
    const t = app.tool;
    if (t.id === 'transform') {
      const T = t as unknown as TransformTool, v = T.values, F: [Parameters<TransformTool['setValue']>[0], string, string][] = [['x', 'X', ''], ['y', 'Y', ''], ['w', 'W', 'px'], ['h', 'H', 'px'], ['sx', 'Scale X', '%'], ['sy', 'Scale Y', '%'], ['a', 'Angle', '°']];
      if (shown === t.id) { F.forEach(([k]) => { const i = ob.querySelector<HTMLInputElement>(`[data-k=${k}]`)!; if (i !== document.activeElement) i.value = v[k].toFixed(k === 'x' || k === 'y' || k === 'w' || k === 'h' ? 0 : 1); }); return; }
      ob.replaceChildren(h('b', { text: t.name }), ...F.map(([k, n, u]) => { const i = h('input', { type: 'number', step: 'any', 'data-k': k, 'aria-label': n }); i.value = v[k].toFixed(1); i.onchange = () => T.setValue(k, i.valueAsNumber); return h('label', { class: 'f' }, h('span', { text: n }), h('span', { class: 'num' }, i, u ? h('i', { text: u }) : null)); }), h('button', { class: 'btn sm', type: 'button', text: 'Flip H', onclick: () => T.flip(true) }), h('button', { class: 'btn sm', type: 'button', text: 'Flip V', onclick: () => T.flip(false) }), h('span', { class: 'grow' }), h('button', { class: 'btn sm', type: 'button', text: 'Cancel', onclick: () => T.cancel() }), h('button', { class: 'btn sm primary', type: 'button', text: 'Apply', onclick: () => T.commit() }));
      shown = t.id; return;
    }
    if (shown === t.id) { if (!ob.contains(document.activeElement) || t.id === 'crop') form?.set(t.opt!); if (!document.querySelector('.pop')) dyn?.set(t.opt!); return; }
    shown = t.id; dyn = null; const ps = t.params ?? [], main = ps.filter(p => !t.ring || !DYNAMICS.has(p.key)), more = ps.filter(p => t.ring && DYNAMICS.has(p.key));
    form = paramForm(main, t.opt!, v => { for (const k in v) if (v[k] !== t.opt![k]) { app.setOpt(k, v[k], t); if (t.id === 'crop' && k === 'ratio') (t as unknown as CropTool).refit(); if (t.id === 'crop' && k === 'angle') (t as unknown as CropTool).inset(); if (t.id === 'text') styleText(k, v[k]); } }, true);
    const kids: HTMLElement[] = [h('b', { text: t.name }), form.el];
    if (more.length) { const b = h('button', { class: 'btn sm', type: 'button', text: 'Brush settings' }); b.onclick = () => { dyn = paramForm(more, t.opt!, v => { for (const k in v) if (v[k] !== t.opt![k]) app.setOpt(k, v[k], t); }); popover(b, h('div', { class: 'popform' }, dyn.el, h('div', { class: 'row' }, h('button', { class: 'btn sm', type: 'button', text: 'Round tip', onclick: () => { brushTip.tip = null; } }), h('button', { class: 'btn sm', type: 'button', text: 'Tip from selection', onclick: () => { closePopover(); void cmd.run('defbrush'); } })))); }; kids.push(b); }
    if (t.id === 'crop') { const C = t as unknown as CropTool; kids.push(h('span', { class: 'grow' }), h('button', { class: 'btn sm', type: 'button', text: 'Reset', onclick: () => C.cancel() }), h('button', { class: 'btn sm primary', type: 'button', text: 'Crop', onclick: () => C.apply() })); }
    if (t.id === 'zoom') kids.push(...['fit', '100'].map(i => h('button', { class: 'btn sm', type: 'button', text: cmd.map.get(i)!.label, onclick: () => void cmd.run(i) })));
    ob.replaceChildren(...kids); $('hint').textContent = t.hint ?? '';
  };
  const styleText = (k: string, v: unknown) => { const T = app.tools.get('text') as unknown as TextTool, l = T.editing ?? app.doc?.primary; if (!l?.text || l.locked) return; l.text = { ...l.text, [k]: k === 'weight' ? +(v as string) : v } as never; if (T.editing) { T.restyled = true; T.refresh(); } else { app.rasterize(l); app.commit('Text style', 'ts' + l.id); } };
  app.on('tool', drawOpts); app.on('tool', () => { if (shown !== 'transform') $('hint').textContent = app.tool.hint ?? ''; else $('hint').textContent = app.tool.hint ?? ''; });
  app.on('color', () => { const T = app.tools.get('text') as unknown as TextTool; if (T.editing) { T.editing.text = { ...T.editing.text!, color: app.fg }; T.restyled = true; T.refresh(); } });

  // ---- document tabs ----
  const tabs = $('tabs'); const drawTabs = () => {
    tabs.replaceChildren(...app.docs.map(d => h('div', { class: 'dtab' + (d === app.doc ? ' on' : ''), onauxclick: (e: MouseEvent) => { if (e.button === 1) void closeDoc(app, d); } }, h('button', { type: 'button', class: 'nm', text: (d.dirty ? '• ' : '') + d.name, title: d.name, onclick: () => app.setDoc(d) }), iconBtn('close', 'Close ' + d.name, () => void closeDoc(app, d)))));
    document.title = app.doc ? `${app.doc.name} - Photocopy` : 'Photocopy'; $('home').hidden = !!app.doc; document.body.classList.toggle('nodoc', !app.doc); if (!app.doc) void drawHome();
  };
  app.on(['docs', 'ui'], drawTabs);

  // ---- home ----
  const home = $('home');
  const drawHome = async () => {
    const rec = h('div', { class: 'recov' });
    home.replaceChildren(h('h1', { text: 'Photocopy' }), h('p', { text: 'Edit photos and PSD files in your browser. Nothing is uploaded.' }), h('div', { class: 'row' }, h('button', { class: 'btn primary lg', type: 'button', text: 'Open file', onclick: () => void cmd.run('open') }), h('button', { class: 'btn lg', type: 'button', text: 'New document', onclick: () => void cmd.run('new') })), h('p', { class: 'dim', text: 'Or drop a PSD, PNG, JPEG, WebP, AVIF, GIF or SVG here, or paste an image.' }), rec);
    const rs = await recovered().catch(() => []); if (!rs.length || app.doc) return;
    rec.replaceChildren(h('div', { class: 'sec', text: 'Recovered unsaved work' }), ...rs.sort((a, b) => b.time - a.time).map(r => { const row = h('div', { class: 'item' }, h('button', { class: 'lnk', type: 'button', text: `${r.name}, ${new Date(r.time).toLocaleString()}`, onclick: () => void app.busy('Restoring', async () => { const d = await loadNative(await new Blob([r.data]).arrayBuffer()); d.commit('Recovered'); app.addDoc(d); await forget(r.uid); }) }), iconBtn('trash', 'Discard', () => { void forget(r.uid); row.remove(); })); return row; }));
  };

  // ---- right dock ----
  const dock = $('dock'), tabbed = (cls: string, items: [string, HTMLElement][]) => { const bs = items.map(([n, e], i) => h('button', { type: 'button', class: 'tab' + (i ? '' : ' on'), text: n, onclick: () => items.forEach(([, q], j) => { q.hidden = i !== j; bs[j].classList.toggle('on', i === j); if (i === j) q.dispatchEvent(new Event('shown')); }) })); items.forEach(([, e], i) => { e.hidden = i > 0; }); return h('section', { class: 'dk ' + cls }, h('div', { class: 'tabs' }, ...bs), ...items.map(i => i[1])); };
  dock.append(tabbed('d1', [['Color', colorPanel(app)], ['Histogram', histogramPanel(app)]]), tabbed('d2', [['Properties', propsPanel(app, cmd)], ['History', historyPanel(app)]]), tabbed('d3', [['Layers', layersPanel(app, cmd)]]));
  $('docktoggle').append(icon('caret', 14)); $('docktoggle').onclick = () => document.body.classList.toggle('nodock');

  // ---- status bar ----
  const z = range(R('z', 'Zoom', 1, 3200, 100, 1, '%'), 100, v => app.zoomTo(v / 100)), zi = z.el.querySelector<HTMLInputElement>('input[type=number]')!; zi.setAttribute('aria-label', 'Zoom'); $('zoom').append(zi, '%');
  const stat = () => { const d = app.doc; $('zoom').hidden = !d; $('dims').textContent = d ? `${d.w} x ${d.h} px` : ''; if (d && document.activeElement !== zi) zi.value = String(+(d.view.scale * 100).toFixed(d.view.scale < .1 ? 1 : 0)); }; app.on(['view', 'docs', 'ui'], stat); stat();
  app.on('busy', () => { const b = $('busy'); b.hidden = !app.busyText; b.textContent = app.busyText + '…'; });
  app.emit('tool', 'docs', 'color');
}

/** Fuzzy command search. */
export function palette(app: App, cmd: Commands) {
  if (document.querySelector('.pal')) return; const inp = h('input', { type: 'text', placeholder: 'Type a command, filter or tool', 'aria-label': 'Find command', spellcheck: false }), list = h('div', { class: 'menu' }), box = h('div', { class: 'pal', role: 'dialog', 'aria-label': 'Find command' }, inp, list), back = h('div', { class: 'palback' }, box);
  const path = new Map<string, string>(), rec = (p: string, its: import('./commands').MenuItem[]) => { for (const i of its) if (typeof i !== 'string') rec(p + ' › ' + i.label, i.items); else if (i !== '-') path.set(i, p); }; cmd.menus.forEach(([t, its]) => rec(t, its));
  const all = [...cmd.map.values()].filter(c => c.id !== 'find'); let res = all, cur = 0; const close = () => { back.remove(); app.view.focus(); };
  const score = (c: string, q: string) => { const s = c.toLowerCase(), i = s.indexOf(q); if (i >= 0) return (i === 0 ? 0 : s[i - 1] === ' ' ? 1 : 2) + s.length / 100; let p = -1, g = 5; for (const ch of q) { const n = s.indexOf(ch, p + 1); if (n < 0) return 99; g += p >= 0 ? (n - p - 1) * .5 : 0; p = n; } return g; };
  const draw = () => { const q = inp.value.trim().toLowerCase(); res = (q ? all.map(c => ({ c, s: score(c.label, q) })).filter(x => x.s < 20).sort((a, b) => a.s - b.s).map(x => x.c) : all).slice(0, 12); cur = Math.min(cur, Math.max(0, res.length - 1)); list.replaceChildren(...(res.length ? res.map((c, i) => h('button', { type: 'button', class: i === cur ? 'on' : '', disabled: !cmd.enabled(c), onclick: () => go(c.id) }, h('span', { text: c.label }), h('span', { class: 'dim', text: path.get(c.id) ?? 'Tool' }), c.sc ? h('kbd', { text: scText(c.sc.split(' ')[0]) }) : null)) : [h('p', { class: 'dim pad', text: 'No matching command.' })])); };
  const go = (id: string) => { close(); void cmd.run(id); };
  inp.oninput = () => { cur = 0; draw(); }; box.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') close(); else if (e.key === 'ArrowDown') { cur = (cur + 1) % Math.max(1, res.length); draw(); e.preventDefault(); } else if (e.key === 'ArrowUp') { cur = (cur + res.length - 1) % Math.max(1, res.length); draw(); e.preventDefault(); } else if (e.key === 'Enter' && res[cur]) { e.preventDefault(); go(res[cur].id); } };
  back.onpointerdown = e => { if (e.target === back) close(); }; document.body.append(back); draw(); inp.focus();
}
