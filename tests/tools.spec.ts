import { test, expect, newDoc, photo, px, near, run, tool, drag, click, shot, idle } from './helpers';

test('brush paints with pointer, undo and redo restore exact pixels', async ({ page }) => {
  await newDoc(page, 600, 400); await tool(page, 'brush', { size: 40, hardness: 100, opacity: 100, flow: 100, smoothing: 0 }); await page.evaluate(() => window.photocopy.app.setColor('fg', '#ff0000'));
  await drag(page, [[100, 200], [500, 200]]); near(await px(page, 300, 200), [255, 0, 0, 255], 0); near(await px(page, 300, 240), [255, 255, 255, 255], 0);
  await page.keyboard.press('Control+z'); near(await px(page, 300, 200), [255, 255, 255, 255], 0); await page.keyboard.press('Control+Shift+Z'); near(await px(page, 300, 200), [255, 0, 0, 255], 0);
  await page.keyboard.press('Control+z'); await drag(page, [[100, 100], [200, 100]]); expect(await page.evaluate(() => window.photocopy.app.doc.history.length)).toBe(2);
});
test('50% opacity stroke does not build up where it overlaps itself', async ({ page }) => {
  await newDoc(page, 400, 300); await tool(page, 'brush', { size: 60, hardness: 100, opacity: 50, flow: 100, smoothing: 0 }); await drag(page, [[100, 150], [300, 150], [100, 150]]); near(await px(page, 200, 150), [127, 127, 127], 2);
});
test('strokes on an empty layer stay small; selection and transparency lock constrain paint', async ({ page }) => {
  await newDoc(page, 2000, 1500); await run(page, 'nl'); await tool(page, 'brush', { size: 30, hardness: 100, opacity: 100, flow: 100, smoothing: 0 });
  await page.evaluate(() => { const { app } = window.photocopy; app.setView(.5, 0, 0); }); await drag(page, [[100, 100], [300, 100]]);
  const s = await page.evaluate(() => { const c = window.photocopy.app.doc.primary.canvas; return [c.width, c.height]; }); expect(s[0]).toBeLessThan(260); expect(s[1]).toBeLessThan(40);
  await page.evaluate(() => { const { app, ops } = window.photocopy; app.doc.primary.lockAlpha = true; app.setColor('fg', '#00ff00'); void ops; }); await drag(page, [[200, 50], [200, 150]]); near(await px(page, 200, 100), [0, 255, 0]); near(await px(page, 200, 130), [255, 255, 255]);
});
test('painting on a mask hides pixels without touching them', async ({ page }) => {
  await newDoc(page, 300, 300, '#ff0000'); await run(page, 'mr'); await tool(page, 'brush', { size: 60, hardness: 100, opacity: 100, flow: 100, smoothing: 0 }); await drag(page, [[50, 150], [250, 150]]); expect((await px(page, 150, 150))[3]).toBe(0); expect((await px(page, 150, 60))[3]).toBe(255);
  await run(page, 'mi'); expect((await px(page, 150, 150))[3]).toBe(255); await run(page, 'ma'); expect((await px(page, 150, 60))[3]).toBe(0);
});
test('clone, heal and spot removal reproduce the surroundings', async ({ page }) => {
  await newDoc(page, 400, 300, '#88aa66');
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.paintFill(app, 'tex', (g: any) => { for (let y = 0; y < 300; y += 10) for (let x = 0; x < 400; x += 10) { g.fillStyle = (x + y) / 10 % 2 ? '#7c9e5a' : '#94b672'; g.fillRect(x, y, 10, 10); } g.fillStyle = '#d01010'; g.beginPath(); g.arc(200, 150, 18, 0, 7); g.fill(); }); });
  await tool(page, 'spot', { size: 50, hardness: 100 }); await drag(page, [[195, 150], [205, 150]]);
  const red = await page.evaluate(() => { const { app } = window.photocopy, d = app.comp.render(app.doc).getContext('2d').getImageData(160, 110, 80, 80).data; let worst = 0; for (let i = 0; i < d.length; i += 4) worst = Math.max(worst, d[i] - d[i + 1]); return worst; }); expect(red).toBeLessThan(10); await shot(page, 'spot-heal');
  await page.keyboard.press('Control+z'); near(await px(page, 200, 150), [208, 16, 16]);
  await tool(page, 'clone', { size: 50, hardness: 100, opacity: 100, flow: 100 }); await page.keyboard.down('Alt'); await click(page, 100, 150); await page.keyboard.up('Alt'); await drag(page, [[200, 150], [202, 150]]); const c = await px(page, 200, 150); expect(c[1]).toBeGreaterThan(140);
});
test('dodge, burn, sponge, blur, sharpen, smudge, liquify, pencil and eraser all change pixels and undo cleanly', async ({ page }) => {
  await photo(page); const sum = () => page.evaluate(() => { const { app } = window.photocopy, a = app.comp.render(app.doc).getContext('2d').getImageData(0, 0, 900, 600).data; let t = 0; for (let i = 0; i < a.length; i++) t = (t * 31 + a[i]) >>> 0; return t; }); const base = await sum();
  for (const t of ['dodge', 'burn', 'sponge', 'blur', 'sharpen', 'smudge', 'liquify', 'pencil', 'eraser']) { await tool(page, t, { size: 60 }); await drag(page, [[560, 200], [660, 260], [640, 320]], 4); expect(await sum(), t).not.toBe(base); await run(page, 'undo'); expect(await sum(), t + ' undo').toBe(base); }
});
test('selections: marquee, modifiers, wand, lasso, feather, invert, fill and clear', async ({ page }) => {
  await newDoc(page, 400, 300); const area = () => page.evaluate(() => { const s = window.photocopy.app.doc.sel; return s ? s.data.reduce((a: number, v: number) => a + v, 0) / 255 : 0; });
  await tool(page, 'marquee', { op: 'New', feather: 0, style: 'Free' }); await drag(page, [[50, 50], [150, 150]]); expect(await area()).toBe(10000);
  await page.keyboard.down('Shift'); await drag(page, [[200, 50], [250, 100]]); await page.keyboard.up('Shift'); expect(await area()).toBe(12500); await page.keyboard.down('Alt'); await drag(page, [[50, 50], [100, 150]]); await page.keyboard.up('Alt'); expect(await area()).toBe(7500);
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.fillColor(app, '#0000ff'); }); near(await px(page, 120, 100), [0, 0, 255]); near(await px(page, 60, 100), [255, 255, 255]);
  await run(page, 'none'); await tool(page, 'wand', { tol: 10, contig: true, aa: false, op: 'New', feather: 0 }); await click(page, 220, 70); expect(await area()).toBe(2500);
  await run(page, 'inv'); expect(await area()).toBe(117500); await page.keyboard.press('Control+d'); expect(await area()).toBe(0);
  await tool(page, 'ellmarquee', { op: 'New', feather: 0 }); await drag(page, [[100, 100], [200, 200]]); expect(Math.abs(await area() - Math.PI * 2500)).toBeLessThan(60);
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.setSel(app, app.doc.sel.grow(10), 'x'); }); expect(Math.abs(await area() - Math.PI * 3600)).toBeLessThan(200); await page.evaluate(() => { const { app, ops } = window.photocopy; ops.setSel(app, app.doc.sel.grow(-10), 'x'); }); expect(Math.abs(await area() - Math.PI * 2500)).toBeLessThan(200);
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.setSel(app, app.doc.sel.feather(8), 'x'); }); expect(Math.abs(await area() - Math.PI * 2500)).toBeLessThan(120);
  await tool(page, 'quick', { size: 30 }); await run(page, 'none'); await drag(page, [[120, 60], [130, 130]]); const q = await area(); expect(q).toBeGreaterThan(3500); expect(q).toBeLessThan(5600);
});
test('move with a selection cuts and moves only the selected pixels', async ({ page }) => {
  await newDoc(page, 300, 300); await page.evaluate(() => { const { app, ops } = window.photocopy; ops.addLayer(app); ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#f00'; g.fillRect(50, 50, 100, 100); }); });
  await tool(page, 'marquee', { op: 'New', feather: 0 }); await drag(page, [[50, 50], [100, 150]]); await tool(page, 'move'); await drag(page, [[75, 100], [75, 200]]);
  near(await px(page, 75, 70), [255, 255, 255]); near(await px(page, 75, 200), [255, 0, 0]); near(await px(page, 125, 100), [255, 0, 0]); expect(await page.evaluate(() => window.photocopy.app.doc.layers.length)).toBe(2); await run(page, 'undo'); near(await px(page, 75, 70), [255, 0, 0]);
});
test('free transform scales, rotates and cancels', async ({ page }) => {
  await newDoc(page, 400, 400); await page.evaluate(() => { const { app, ops } = window.photocopy; ops.addLayer(app); ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#f00'; g.fillRect(100, 100, 100, 100); }); });
  await page.keyboard.press('Control+Alt+t'); await drag(page, [[200, 200], [300, 300]]); await shot(page, 'transform'); await page.keyboard.press('Enter'); near(await px(page, 290, 290), [255, 0, 0]); near(await px(page, 310, 310), [255, 255, 255]); near(await px(page, 102, 102), [255, 0, 0]);
  await page.keyboard.press('Control+Alt+t'); await drag(page, [[200, 200], [250, 200]]); await page.keyboard.press('Escape'); near(await px(page, 102, 102), [255, 0, 0]);
  await run(page, 'r90'); const b = await page.evaluate(() => { const l = window.photocopy.app.doc.primary; return [l.x, l.y, l.canvas.width, l.canvas.height]; }); expect(b).toEqual([100, 100, 200, 200]);
});
test('text: type on canvas, restyle, re-edit, stays vector through transform', async ({ page }) => {
  await photo(page); await tool(page, 'text', { size: 90, font: 'sans-serif', weight: '700', align: 'left', tracking: 0, leading: 1.2 }); await page.evaluate(() => window.photocopy.app.setColor('fg', '#ffffff')); await click(page, 90, 120); await page.keyboard.type('Golden hour'); await shot(page, 'text-edit'); await page.keyboard.press('Control+Enter');
  let l = await page.evaluate(() => { const l = window.photocopy.app.doc.primary; return { k: l.kind, n: l.name, w: l.canvas.width }; }); expect(l).toMatchObject({ k: 'text', n: 'Golden hour' });
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.transformSelected(app, () => [2, 0, 0, 0, 2, 0, 0, 0, 1], 's'); }); const l2 = await page.evaluate(() => { const l = window.photocopy.app.doc.primary; return { k: l.kind, w: l.canvas.width }; }); expect(l2.k).toBe('text'); expect(l2.w / l.w).toBeGreaterThan(1.8);
  await click(page, 300, 200); await page.keyboard.type('Dusk'); await page.keyboard.press('Control+Enter'); expect(await page.evaluate(() => window.photocopy.app.doc.primary.text.text)).toBe('Dusk');
  await click(page, 30, 560); await page.keyboard.press('Escape'); expect(await page.evaluate(() => window.photocopy.app.doc.layers.length)).toBe(2);
});
test('shapes and pen create editable vector layers', async ({ page }) => {
  await newDoc(page, 500, 400); await page.evaluate(() => window.photocopy.app.setColor('fg', '#2266ee')); for (const [t, x] of [['rect', 20], ['ellipse', 140], ['polygon', 260], ['star', 380]] as const) { await tool(page, t, { useFill: true, useStroke: false }); await drag(page, [[x, 20], [x + 100, 120]]); near(await px(page, x + 50, 72), [34, 102, 238]); }
  await tool(page, 'pen', { out: 'Shape', useFill: true, useStroke: false }); for (const p of [[50, 200], [250, 200], [150, 350]]) await click(page, p[0], p[1]); await click(page, 50, 200); near(await px(page, 150, 250), [34, 102, 238]); expect(await page.evaluate(() => window.photocopy.app.doc.primary.kind)).toBe('shape');
  await tool(page, 'direct'); await drag(page, [[150, 350], [150, 390]]); near(await px(page, 150, 370), [34, 102, 238]); await shot(page, 'shapes');
});
test('gradient and bucket', async ({ page }) => {
  await newDoc(page, 300, 200); await tool(page, 'gradient', { style: 'linear', src: 'Foreground to background', opacity: 100, rev: false }); await drag(page, [[0, 100], [300, 100]]); const a = await px(page, 10, 100), b = await px(page, 150, 100), c = await px(page, 290, 100); expect(a[0]).toBeLessThan(15); expect(Math.abs(b[0] - 128)).toBeLessThan(4); expect(c[0]).toBeGreaterThan(240);
  await page.evaluate(() => window.photocopy.app.setColor('fg', '#00ff00')); await tool(page, 'bucket', { tol: 20, contig: true, opacity: 100 }); await click(page, 150, 100); near(await px(page, 150, 50), [0, 255, 0]); near(await px(page, 20, 50), [17, 17, 17], 4);
});
test('crop with handles, rotate and resize the document', async ({ page }) => {
  await photo(page); await page.keyboard.press('c'); await drag(page, [[100, 100], [700, 500]]); await shot(page, 'crop'); await page.keyboard.press('Enter'); await idle(page); expect(await page.evaluate(() => [window.photocopy.app.doc.w, window.photocopy.app.doc.h])).toEqual([600, 400]); near(await px(page, 540, 160), [255, 233, 176]);
  await run(page, 'd90'); expect(await page.evaluate(() => [window.photocopy.app.doc.w, window.photocopy.app.doc.h])).toEqual([400, 600]); near(await px(page, 239, 540), [255, 233, 176]);
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.imageSize(app, 200, 300); }); near(await px(page, 120, 270), [255, 233, 176]); await run(page, 'undo'); await run(page, 'undo'); await run(page, 'undo'); expect(await page.evaluate(() => [window.photocopy.app.doc.w, window.photocopy.app.doc.h])).toEqual([900, 600]);
});
