import { test as base, expect, type Page } from '@playwright/test';

/** Fails a test on page errors, console errors or any request that leaves the origin. */
export const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    const bad: string[] = [];
    page.on('pageerror', e => bad.push('pageerror: ' + e.message)); page.on('console', m => { if (m.type() === 'error') bad.push('console: ' + m.text()); });
    page.on('request', r => { if (!/^(http:\/\/localhost:4173|blob:|data:)/.test(r.url())) bad.push('external request: ' + r.url()); });
    await page.goto('/'); await page.waitForFunction(() => 'photocopy' in window);
    await use(page);
    expect(bad).toEqual([]);
  },
});
export { expect };
/* eslint-disable @typescript-eslint/no-explicit-any */
declare global { interface Window { photocopy: any } }

export const newDoc = (page: Page, w: number, h: number, bg: string | null = '#ffffff') => page.evaluate(([w, h, bg]) => { const { app, ops } = window.photocopy; app.addDoc(ops.createDoc(app, 'test', w, h, bg)); app.zoomTo(1); app.show.snap = false; }, [w, h, bg] as const);
/** Landscape with a sun, used wherever realistic content matters. */
export const photo = (page: Page) => page.evaluate(() => {
  const { app, ops } = window.photocopy, c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d')!;
  const s = g.createLinearGradient(0, 0, 0, 400); s.addColorStop(0, '#2b5c9e'); s.addColorStop(1, '#f2b880'); g.fillStyle = s; g.fillRect(0, 0, 900, 600); g.fillStyle = '#ffe9b0'; g.beginPath(); g.arc(640, 260, 50, 0, 7); g.fill();
  for (let k = 0; k < 4; k++) { g.fillStyle = ['#7a7fa8', '#4f5f86', '#2f4766', '#1c3247'][k]; g.beginPath(); g.moveTo(0, 600); for (let x = 0; x <= 900; x += 5) g.lineTo(x, 330 + k * 60 + Math.sin(x / (90 - k * 13) + k * 2) * 40 + Math.sin(x / 23 + k) * 9); g.lineTo(900, 600); g.fill(); }
  app.addDoc(ops.docFromCanvas(app, 'photo.png', c)); app.zoomTo(1); app.show.snap = false;
});
/** Composite pixel as [r,g,b,a]. */
export const px = (page: Page, x: number, y: number): Promise<number[]> => page.evaluate(([x, y]) => Array.from(window.photocopy.app.comp.pixel(window.photocopy.app.doc, x, y)), [x, y] as const) as Promise<number[]>;
export const run = (page: Page, id: string) => page.evaluate(id => window.photocopy.cmd.run(id), id);
export const tool = (page: Page, id: string, opt: Record<string, unknown> = {}) => page.evaluate(([id, o]) => { const { app } = window.photocopy; app.setTool(id); for (const k in o as object) app.setOpt(k, (o as any)[k]); }, [id, opt] as const);
/** Document point to page point, once pending layout changes have settled. */
const at = (page: Page, x: number, y: number) => page.evaluate(async ([x, y]) => { for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r)); const { app } = window.photocopy, v = app.doc.view, r = app.overlay.getBoundingClientRect(), d = devicePixelRatio; return [r.left + (x * v.scale + v.tx) / d, r.top + (y * v.scale + v.ty) / d]; }, [x, y] as const);
/** Some engines resolve mouse.up() before the page has handled it. */
const release = async (page: Page, up: () => Promise<void>) => { const n = await page.evaluate(() => { const w = window as any; if (w.ups === undefined) { w.ups = 0; addEventListener('pointerup', () => w.ups++); } return w.ups; }); await up(); await page.waitForFunction(n => (window as any).ups > n, n); await idle(page); };
export async function drag(page: Page, pts: [number, number][], steps = 8) { const q = []; for (const [x, y] of pts) q.push(await at(page, x, y)); await page.mouse.move(q[0][0], q[0][1]); await page.mouse.down(); for (const [x, y] of q.slice(1)) await page.mouse.move(x, y, { steps }); await release(page, () => page.mouse.up()); }
export async function click(page: Page, x: number, y: number) { const [a, b] = await at(page, x, y); await release(page, () => page.mouse.click(a, b)); }
export const idle = (page: Page) => page.waitForFunction(() => !window.photocopy.app.busyText && !(window.photocopy.app.tool.id !== 'pen' && window.photocopy.app.tool.id !== 'text' && window.photocopy.app.tool.id !== 'transform' && window.photocopy.app.tool.id !== 'crop' && window.photocopy.app.tool.id !== 'polylasso' && window.photocopy.app.tool.pending?.()));
export const near = (a: number[], b: number[], tol = 2) => { for (let i = 0; i < b.length; i++) expect(Math.abs(a[i] - b[i]), `channel ${i}: got ${a} want ${b}`).toBeLessThanOrEqual(tol); };
export const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/shots/${name}.png` });
