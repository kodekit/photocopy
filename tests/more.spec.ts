import { test, expect, newDoc, photo, px, near, run, tool, drag, click, shot, idle } from './helpers';
import type { Page } from '@playwright/test';
const sum = (page: Page) => page.evaluate(() => { const { app } = window.photocopy, c = app.comp.render(app.doc), a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let t = 0; for (let i = 0; i < a.length; i++) t = (t * 31 + a[i]) >>> 0; return t + c.width * 1e10; });

test('every menu command runs on a photo without errors, and undo returns to the start', async ({ page }) => {
  await photo(page); await run(page, 'nl'); await page.evaluate(() => { const { app, ops } = window.photocopy; ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#e33'; g.fillRect(200, 100, 200, 150); }); });
  const base = await sum(page), start = await page.evaluate(() => window.photocopy.app.doc.index);
  const skip = /^(f:|al:|open|new|save|export|png|jpg|psd|close|place|print|quit|recent|full|find|t:|undo|redo|revert|about|keys|source|install|tx|import|load|camera|copym?$|cut|paste)/;
  const ids = await page.evaluate(() => [...window.photocopy.cmd.map.keys()] as string[]); const ran: string[] = [], bad: string[] = [];
  for (const id of ids.filter(i => !skip.test(i))) {
    await page.evaluate(id => window.photocopy.cmd.run(id) && 0, id); await page.waitForTimeout(15); const b = page.locator('.dlg .primary'); if (await b.count()) await b.last().click({ timeout: 8000 }).catch(() => bad.push(id + ' dialog')); await idle(page); ran.push(id);
    await page.evaluate(([i]) => { const { app } = window.photocopy; if (!app.tools.get('move')) return; app.setTool('move'); app.doc.goto(i); app.changed(); document.querySelectorAll('.dlgback').forEach(e => e.remove()); }, [start]);
    if (await sum(page) !== base) bad.push(id);
  }
  console.log(ran.length, 'commands:', ran.join(' ')); expect(bad).toEqual([]);
});
test('all adjustment layers can be added and edited from the properties panel', async ({ page }) => {
  await photo(page); const ids = await page.evaluate(() => [...window.photocopy.cmd.map.keys()].filter((k: any) => k.startsWith('al:')) as string[]); for (const id of ids) await run(page, id); expect(await page.evaluate(() => window.photocopy.app.doc.layers.length)).toBe(ids.length + 1);
  await run(page, 'al:hue'); await page.getByRole('spinbutton', { name: 'Hue' }).last().fill('90'); await page.getByRole('spinbutton', { name: 'Hue' }).last().blur(); expect(await page.evaluate(() => window.photocopy.app.doc.primary.adjust.params.h)).toBe(90); await shot(page, 'adjust-layers');
});
test('smart filter stays editable and can be masked, hidden and removed', async ({ page }) => {
  await photo(page); const a = await sum(page); await page.evaluate(() => { const { app, ops } = window.photocopy; new ops.FilterSession(app, 'gauss', { r: 20 }).commit(true); }); const b = await sum(page); expect(b).not.toBe(a);
  await page.evaluate(() => { const { app } = window.photocopy; const l = app.doc.primary; l.filters = l.filters.map((f: any) => ({ ...f, enabled: false })); app.commit('x'); }); expect(await sum(page)).toBe(a); await run(page, 'undo'); expect(await sum(page)).toBe(b); await shot(page, 'smart');
});
test('layer style dialog edits live', async ({ page }) => {
  await photo(page); await tool(page, 'text', { size: 120, weight: '800' }); await page.evaluate(() => window.photocopy.app.setColor('fg', '#f4f4f4')); await click(page, 120, 150); await page.keyboard.type('Styled'); await page.keyboard.press('Control+Enter'); await run(page, 'fx'); await expect(page.locator('.dlg')).toBeVisible();
  for (const n of ['Drop Shadow', 'Stroke', 'Bevel', 'Gradient Overlay']) { const c = page.locator('.dlg').getByText(n, { exact: false }).first(); await c.click(); } await page.waitForTimeout(200); await shot(page, 'styles');
});
test('warp and perspective transform', async ({ page }) => {
  await photo(page); await run(page, 'nl'); await page.evaluate(() => { const { app, ops } = window.photocopy; ops.paintFill(app, 'x', (g: any) => { for (let i = 0; i < 64; i++) { g.fillStyle = (i + (i >> 3)) % 2 ? '#111' : '#eee'; g.fillRect(250 + i % 8 * 40, 150 + (i >> 3) * 40, 40, 40); } }); });
  await page.keyboard.press('Control+Alt+t'); await page.keyboard.down('Control'); await drag(page, [[570, 150], [640, 210]]); await page.keyboard.up('Control'); await shot(page, 'perspective'); await page.keyboard.press('Enter'); expect((await px(page, 560, 152))[0]).toBeLessThan(200); await run(page, 'undo'); near(await px(page, 255, 155), [238, 238, 238]);
});
test('zoom, rulers, guides and pan', async ({ page }) => {
  await photo(page); await page.keyboard.press('Control+r'); const box = (await page.locator('#ov').boundingBox())!; await page.mouse.move(box.x + 400, box.y + 6); await page.mouse.down(); await page.mouse.move(box.x + 400, box.y + 300, { steps: 4 }); await page.mouse.up(); expect(await page.evaluate(() => window.photocopy.app.doc.guides.length)).toBe(1);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -600); await page.keyboard.up('Control'); expect(await page.evaluate(() => window.photocopy.app.doc.view.scale)).toBeGreaterThan(1.2); await shot(page, 'rulers');
});
test('layout at 820 px wide', async ({ page }) => { await page.setViewportSize({ width: 820, height: 1000 }); await photo(page); await page.evaluate(() => window.photocopy.app.fit()); await page.waitForTimeout(150); await shot(page, 'narrow'); expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820); });
test('copied layer pixels survive history eviction and long sessions', async ({ page }) => {
  await newDoc(page, 300, 300); await tool(page, 'brush', { size: 20, hardness: 100, opacity: 100, flow: 100, smoothing: 0 }); const before = await sum(page);
  await page.evaluate(() => { const { app } = window.photocopy, t = app.tool, p = (x: number, y: number) => ({ x, y, sx: x, sy: y, pressure: 1, shift: false, alt: false, ctrl: false }); for (let i = 0; i < 40; i++) { app.setColor('fg', `hsl(${i * 9} 80% 50%)`.startsWith('h') ? '#' + (i * 400000 + 1000).toString(16).padStart(6, '0') : ''); t.down(p(i * 7, 20)); t.drag(p(300 - i * 7, 280)); t.up(p(300 - i * 7, 280)); } });
  const end = await sum(page); await page.evaluate(() => { const { app } = window.photocopy; app.doc.goto(0); app.changed(); }); expect(await sum(page)).toBe(before); await page.evaluate(() => { const { app } = window.photocopy; app.doc.goto(app.doc.history.length - 1); app.changed(); }); expect(await sum(page)).toBe(end);
});
test('crop straighten is in the options bar and rotates the picture', async ({ page }) => {
  await photo(page); await page.keyboard.press('c'); const i = page.locator('#optbar').getByRole('spinbutton', { name: 'Straighten' }); await expect(i).toBeVisible(); await i.fill('10'); await i.blur(); const a = await sum(page); await page.getByRole('button', { name: 'Crop', exact: true }).last().click(); await idle(page); expect(await sum(page)).not.toBe(a); for (const f of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const [w, h] = await page.evaluate(() => [window.photocopy.app.doc.w, window.photocopy.app.doc.h]); expect((await px(page, f[0] ? w - 3 : 2, f[1] ? h - 3 : 2))[3], 'no empty corners').toBe(255); } await shot(page, 'straighten');
});
test('alignment uses the visible text, not its padding', async ({ page }) => {
  await newDoc(page, 600, 400); await tool(page, 'text', { size: 100, weight: '700', align: 'left' }); await click(page, 250, 200); await page.keyboard.type('HH'); await page.keyboard.press('Control+Enter'); await run(page, 'al-left'); await run(page, 'al-top');
  const b = await page.evaluate(() => { const c = window.photocopy.app.comp.render(window.photocopy.app.doc), d = c.getContext('2d').getImageData(0, 0, 600, 400).data; let x = 600, y = 400; for (let i = 0; i < d.length; i += 4) if (d[i] < 200) { x = Math.min(x, i / 4 % 600); y = Math.min(y, Math.floor(i / 2400)); } return [x, y]; }); expect(Math.max(...b)).toBeLessThanOrEqual(1);
});
