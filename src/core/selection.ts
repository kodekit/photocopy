import type { Rect } from './geom';
import { intersect, outset } from './geom';
import { ctx2d, makeCanvas } from './pixels';

export type SelOp = 'replace' | 'add' | 'subtract' | 'intersect';

/** 8-bit coverage mask the size of the document. Treated as immutable once built. */
export class Selection {
  private _b: Rect | null | undefined;
  constructor(readonly w: number, readonly h: number, readonly data: Uint8Array = new Uint8Array(w * h)) {}

  /** Tight bounds of non-zero coverage, or null if empty. */
  get bounds(): Rect | null {
    if (this._b !== undefined) return this._b;
    const { w, h, data } = this;
    let x0 = w, x1 = -1, y0 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      const row = data.subarray(y * w, y * w + w);
      let l = 0;
      while (l < w && !row[l]) l++;
      if (l === w) continue;
      let r = w - 1;
      while (!row[r]) r--;
      if (l < x0) x0 = l;
      if (r > x1) x1 = r;
      if (y0 < 0) y0 = y;
      y1 = y;
    }
    return this._b = y0 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  static all(w: number, h: number) { return new Selection(w, h, new Uint8Array(w * h).fill(255)); }

  static fromDraw(w: number, h: number, area: Rect, draw: (g: CanvasRenderingContext2D) => void, antialias = true): Selection {
    const s = new Selection(w, h), r = intersect(outset(area, 2), { x: 0, y: 0, w, h });
    if (r.w <= 0 || r.h <= 0) return s;
    const c = makeCanvas(r.w, r.h), g = ctx2d(c);
    g.translate(-r.x, -r.y);
    g.fillStyle = '#000';
    draw(g);
    const d = g.getImageData(0, 0, r.w, r.h).data;
    for (let y = 0; y < r.h; y++) for (let x = 0, i = y * r.w * 4 + 3, o = (r.y + y) * w + r.x; x < r.w; x++, i += 4, o++)
      s.data[o] = antialias ? d[i] : d[i] > 127 ? 255 : 0;
    return s;
  }
  /** From a canvas placed at x,y: its alpha, or red channel for masks. */
  static fromCanvas(w: number, h: number, c: HTMLCanvasElement, x: number, y: number, channel: 0 | 3, outside = 0): Selection {
    const s = new Selection(w, h);
    if (outside) s.data.fill(outside);
    const r = intersect({ x, y, w: c.width, h: c.height }, { x: 0, y: 0, w, h });
    if (!r.w || !r.h) return s;
    const d = ctx2d(c).getImageData(r.x - x, r.y - y, r.w, r.h).data;
    for (let yy = 0; yy < r.h; yy++) for (let xx = 0, i = yy * r.w * 4 + channel, o = (r.y + yy) * w + r.x; xx < r.w; xx++, i += 4, o++) s.data[o] = d[i];
    return s;
  }

  combine(b: Selection, op: SelOp): Selection {
    if (op === 'replace') return b;
    const A = this.data, B = b.data, o = new Uint8Array(A.length);
    if (op === 'add') for (let i = 0; i < o.length; i++) o[i] = A[i] > B[i] ? A[i] : B[i];
    else if (op === 'subtract') for (let i = 0; i < o.length; i++) { const v = 255 - B[i]; o[i] = A[i] < v ? A[i] : v; }
    else for (let i = 0; i < o.length; i++) o[i] = A[i] < B[i] ? A[i] : B[i];
    return new Selection(this.w, this.h, o);
  }
  invert(): Selection {
    const o = new Uint8Array(this.data.length);
    for (let i = 0; i < o.length; i++) o[i] = 255 - this.data[i];
    return new Selection(this.w, this.h, o);
  }
  translate(dx: number, dy: number, w = this.w, h = this.h): Selection {
    dx = Math.round(dx); dy = Math.round(dy);
    const o = new Selection(w, h), b = this.bounds;
    if (!b) return o;
    const t = intersect({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }, { x: 0, y: 0, w, h });
    for (let y = t.y; y < t.y + t.h; y++) {
      const s = (y - dy) * this.w + t.x - dx;
      o.data.set(this.data.subarray(s, s + t.w), y * w + t.x);
    }
    return o;
  }

