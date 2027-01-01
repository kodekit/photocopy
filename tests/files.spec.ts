import { readFileSync } from 'node:fs';
import { test, expect, newDoc, photo, px, near, run, shot, click } from './helpers';
import type { Page } from '@playwright/test';

const rich = (page: Page) => page.evaluate(() => {
  const { app, ops } = window.photocopy, d = app.doc; app.setColor('fg', '#ffffff');
  const t = { ...ops.textDefaults(app), text: 'Hello PSD', size: 80, weight: 700, m: [1, 0, 60, 0, 1, 40, 0, 0, 1] }; ops.addRaster(app, 'Text', document.createElement('canvas'), 0, 0); Object.assign(d.primary, { kind: 'text', text: t }); app.rasterize(d.primary); d.primary.fx = { dropShadow: { on: true, blend: 'multiply', color: '#000000', opacity: 60, angle: 120, dist: 8, size: 10, spread: 0 } };
  ops.addAdjust(app, 'hue'); d.primary.adjust = { type: 'hue', params: { h: 30, s: 10, l: 0, colorize: false } }; ops.addGroup(app); ops.addLayer(app); ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#e33'; g.fillRect(700, 400, 150, 150); }); d.primary.blend = 'multiply'; d.primary.opacity = .8; ops.addMask(app, 'hide'); d.onMask = false; d.primary.mask.enabled = false; app.commit('rich');
});
const diff = (page: Page) => page.evaluate(() => { const { app } = window.photocopy, [a, b] = app.docs.slice(-2).map((d: any) => app.comp.render(d).getContext('2d').getImageData(0, 0, d.w, d.h).data); let max = 0, sum = 0; for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i] - b[i]); max = Math.max(max, v); sum += v; } return { max, mean: sum / a.length }; });

