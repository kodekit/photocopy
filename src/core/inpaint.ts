/**
 * Content-aware fill: multi-scale PatchMatch with voting (after Barnes et al. 2009 and Wexler et al. 2007).
 * Pure typed-array code so it runs in a worker. Mutates and returns `px`. `mask` is non-zero where pixels must be synthesised.
 */
export function inpaint(px: Uint8ClampedArray, w: number, h: number, mask: Uint8Array, seed = 1): Uint8ClampedArray {
  const P = 3;
  let s = seed >>> 0 || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  interface Lv { w: number; h: number; c: Float32Array; m: Uint8Array; bad: Uint8Array }
  const base: Lv = { w, h, c: new Float32Array(w * h * 3), m: new Uint8Array(w * h), bad: new Uint8Array(w * h) };
  let holes = 0;
  for (let i = 0; i < w * h; i++) {
    base.c[i * 3] = px[i * 4]; base.c[i * 3 + 1] = px[i * 4 + 1]; base.c[i * 3 + 2] = px[i * 4 + 2];
    if (mask[i]) { base.m[i] = base.bad[i] = 1; holes++; }
    // Transparent pixels are not usable as a source, but are left untouched.
    else if (px[i * 4 + 3] < 250) base.bad[i] = 1;
  }
  if (!holes || holes === w * h) return px;
  const lv: Lv[] = [base];
  const thick = () => { const L = lv[lv.length - 1]; let run = 0, best = 0; for (let y = 0; y < L.h; y += 2) { run = 0; for (let x = 0; x < L.w; x++) { run = L.m[y * L.w + x] ? run + 1 : 0; if (run > best) best = run; } } return best; };
  while (thick() > 4 && Math.min(lv[lv.length - 1].w, lv[lv.length - 1].h) > 28) {
    const a = lv[lv.length - 1], W = a.w >> 1, H = a.h >> 1, b: Lv = { w: W, h: H, c: new Float32Array(W * H * 3), m: new Uint8Array(W * H), bad: new Uint8Array(W * H) };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = y * W + x; let n = 0, r = 0, g = 0, bl = 0, hole = 0, bad = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const q = (y * 2 + j) * a.w + x * 2 + i;
        if (a.m[q]) hole = 1;
        if (a.bad[q]) { bad = 1; continue; }
        n++; r += a.c[q * 3]; g += a.c[q * 3 + 1]; bl += a.c[q * 3 + 2];
      }
      b.m[o] = hole; b.bad[o] = bad;
      if (n) { b.c[o * 3] = r / n; b.c[o * 3 + 1] = g / n; b.c[o * 3 + 2] = bl / n; }
    }
    lv.push(b);
  }

  // Initial guess on the coarsest level: peel the hole from its border inwards.
  {
    const L = lv[lv.length - 1], todo = new Uint8Array(L.m);
    for (let left = true; left;) {
      left = false;
      const snap = new Uint8Array(todo); let any = false;
      for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
        const o = y * L.w + x; if (!snap[o]) continue;
        let n = 0, r = 0, g = 0, b = 0;
        for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
          const X = x + i, Y = y + j, q = Y * L.w + X;
          if (X < 0 || Y < 0 || X >= L.w || Y >= L.h || snap[q] || (L.bad[q] && !L.m[q])) continue;
          n++; r += L.c[q * 3]; g += L.c[q * 3 + 1]; b += L.c[q * 3 + 2];
        }
        if (n) { L.c[o * 3] = r / n; L.c[o * 3 + 1] = g / n; L.c[o * 3 + 2] = b / n; todo[o] = 0; any = true; } else left = true;
      }
      if (!any) break;
    }
  }

  let prev: { nn: Int32Array; w: number; h: number } | null = null;
  for (let k = lv.length - 1; k >= 0; k--) {
    const L = lv[k], { w: W, h: H, c, m, bad } = L, N = W * H;
    // Patch centers whose whole window is known, via an integral image of bad pixels.
    const I = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) for (let x = 0, r = 0; x < W; x++) { r += bad[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + r; }
    const okAt = new Uint8Array(N), list: number[] = [];
    for (let y = P; y < H - P; y++) for (let x = P; x < W - P; x++) {
      const a = (y - P) * (W + 1), b = (y + P + 1) * (W + 1);
      if (I[b + x + P + 1] - I[a + x + P + 1] - I[b + x - P] + I[a + x - P] === 0) { okAt[y * W + x] = 1; list.push(y * W + x); }
    }
    if (!list.length) { if (k) continue; break; }
    // Targets: every pixel whose patch touches the hole.
    const M = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) for (let x = 0, r = 0; x < W; x++) { r += m[y * W + x]; M[(y + 1) * (W + 1) + x + 1] = M[y * (W + 1) + x + 1] + r; }
    const T: number[] = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - P), x1 = Math.min(W, x + P + 1), a = Math.max(0, y - P) * (W + 1), b = Math.min(H, y + P + 1) * (W + 1);
      if (M[b + x1] - M[a + x1] - M[b + x0] + M[a + x0] > 0) T.push(y * W + x);
    }
    const nn = new Int32Array(N).fill(-1), cost = new Float32Array(N).fill(Infinity);
    for (const t of T) {
      let q = -1;
      if (prev) {
        const x = t % W, y = (t / W) | 0, px2 = Math.min(prev.w - 1, x >> 1), py = Math.min(prev.h - 1, y >> 1), v = prev.nn[py * prev.w + px2];
        if (v >= 0) { const sx = Math.min(W - 1, (v % prev.w) * 2 + (x & 1)), sy = Math.min(H - 1, ((v / prev.w) | 0) * 2 + (y & 1)); q = sy * W + sx; }
      }
      nn[t] = q >= 0 && okAt[q] ? q : list[(rnd() * list.length) | 0];
    }
    const vote = () => {
      const acc = new Float32Array(N * 4);
      for (const t of T) {
        const q = nn[t]; if (q < 0) continue;
        const tx = t % W, ty = (t / W) | 0, wt = 1 / (1 + cost[t] * .002 / 49);
        for (let j = -P; j <= P; j++) {
          const Y = ty + j; if (Y < 0 || Y >= H) continue;
          for (let i = -P; i <= P; i++) {
            const X = tx + i; if (X < 0 || X >= W) continue;
            const o = Y * W + X; if (!m[o]) continue;
            const f = (q + j * W + i) * 3, g = wt * (i || j ? 1 / (1 + i * i + j * j) : 2);
            acc[o * 4] += c[f] * g; acc[o * 4 + 1] += c[f + 1] * g; acc[o * 4 + 2] += c[f + 2] * g; acc[o * 4 + 3] += g;
          }
        }
      }
      for (let o = 0; o < N; o++) { const g = acc[o * 4 + 3]; if (m[o] && g) { c[o * 3] = acc[o * 4] / g; c[o * 3 + 1] = acc[o * 4 + 1] / g; c[o * 3 + 2] = acc[o * 4 + 2] / g; } }
    };
    const D = (t: number, q: number, lim: number) => {
      const tx = t % W, ty = (t / W) | 0; let d = 0, n = 0;
      for (let j = -P; j <= P; j++) {
        const Y = ty + j; if (Y < 0 || Y >= H) continue;
        for (let i = -P; i <= P; i++) {
          const X = tx + i; if (X < 0 || X >= W) continue;
          const a = (Y * W + X) * 3, b = (q + j * W + i) * 3, r = c[a] - c[b], g = c[a + 1] - c[b + 1], l = c[a + 2] - c[b + 2];
          d += r * r + g * g + l * l; n++;
        }
        if (d > lim) return Infinity;
      }
      return d * 49 / n;
    };
    // Carry the coarse solution up before refining.
    if (prev) { cost.fill(0); vote(); }
    const iters = T.length > 60000 ? 1 : k === lv.length - 1 ? 8 : T.length > 15000 ? 2 : 4;
    for (let it = 0; it < iters; it++) {
      for (const t of T) cost[t] = D(t, nn[t], Infinity);
      for (let pass = 0; pass < 2; pass++) {
        const fwd = !(pass & 1), dir = fwd ? -1 : 1;
        for (let z = 0; z < T.length; z++) {
          const t = T[fwd ? z : T.length - 1 - z], tx = t % W, ty = (t / W) | 0;
          let best = nn[t], bc = cost[t];
          const tryQ = (q: number) => { if (q >= 0 && q < N && okAt[q] && q !== best) { const d = D(t, q, bc); if (d < bc) { bc = d; best = q; } } };
          if (tx + dir >= 0 && tx + dir < W && nn[t + dir] >= 0) tryQ(nn[t + dir] - dir);
          if (ty + dir >= 0 && ty + dir < H && nn[t + dir * W] >= 0) tryQ(nn[t + dir * W] - dir * W);
          const bx = best % W, by = (best / W) | 0;
          for (let r = Math.max(W, H); r >= 1; r *= .5) {
            const X = Math.round(bx + (rnd() * 2 - 1) * r), Y = Math.round(by + (rnd() * 2 - 1) * r);
            if (X >= 0 && Y >= 0 && X < W && Y < H) tryQ(Y * W + X);
          }
          nn[t] = best; cost[t] = bc;
        }
      }
      vote();
    }
    prev = { nn, w: W, h: H };
  }
  for (let i = 0; i < w * h; i++) if (mask[i]) { px[i * 4] = base.c[i * 3]; px[i * 4 + 1] = base.c[i * 3 + 1]; px[i * 4 + 2] = base.c[i * 3 + 2]; px[i * 4 + 3] = 255; }
  return px;
}