  /** Run fn on a padded crop around the bounds, writing its result back. */
  private local(pad: number, fn: (d: Float32Array, w: number, h: number) => void): Selection {
    const b = this.bounds, out = new Selection(this.w, this.h);
    if (!b) return out;
    const r = intersect(outset(b, pad), { x: 0, y: 0, w: this.w, h: this.h }), d = new Float32Array(r.w * r.h);
    for (let y = 0; y < r.h; y++) for (let x = 0, i = (r.y + y) * this.w + r.x, o = y * r.w; x < r.w; x++) d[o++] = this.data[i++];
    fn(d, r.w, r.h);
    for (let y = 0; y < r.h; y++) for (let x = 0, i = (r.y + y) * this.w + r.x, o = y * r.w; x < r.w; x++) out.data[i++] = Math.max(0, Math.min(255, Math.round(d[o++])));
    return out;
  }
  feather(radius: number): Selection {
    return radius <= 0 ? this : this.local(Math.ceil(radius * 3), (d, w, h) => gaussian(d, w, h, radius));
  }
  /** Positive grows, negative shrinks. Uses an exact Euclidean distance field. */
  grow(n: number): Selection {
    return this.local(Math.max(0, n) + 2, (d, w, h) => {
      const grow = n > 0, k = Math.abs(n), src = new Float32Array(d.length);
      for (let i = 0; i < d.length; i++) src[i] = (d[i] > 127) === grow ? 0 : 1e20;
      // The canvas edge does not count as "outside" when contracting.
      edt(src, w, h);
      for (let i = 0; i < d.length; i++) {
        const cover = Math.max(0, Math.min(1, k + 1 - Math.sqrt(src[i])));
        d[i] = (grow ? cover : 1 - cover) * 255;
      }
    });
  }
  border(n: number): Selection { return this.grow(Math.ceil(n / 2)).combine(this.grow(-Math.floor(n / 2)), 'subtract'); }
  smooth(n: number): Selection {
    return this.local(n * 2, (d, w, h) => {
      gaussian(d, w, h, n);
      for (let i = 0; i < d.length; i++) d[i] = 255 * Math.max(0, Math.min(1, (d[i] / 255 - 0.5) * Math.max(1, n) * 1.5 + 0.5));
    });
  }
}

/** Gaussian approximated by three box blurs: O(n) regardless of radius. Edges clamp. */
export function gaussian(d: Float32Array, w: number, h: number, sigma: number) {
  const ideal = Math.sqrt(12 * sigma * sigma / 3 + 1);
  let lo = Math.floor(ideal); if (!(lo & 1)) lo--;
  const m = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  const t = new Float32Array(Math.max(w, h));
  for (let p = 0; p < 3; p++) {
    const r = ((p < m ? lo : lo + 2) - 1) >> 1;
    if (r < 1) continue;
    for (let y = 0; y < h; y++) boxLine(d, y * w, 1, w, r, t);
    for (let x = 0; x < w; x++) boxLine(d, x, w, h, r, t);
  }
}
function boxLine(d: Float32Array, o: number, st: number, n: number, r: number, t: Float32Array) {
  const first = d[o], last = d[o + (n - 1) * st], k = 1 / (2 * r + 1);
  let acc = first * (r + 1);
  for (let i = 0; i < r; i++) acc += i < n ? d[o + i * st] : last;
  for (let i = 0; i < n; i++) {
    acc += (i + r < n ? d[o + (i + r) * st] : last) - (i ? (i - r - 1 >= 0 ? d[o + (i - r - 1) * st] : first) : first);
    t[i] = acc * k;
  }
  for (let i = 0; i < n; i++) d[o + i * st] = t[i];
}

/** In-place squared Euclidean distance transform (Felzenszwalb & Huttenlocher). */
export function edt(f: Float32Array, w: number, h: number) {
  const n = Math.max(w, h), g = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const line = (o: number, st: number, len: number) => {
    for (let q = 0; q < len; q++) g[q] = f[o + q * st];
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < len; q++) {
      let s: number;
      do { const p = v[k]; s = (g[q] - g[p] + q * q - p * p) / (2 * (q - p)); } while (s <= z[k] && --k > -1);
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; const p = v[k]; f[o + q * st] = (q - p) * (q - p) + g[p]; }
  };
  for (let x = 0; x < w; x++) line(x, w, h);
  for (let y = 0; y < h; y++) line(y * w, 1, w);
}

/** Flood / global color match on RGBA pixels. */
export function wand(img: ImageData, x: number, y: number, tol: number, contiguous: boolean, antialias = true): Selection {
  const { width: w, height: h, data: d } = img, s = new Selection(w, h), m = s.data;
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return s;
  const o = (y * w + x) * 4, r = d[o], g = d[o + 1], b = d[o + 2], a = d[o + 3];
  const ok = (p: number) => {
    const i = p * 4;
    if (!a && !d[i + 3]) return true;
    return Math.abs(d[i] - r) <= tol && Math.abs(d[i + 1] - g) <= tol && Math.abs(d[i + 2] - b) <= tol && Math.abs(d[i + 3] - a) <= tol;
  };
  if (contiguous) {
    const st = [y * w + x];
    while (st.length) {
      const p = st.pop()!;
      if (m[p]) continue;
      const row = p - p % w;
      let l = p, e = p;
      while (l > row && !m[l - 1] && ok(l - 1)) l--;
      while (e < row + w - 1 && !m[e + 1] && ok(e + 1)) e++;
      m.fill(255, l, e + 1);
      for (const nr of [row - w, row + w]) {
        if (nr < 0 || nr >= w * h) continue;
        let run = false;
        for (let q = nr + l - row; q <= nr + e - row; q++) {
          const k = !m[q] && ok(q);
          if (k && !run) st.push(q);
          run = k;
        }
      }
    }
  } else for (let p = 0; p < w * h; p++) if (ok(p)) m[p] = 255;
  if (!antialias) return s;
  // Soften one pixel of the outer edge.
  const out = new Uint8Array(m);
  for (let yy = 1; yy < h - 1; yy++) for (let p = yy * w + 1, e = yy * w + w - 1; p < e; p++)
    if (!m[p]) { const n = m[p - 1] + m[p + 1] + m[p - w] + m[p + w]; if (n) out[p] = n * 0.2; }
  return new Selection(w, h, out);
}