test('PSD round trip keeps layers, text, styles, masks, blending and appearance', async ({ page }) => {
  await photo(page); await rich(page); const dl = page.waitForEvent('download'); await run(page, 'psd'); const f = await dl; expect(f.suggestedFilename()).toBe('photo.psd'); const path = await f.path(); expect(readFileSync(path).subarray(0, 4).toString()).toBe('8BPS');
  const ch = page.waitForEvent('filechooser'); void run(page, 'open'); await (await ch).setFiles({ name: 'photo.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: readFileSync(path) }); await page.waitForFunction(() => window.photocopy.app.docs.length === 2);
  const t = await page.evaluate(() => { const r = (l: any): any => ({ k: l.kind, b: l.blend, m: !!l.mask, f: l.fx && Object.keys(l.fx), t: l.text?.text, a: l.adjust?.params.h, c: l.children?.map(r) }); return window.photocopy.app.doc.layers.map(r); });
  expect(t.map((l: any) => l.k)).toEqual(['raster', 'text', 'adjust', 'group']); expect(t[1]).toMatchObject({ t: 'Hello PSD', f: ['dropShadow'] }); expect(t[2].a).toBe(30); expect(t[3].c[0]).toMatchObject({ b: 'multiply', m: true });
  const d = await diff(page); expect(d.mean).toBeLessThan(.3); expect(d.max).toBeLessThan(12);
});
test('project round trip is lossless, including smart filters and selection', async ({ page }) => {
  await photo(page); await rich(page); await page.evaluate(async () => { const { app, ops, cmd } = window.photocopy; app.doc.active = [app.doc.layers[0].id]; const s = new ops.FilterSession(app, 'gauss', { r: 6 }); s.commit(true); await cmd.run('all'); Object.assign(window, { showSaveFilePicker: undefined }); });
  const dl = page.waitForEvent('download'); await run(page, 'save'); const path = await (await dl).path(); expect(await page.evaluate(() => window.photocopy.app.doc.dirty)).toBe(false);
  const ch = page.waitForEvent('filechooser'); void run(page, 'open'); await (await ch).setFiles({ name: 'p.photocopy', mimeType: '', buffer: readFileSync(path) }); await page.waitForFunction(() => window.photocopy.app.docs.length === 2);
  expect(await page.evaluate(() => [window.photocopy.app.doc.layers[0].filters[0].type, window.photocopy.app.doc.sel.bounds.w])).toEqual(['gauss', 900]); expect((await diff(page)).max).toBeLessThanOrEqual(1);
});
test('export writes real PNG, JPEG and WebP with the requested size', async ({ page }) => {
  await photo(page); await run(page, 'export'); await expect(page.locator('.exp .dim')).toContainText('900 x 600'); await page.waitForTimeout(300); await shot(page, 'export');
  const dl = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download' }).click(); expect(readFileSync(await (await dl).path()).subarray(1, 4).toString()).toBe('PNG');
  const r = await page.evaluate(async () => { const o: any[] = []; const { app } = window.photocopy; for (const t of ['image/jpeg', 'image/webp']) { const c = app.comp.render(app.doc, undefined, .5); const b: Blob = await new Promise(r => c.toBlob(r, t, .9)); const i = await createImageBitmap(b); o.push(b.type, i.width, i.height); } return o; }); expect(r).toEqual(['image/jpeg', 450, 300, 'image/webp', 450, 300]);
});
test('copy, paste in place, layer via copy, merge and flatten', async ({ page }) => {
  await newDoc(page, 200, 200); await page.evaluate(() => { const { app, ops, cmd } = window.photocopy; ops.addLayer(app); ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#f0f'; g.fillRect(120, 20, 40, 40); }); ops.copy(app); ops.paste(app, null); app.doc.primary.blend = 'difference'; void cmd; });
  near(await px(page, 140, 40), [0, 0, 0]); expect(await page.evaluate(() => window.photocopy.app.doc.primary.x)).toBe(120); await run(page, 'merge'); await run(page, 'flat'); expect(await page.evaluate(() => window.photocopy.app.doc.layers.length)).toBe(1); near(await px(page, 140, 40), [255, 0, 255], 255);
});
test('content-aware fill replaces a selected object', async ({ page }) => {
  await photo(page); await page.evaluate(async () => { const { app, ops } = window.photocopy, d = app.doc, s = ops.selOf(d).invert(); for (let y = 200; y < 320; y++) s.data.fill(255, y * 900 + 580, y * 900 + 700); delete s._b; d.sel = s; await ops.contentFill(app); });
  const c = await px(page, 640, 260); expect(c[0] - c[2], `${c}`).toBeLessThan(60); await run(page, 'none'); await shot(page, 'content-fill');
});
test('autosave recovers unsaved work after a reload', async ({ page }) => {
  await newDoc(page, 120, 80, '#123456'); await page.evaluate(async () => { const { app, ops, autosave } = window.photocopy; ops.addLayer(app); await autosave(); }); page.on('dialog', d => void d.accept()); await page.reload(); const b = page.locator('.recov .lnk'); await expect(b).toContainText('test'); await b.click(); await page.waitForFunction(() => window.photocopy.app.doc); near(await px(page, 50, 50), [18, 52, 86]); expect(await page.evaluate(() => window.photocopy.app.doc.layers.length)).toBe(2);
});
test('works offline after the first visit', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', 'Playwright cannot reload offline in WebKit');
  await page.evaluate(() => navigator.serviceWorker.ready); await context.setOffline(true); await page.reload(); await page.waitForFunction(() => 'photocopy' in window); await newDoc(page, 50, 50); const dl = page.waitForEvent('download'); await run(page, 'psd'); await dl; await context.setOffline(false);
});
test('security policy blocks requests to other origins', async ({ browser }) => {
  const page = await browser.newPage(); await page.goto('http://localhost:4173/'); expect(await page.evaluate(() => fetch('https://example.com/').then(() => 'sent', () => 'blocked'))).toBe('blocked'); await page.close();
});
test('damaged files are reported, not crashed on', async ({ browser }) => {
  const page = await browser.newPage(); await page.goto('http://localhost:4173/'); for (const [n, b] of [['a.psd', '8BPS\0\x01garbage'], ['b.photocopy', 'PCPY\x01\xff\xff\xff\xff'], ['c.png', 'nope']]) { const ch = page.waitForEvent('filechooser'); void run(page, 'open'); await (await ch).setFiles({ name: n, mimeType: n.endsWith('png') ? 'image/png' : '', buffer: Buffer.from(b, 'latin1') }); await expect(page.locator('.toast').last()).toBeVisible(); await page.waitForFunction(() => !window.photocopy.app.busyText); } expect(await page.evaluate(() => window.photocopy.app.docs.length)).toBe(0); await page.close();
});
test('menus, palette, shortcuts and layer panel work from the UI', async ({ page }) => {
  await photo(page); await page.keyboard.press('Control+k'); await page.keyboard.type('curves'); await shot(page, 'palette'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await expect(page.locator('.dlg')).toContainText('Curves'); await shot(page, 'curves'); await page.keyboard.press('Escape'); await expect(page.locator('.dlg')).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter', exact: true }).click(); await page.locator('.hassub', { hasText: 'Stylize' }).hover(); await shot(page, 'menu'); await page.getByRole('menuitem', { name: /Vignette/ }).click(); await page.getByRole('button', { name: 'OK' }).click(); expect(await page.evaluate(() => window.photocopy.app.doc.history.length)).toBe(2);
  await page.getByRole('button', { name: 'New layer' }).click(); await expect(page.locator('.ly')).toHaveCount(2); await page.locator('.ly').first().locator('.nm').dblclick(); await page.keyboard.type('Retouch'); await page.keyboard.press('Enter'); await expect(page.locator('.ly').first()).toContainText('Retouch');
  await page.locator('.ly').first().dragTo(page.locator('.ly').nth(1), { targetPosition: { x: 100, y: 36 } }); await expect(page.locator('.ly').first()).toContainText('Background'); await page.getByRole('button', { name: 'Hide Background' }).click(); expect((await px(page, 10, 10))[3]).toBe(0); await page.keyboard.press('Control+z'); expect((await px(page, 10, 10))[3]).toBe(255); void click;
});
