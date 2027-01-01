import './style.css';
import { App, type Tool } from './app';
import { startAutosave } from './io/native';
import { openFile } from './io/files';
import { CropTool, MoveTool, TransformTool } from './tools/move';
import { paintTools } from './tools/paint';
import { selectTools } from './tools/select';
import { vectorTools } from './tools/vector';
import { Commands } from './ui/commands';
import { h } from './ui/dom';
import { icons } from './ui/icons';
import { bindInput } from './ui/input';
import { buildShell } from './ui/shell';
import * as ops from './ops';

function start() {
  const app = new App(document.getElementById('gl') as HTMLCanvasElement, document.getElementById('ov') as HTMLCanvasElement);
  const zoom: Tool = { id: 'zoom', name: 'Zoom', icon: icons.zoom, group: 'view', sc: 'Z', cursor: 'zoom-in', hint: 'Click to zoom in, Alt-click to zoom out.', down: p => app.zoomAt(p.alt ? .5 : 2, p.sx, p.sy) };
  const hand: Tool = { id: 'hand', name: 'Hand', icon: icons.hand, group: 'view', sc: 'H', cursor: 'grab' };
  for (const t of [new MoveTool(app), ...selectTools(app), new CropTool(app), ...paintTools(app), ...vectorTools(app), hand, zoom, new TransformTool(app)]) app.addTool(t);
  app.setTool('move');
  const cmd = new Commands(app);
  buildShell(app, cmd); bindInput(app, cmd);
  const autosave = startAutosave(app);
  // Scripting hook: everything here is also available from the browser console.
  Object.assign(window, { photocopy: { app, cmd, ops, autosave } });
  const lq = (window as unknown as { launchQueue?: { setConsumer(f: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue;
  lq?.setConsumer(async p => { for (const f of p.files) await openFile(app, await f.getFile(), f.name.endsWith('.photocopy') ? f : null); });
  if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('./sw.js').catch(() => {});
}
try { start(); } catch (e) { console.error(e); document.body.replaceChildren(h('div', { class: 'fatal' }, h('h1', { text: 'Photocopy could not start' }), h('p', { text: (e as Error).message }))); }