/**
 * Seamless clone: `src` replaces `dst` where mask is set; the color difference along the border is spread
 * smoothly across the interior (Laplace membrane), solved coarse to fine.
 */
export function healBlend(dst: Uint8ClampedArray, src: Uint8ClampedArray, w: number, h: number, mask: Uint8Array) {
  const solve = (d: Float32Array, m: Uint8Array, W: number, H: number) => {
    if (Math.min(W, H) > 8) {
      const w2 = (W + 1) >> 1, h2 = (H + 1) >> 1, d2 = new Float32Array(w2 * h2), m2 = new Uint8Array(w2 * h2);
      for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
        let n = 0, s = 0;
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const X = x * 2 + i, Y = y * 2 + j; if (X < W && Y < H && !m[Y * W + X]) { n++; s += d[Y * W + X]; } }
        if (n) d2[y * w2 + x] = s / n; else m2[y * w2 + x] = 1;
      }
      solve(d2, m2, w2, h2);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) d[y * W + x] = d2[(y >> 1) * w2 + (x >> 1)];
    }
    for (let it = 0; it < 24; it++) for (let p = 0; p < 2; p++) for (let y = 0; y < H; y++) for (let x = (y + p) & 1; x < W; x += 2) {
      const o = y * W + x; if (!m[o]) continue;
      let n = 0, s = 0;
      if (x) { s += d[o - 1]; n++; } if (x < W - 1) { s += d[o + 1]; n++; } if (y) { s += d[o - W]; n++; } if (y < H - 1) { s += d[o + W]; n++; }
      d[o] += (s / n - d[o]) * 1.5;
    }
  };
  for (let c = 0; c < 3; c++) {
    const d = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) if (!mask[i]) d[i] = dst[i * 4 + c] - src[i * 4 + c];
    solve(d, mask, w, h);
    for (let i = 0; i < w * h; i++) if (mask[i]) dst[i * 4 + c] = src[i * 4 + c] + d[i];
  }
  for (let i = 0; i < w * h; i++) if (mask[i]) dst[i * 4 + 3] = Math.max(dst[i * 4 + 3], src[i * 4 + 3]);
}
