import { test, expect, newDoc, photo, px, near, run, shot } from './helpers';

// Reference formulas written independently of the GLSL.
const B: Record<string, (b: number, s: number) => number> = {
  normal: (_, s) => s, darken: Math.min, lighten: Math.max, multiply: (b, s) => b * s, screen: (b, s) => 1 - (1 - b) * (1 - s), 'linear burn': (b, s) => Math.max(0, b + s - 1), 'linear dodge': (b, s) => Math.min(1, b + s),
  'color burn': (b, s) => b >= 1 ? 1 : s <= 0 ? 0 : Math.max(0, 1 - (1 - b) / s), 'color dodge': (b, s) => b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s)), overlay: (b, s) => b <= .5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s), 'hard light': (b, s) => s <= .5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s),
  difference: (b, s) => Math.abs(b - s), exclusion: (b, s) => b + s - 2 * b * s, subtract: (b, s) => Math.max(0, b - s), divide: (b, s) => s ? Math.min(1, b / s) : b ? 1 : 0, 'linear light': (b, s) => Math.min(1, Math.max(0, b + 2 * s - 1)),
  'soft light': (b, s) => s <= .5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * ((b <= .25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b),
};
test('blend modes match reference math, including partial alpha on both sides', async ({ page }) => {
  await newDoc(page, 8, 8, null);
  const cb = [200, 90, 30], cs = [70, 150, 220], ab = .6, as = .5;
  const got = await page.evaluate(([cb, cs, modes]) => {
    const { app, ops } = window.photocopy, d = app.doc; ops.fillColor(app, `rgba(${cb},0.6)`); ops.addLayer(app); ops.fillColor(app, `rgb(${cs})`); d.primary.opacity = .5;
    return (modes as string[]).map(m => { d.primary.blend = m; return Array.from(app.comp.pixel(d, 4, 4)) as number[]; });
  }, [cb, cs, Object.keys(B)] as const);
  Object.entries(B).forEach(([m, f], i) => {
    const a = as + ab * (1 - as), want = cb.map((b, k) => { const s = cs[k] / 255, q = b / 255; return 255 * ((1 - as) * ab * q + as * (1 - ab) * s + as * ab * f(q, s)) / a; });
    got[i].slice(0, 3).forEach((v, k) => expect(Math.abs(v - want[k]), `${m} ${got[i]} want ${want}`).toBeLessThanOrEqual(3)); expect(Math.abs(got[i][3] - a * 255)).toBeLessThanOrEqual(2);
  });
});
test('clipping masks, groups, layer masks and adjustment layers composite correctly', async ({ page }) => {
  await newDoc(page, 100, 100);
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.addLayer(app); app.doc.sel = null; ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#00f'; g.fillRect(0, 0, 50, 100); }); ops.addLayer(app); ops.fillColor(app, '#f00'); app.doc.primary.clip = true; app.commit('clip'); });
  near(await px(page, 20, 50), [255, 0, 0, 255]); near(await px(page, 80, 50), [255, 255, 255, 255]);
  await page.evaluate(() => { const { app, ops } = window.photocopy, d = app.doc; d.active = d.layers.slice(1).map((l: any) => l.id); ops.addGroup(app, true); d.primary.opacity = .5; app.commit('o'); });
  near(await px(page, 20, 50), [255, 128, 128, 255]);
  await run(page, 'al:invert'); near(await px(page, 20, 50), [128, 255, 255, 255]); near(await px(page, 80, 50), [128, 128, 128, 255]); // added inside the 50% group: cyan and black at half strength
});
test('layer styles render where expected', async ({ page }) => {
  await newDoc(page, 200, 200);
  await page.evaluate(() => { const { app, ops } = window.photocopy; ops.addLayer(app); ops.paintFill(app, 'x', (g: any) => { g.fillStyle = '#0a0'; g.fillRect(60, 60, 80, 80); }); app.doc.primary.fx = { stroke: { on: true, size: 6, pos: 'outside', color: '#ff0000', opacity: 100 }, dropShadow: { on: true, blend: 'normal', color: '#0000ff', opacity: 100, angle: 135, dist: 30, size: 0, spread: 0 } }; app.commit('fx'); });
  near(await px(page, 100, 100), [0, 170, 0]); near(await px(page, 57, 100), [255, 0, 0]); near(await px(page, 52, 100), [255, 255, 255]);
  near(await px(page, 155, 155), [0, 0, 255]); near(await px(page, 170, 170), [255, 255, 255]);
});
test('every filter and adjustment runs, and defaults of corrective ones are neutral', async ({ page }) => {
  await photo(page);
  const r = await page.evaluate(async () => {
    const { app, cmd } = window.photocopy, d = app.doc, sum = () => { const c = app.comp.render(d, undefined, .25), a = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let t = 0; for (const v of a) t = (t * 31 + v) >>> 0; return t; };
    const base = sum(), same: string[] = []; for (const id of [...cmd.map.keys()].filter((k: string) => k.startsWith('f:'))) { await cmd.run(id); (document.querySelector('.dlg .primary') as HTMLElement | null)?.click(); await new Promise(r => setTimeout(r, 2)); if (sum() === base) same.push(id.slice(2)); d.goto(0); app.changed(); } return same;
  });
  expect(r.sort()).toEqual(['adj:balance', 'adj:brightness', 'adj:chmix', 'adj:curves', 'adj:exposure', 'adj:hue', 'adj:levels', 'adj:lookup', 'adj:mixer', 'adj:shadows', 'adj:temperature', 'adj:vibrance', 'chromakey', 'develop', 'lenscorr']);
});
test('documents larger than one render tile have no seams', async ({ page }) => {
  await newDoc(page, 5000, 3000, '#3366cc');
  const n = await page.evaluate(() => { const { app } = window.photocopy, c = app.comp.render(app.doc), a = new Uint32Array(c.getContext('2d').getImageData(0, 0, 5000, 3000).data.buffer); let n = 0; for (const v of a) if (v !== a[0]) n++; return [n, c.width, c.height]; }); expect(n).toEqual([0, 5000, 3000]);
});
test('screenshots: develop dialog and layer style', async ({ page }) => {
  await photo(page); await page.evaluate(() => { window.photocopy.app.fit(); void window.photocopy.cmd.run('f:develop'); }); await page.waitForTimeout(200);
  await page.getByLabel('Contrast').last().fill('60'); await page.getByLabel('Contrast').last().blur(); await page.waitForTimeout(300); await shot(page, 'develop'); await page.getByRole('button', { name: 'Cancel' }).click();
});
