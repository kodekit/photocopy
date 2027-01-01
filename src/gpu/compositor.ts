import type { Doc } from '../core/doc';
import type { Blend, FilterInst, Layer, Mask, View } from '../core/types';
import type { Mat3, Rect } from '../core/geom';
import { IDENT, intersect, invert, isAffine, mapRect, mul, outset, scaling, translate } from '../core/geom';
import { ctx2d, fromImageData, makeCanvas } from '../core/pixels';
import { GL, type Sampling, type Target, type Tex, type Uniform } from './gl';
import { COMPOSE, blendFn } from './blend';
import { adjustDef, adjustShader, adjustUniforms } from './adjust';
import { filterPad, runFilters } from './filters';
import { fxPad, hasFx, runFx, type Behind } from './effects';

const DRAW = `
uniform sampler2D uTex,uMask,uBack; uniform mat3 uM,uMM; uniform float uOp,uMOut,uSharp; uniform bool uHasM,uAA,uAtop;
// Crisp pixels with one screen pixel of blending at their borders; exact at whole-number zoom.
vec2 sharp(vec2 t,vec2 z){ if(uSharp<=0.) return t; vec2 p=t*z,s=floor(p+.5); return (s+clamp((p-s)*uSharp,-.5,.5))/z; }
float maskAt(){ if(!uHasM) return 1.; vec3 q=uMM*vec3(gl_FragCoord.xy,1.); vec2 t=q.xy/q.z; float v=texture(uMask,sharp(t,vec2(textureSize(uMask,0)))).r; return any(lessThan(t,vec2(0)))||any(greaterThan(t,vec2(1)))?uMOut:v; }
vec4 src(){ vec3 q=uM*vec3(gl_FragCoord.xy,1.); vec2 t=q.xy/q.z; vec2 z=vec2(textureSize(uTex,0)); vec4 s=texture(uTex,sharp(t,z)); float k=1.;
  if(uAA){ vec2 w=max(fwidth(t*z),1e-4),e=clamp(min(t*z,(1.-t)*z)/w+.5,0.,1.); k=e.x*e.y; if(q.z<=0.) k=0.; } else if(any(lessThan(t,vec2(0)))||any(greaterThan(t,vec2(1)))) k=0.;
  return s*k*uOp*maskAt(); }
`;
const drawFrag = new Map<string, string>();
function fragFor(mode: Blend) {
  let f = drawFrag.get(mode);
  if (!f) drawFrag.set(mode, f = mode === 'normal' ? DRAW + 'void main(){ o=src(); }'
    : DRAW + blendFn(mode) + COMPOSE + `void main(){ vec4 s=src(); ${mode === 'dissolve' ? 's=s.a>hash(gl_FragCoord.xy)?vec4(s.rgb/s.a,1.):vec4(0);' : ''} if(s.a<=0.) discard; o=compose(texelFetch(uBack,ivec2(gl_FragCoord.xy),0),s.rgb/s.a,s.a,uAtop); }`);
  return f;
}

interface Leaf { tex: Tex; rect: Rect; behind: { tex: Tex; blend: Blend; opacity: number }[]; maskDone: boolean }
interface Entry extends Leaf { key: unknown[]; own: Target[]; used: number }
interface Frame { cur: Target; w: number; h: number; d2t: Mat3; t2d: Mat3; scale: number; doc: Doc; tmp: Target[] }

export class Compositor {
  readonly g: GL;
  private leaves = new Map<number, Entry>();
  constructor(canvas: HTMLCanvasElement) { this.g = new GL(canvas); }

  static bounds(l: Layer, doc: { w: number; h: number }): Rect {
    return l.kind === 'fill' ? { x: 0, y: 0, w: doc.w, h: doc.h } : { x: l.x, y: l.y, w: l.canvas?.width ?? 0, h: l.canvas?.height ?? 0 };
  }

  /** Texture for a layer's own content with filters and styles applied, cached until its inputs change. */
  private leaf(l: Layer, doc: Doc, mip: boolean): Leaf | null {
    const { g } = this, c = l.canvas;
    if (!c) return null;
    const r = Compositor.bounds(l, doc), fx = hasFx(l.fx) ? l.fx! : null, fs = l.filters.some(f => f.enabled) ? l.filters : null;
    if (!fx && !fs) return { tex: g.texture(c, mip), rect: r, behind: [], maskDone: false };
    const m = fx && l.mask?.enabled ? l.mask : null, pads = fs ? filterPad(fs, r, doc.w, doc.h) : [0, 0, 0, 0];
    const key = [c, g.version(c), l.filters, l.fx, l.fill, m?.canvas, m && g.version(m.canvas), m && m.x - l.x, m && m.y - l.y, ...pads, r.w, r.h, fs?.some(f => f.sel) ? l.x + l.y * 1e5 : 0];
    let e = this.leaves.get(l.id);
    if (!e || e.key.some((k, i) => k !== key[i])) {
      if (e) g.release(...e.own);
      const fp = fx ? fxPad(fx) : 0, P = pads.map(p => p + fp);
      const R: Rect = { x: r.x - P[0], y: r.y - P[1], w: r.w + P[0] + P[2], h: r.h + P[1] + P[3] };
      if (Math.max(R.w, R.h) > g.maxSize) return { tex: g.texture(c, mip), rect: r, behind: [], maskDone: false };
      const box: Rect = { x: P[0], y: P[1], w: r.w, h: r.h };
      const toUV = (q: Rect, org: Rect): Mat3 => mul(scaling(1 / q.w, 1 / q.h), translate(org.x - q.x, org.y - q.y));
      // Filters run on a layer padded only for filters; styles add their own margin afterwards.
      const FR: Rect = { x: r.x - pads[0], y: r.y - pads[1], w: r.w + pads[0] + pads[2], h: r.h + pads[1] + pads[3] };
      let t = g.target(fs ? FR.w : R.w, fs ? FR.h : R.h);
      g.draw(t, fragFor('normal'), { uTex: g.texture(c), uM: { m3: toUV(r, fs ? FR : R) }, uOp: 1, uHasM: false, uAA: false }, { sampling: { uTex: 'nearest' } });
      if (fs) t = runFilters(g, t, fs, { x: pads[0], y: pads[1], w: r.w, h: r.h }, FR);
      let behind: Behind[] = [];
      if (fx) {
        const s = g.target(R.w, R.h);
        g.draw(s, fragFor('normal'), { uTex: t, uM: { m3: toUV(fs ? FR : R, R) }, uOp: 1, uHasM: !!m, ...(m ? { uMask: g.texture(m.canvas, false, true), uMM: { m3: toUV({ x: m.x, y: m.y, w: m.canvas.width, h: m.canvas.height }, R) }, uMOut: m.outside / 255 } : {}), uAA: false }, { sampling: { uTex: 'nearest', uMask: 'nearest' } });
        g.release(t);
        const res = runFx(g, s, fx, l.fill, box);
        t = res.main; behind = res.behind;
      }
      const fin = (s: Target) => { const d = g.target(s.w, s.h, 'mip', false); g.draw(d, 'uniform sampler2D uTex; void main(){ o=texelFetch(uTex,ivec2(gl_FragCoord.xy),0); }', { uTex: s }); g.release(s); g.mipmap(d); return d; };
      const main = fin(t), bh = behind.map(b => ({ ...b, tex: fin(b.tex) }));
      e = { key, tex: main, rect: R, behind: bh, maskDone: !!m, own: [main, ...bh.map(b => b.tex as Target)], used: 0 };
      this.leaves.set(l.id, e);
    }
    e.used = g.frame;
    // Cached relative to the layer, so moving it does not recompute anything.
    const dx = r.x - (key[9] as number) - (fx ? fxPad(fx) : 0), dy = r.y - (key[10] as number) - (fx ? fxPad(fx) : 0);
    return { ...e, rect: { ...e.rect, x: dx, y: dy } };
  }

  private draw(f: Frame, tex: Tex, rect: Rect | null, o: { opacity: number; blend: Blend; atop?: boolean; mask?: Mask | null; xf?: Mat3 | null; maskXf?: Mat3 | null; sampling?: Sampling }) {
    const { g } = this, full: Rect = { x: 0, y: 0, w: f.w, h: f.h };
    const xf = o.xf ?? IDENT, place = mul(f.d2t, xf);
    const R = rect ? (isAffine(place) ? intersect(outset(mapRect(place, rect), 1), full) : full) : full;
    if (R.w <= 0 || R.h <= 0 || o.opacity <= 0) return;
    const mode = o.blend === 'pass through' ? 'normal' : o.blend, m = o.mask?.enabled ? o.mask : null;
    const samp: Sampling = o.sampling ?? (o.xf || f.scale < 1 ? 'mip' : 'linear');
    const uv = (q: Rect, base: Mat3) => mul(scaling(1 / q.w, 1 / q.h), translate(-q.x, -q.y), base), t2s = mul(invert(xf), f.t2d);
    const u: Record<string, Uniform> = { uTex: tex, uM: { m3: rect ? uv(rect, t2s) : scaling(1 / f.w, 1 / f.h) }, uOp: o.opacity, uHasM: !!m, uAA: !!o.xf, uAtop: !!o.atop, uSharp: !o.sampling && !o.xf && f.scale >= 1 ? f.scale : 0 };
    if (m) Object.assign(u, { uMask: g.texture(m.canvas, f.scale < 1 || !!o.xf, true), uMM: { m3: uv({ x: m.x, y: m.y, w: m.canvas.width, h: m.canvas.height }, m.linked ? (o.maskXf ? mul(invert(o.maskXf), f.t2d) : t2s) : f.t2d) }, uMOut: m.outside / 255 });
    const sampling = { uTex: samp, uMask: m && (f.scale < 1 || o.xf) ? 'mip' as const : 'linear' as const };
    if (mode === 'normal') g.draw(f.cur, fragFor('normal'), u, { rect: R, blend: o.atop ? 'atop' : 'over', sampling });
    else {
      const back = g.target(f.w, f.h, 'f16', false);
      g.blit(f.cur, back, R);
      g.draw(f.cur, fragFor(mode), { ...u, uBack: back }, { rect: R, sampling });
      g.release(back);
    }
  }

  private adjust(f: Frame, l: Layer) {
    const d = adjustDef(l.adjust!.type), { g } = this;
    if (!d || l.opacity * l.fill <= 0) return;
    const m = l.mask?.enabled ? l.mask : null, back = g.target(f.w, f.h, 'f16', false);
    g.blit(f.cur, back, { x: 0, y: 0, w: f.w, h: f.h });
    const mode = l.blend === 'pass through' ? 'normal' : l.blend;
    g.draw(f.cur, DRAW.replace(/vec4 src\(\)\{[\s\S]*$/, '') + blendFn(mode) + adjustShader(d) +
      'void main(){ vec4 b=texelFetch(uBack,ivec2(gl_FragCoord.xy),0); if(b.a<=0.){ o=b; return; } vec3 c=clamp(b.rgb/b.a,0.,1.),r=B(c,ADJ(c)); o=vec4(mix(c,r,uOp*maskAt())*b.a,b.a); }', {
      uBack: back, uOp: l.opacity * l.fill, uHasM: !!m, uSharp: f.scale >= 1 ? f.scale : 0, ...adjustUniforms(g, d, l.adjust!.params),
      ...(m ? { uMask: g.texture(m.canvas, f.scale < 1, true), uMM: { m3: mul(scaling(1 / m.canvas.width, 1 / m.canvas.height), translate(-m.x, -m.y), l.xf && m.linked ? mul(invert(l.xf), f.t2d) : f.t2d) }, uMOut: m.outside / 255 } : {}),
    }, { sampling: { uMask: f.scale < 1 ? 'mip' : 'linear' } });
    g.release(back);
  }

  private content(f: Frame, l: Layer, atop: boolean, as?: { opacity: number; blend: Blend }) {
    if (l.kind === 'adjust') return this.adjust(f, l);
    const opacity = as?.opacity ?? l.opacity, blend = as?.blend ?? l.blend;
    if (l.kind === 'group') {
      const buf = this.g.target(f.w, f.h);
      this.list({ ...f, cur: buf }, l.children!);
      this.draw(f, buf, null, { opacity: opacity * l.fill, blend, atop, sampling: 'nearest', mask: l.mask, maskXf: l.xf });
      this.g.release(buf);
      return;
    }
    const lf = this.leaf(l, f.doc, f.scale < 1 || !!l.xf);
    if (!lf) return;
    const mask = lf.maskDone ? null : l.mask, fx = hasFx(l.fx);
    for (const b of lf.behind) this.draw(f, b.tex, lf.rect, { opacity: b.opacity * opacity, blend: b.blend, atop, xf: l.xf });
    this.draw(f, lf.tex, lf.rect, { opacity: opacity * (fx ? 1 : l.fill), blend, atop, mask, xf: l.xf });
  }

  private list(f: Frame, ls: Layer[]) {
    const { g } = this;
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      let j = i + 1;
      if (l.kind !== 'adjust') while (j < ls.length && ls[j].clip) j++;
      const clipped = ls.slice(i + 1, j).filter(c => c.visible);
      i = j - 1;
      if (!l.visible) continue;
      if (clipped.length) {
        const buf = g.target(f.w, f.h), sub = { ...f, cur: buf };
        this.content(sub, l, false, { opacity: 1, blend: 'normal' });
        for (const c of clipped) this.content(sub, c, true);
        this.draw(f, buf, null, { opacity: l.opacity, blend: l.blend, sampling: 'nearest' });
        g.release(buf);
      } else if (l.kind === 'group' && l.blend === 'pass through') {
        const k = l.opacity * l.fill, m = l.mask?.enabled;
        if (k >= 1 && !m) { this.list(f, l.children!); continue; }
        const before = g.target(f.w, f.h, 'f16', false), after = g.target(f.w, f.h, 'f16', false), all = { x: 0, y: 0, w: f.w, h: f.h };
        g.blit(f.cur, before, all);
        this.list(f, l.children!);
        g.blit(f.cur, after, all);
        const mk = l.mask!;
        g.draw(f.cur, DRAW + 'void main(){ ivec2 p=ivec2(gl_FragCoord.xy); o=mix(texelFetch(uBack,p,0),texelFetch(uTex,p,0),uOp*maskAt()); }', {
          uBack: before, uTex: after, uOp: k, uHasM: !!m, uSharp: f.scale >= 1 ? f.scale : 0,
          ...(m ? { uMask: g.texture(mk.canvas, f.scale < 1, true), uMM: { m3: mul(scaling(1 / mk.canvas.width, 1 / mk.canvas.height), translate(-mk.x, -mk.y), f.t2d) }, uMOut: mk.outside / 255 } : {}),
        }, { sampling: { uMask: f.scale < 1 ? 'mip' : 'linear' } });
        g.release(before, after);
      } else this.content(f, l, false);
    }
  }

  /** Composite layers into a premultiplied target. The caller releases it. */
  compose(doc: Doc, v: View, w: number, h: number, layers = doc.layers): Target {
    const d2t: Mat3 = [v.scale, 0, v.tx, 0, v.scale, v.ty, 0, 0, 1], cur = this.g.target(w, h);
    this.list({ cur, w, h, d2t, t2d: invert(d2t), scale: v.scale, doc, tmp: [] }, layers);
    return cur;
  }

  present(comp: Tex, doc: Doc, v: View, o: { time: number; channel: number; grid: boolean; ants: boolean; bg: number[] }) {
    const { g } = this, s = o.ants && doc.sel ? doc.sel : null;
    g.draw(null, `uniform sampler2D uTex,uSel; uniform vec2 uDoc,uT; uniform float uS,uTime; uniform int uCh; uniform bool uGrid,uAnts; uniform vec3 uBg;
      float sl(vec2 p){ vec2 d=(p-uT)/uS; return any(lessThan(d,vec2(0)))||any(greaterThanEqual(d,uDoc))?0.:step(.5,texture(uSel,d/uDoc).r); }
      void main(){ vec2 p=vec2(gl_FragCoord.x,uTgt_h()-gl_FragCoord.y),d=(p-uT)/uS; vec3 c=uBg;
        bool in_=all(greaterThanEqual(d,vec2(0)))&&all(lessThan(d,uDoc));
        if(in_){ vec4 s=texelFetch(uTex,ivec2(p),0); vec2 q=floor((p-uT)/8.); float k=mod(q.x+q.y,2.)*.2+.8;
          if(uCh==0) c=s.rgb+vec3(k)*(1.-s.a); else if(uCh==4) c=vec3(s.a); else c=vec3(s[uCh-1]/max(s.a,1e-4));
          if(uGrid&&uS>=8.){ vec2 e=fract(d)*uS; if(e.x<1.||e.y<1.) c=mix(c,vec3(.5),.35); } }
        if(uAnts){ float a=sl(p); if(a!=sl(p+vec2(1,0))||a!=sl(p+vec2(0,1))||a!=sl(p-vec2(1,0))||a!=sl(p-vec2(0,1))) c=vec3(step(4.,mod(p.x+p.y+uTime*12.,8.))); }
        o=vec4(c,1); }`.replace('uTgt_h()', 'float(textureSize(uTex,0).y)'), {
      uTex: comp, uDoc: [doc.w, doc.h], uT: [v.tx, v.ty], uS: v.scale, uTime: o.time, uCh: { int: o.channel }, uGrid: o.grid, uAnts: !!s, uBg: o.bg, ...(s ? { uSel: g.bytes(s.data, s.w, s.h) } : {}),
    }, { sampling: { uSel: 'nearest' } });
  }

  /** Render a document region to straight-alpha pixels; large outputs are tiled. */
  render(doc: Doc, r: Rect = { x: 0, y: 0, w: doc.w, h: doc.h }, scale = 1, layers = doc.layers): HTMLCanvasElement {
    const W = Math.max(1, Math.round(r.w * scale)), H = Math.max(1, Math.round(r.h * scale)), out = makeCanvas(W, H), g = ctx2d(out), T = 2048;
    for (let y = 0; y < H; y += T) for (let x = 0; x < W; x += T) {
      const w = Math.min(T, W - x), h = Math.min(T, H - y);
      // Fit the scale per axis rounding into the offset; sub-pixel drift stays below half a pixel.
      const t = this.compose(doc, { scale, tx: -r.x * scale - x, ty: -r.y * scale - y }, w, h, layers);
      g.putImageData(this.g.read(t), x, y);
      this.g.release(t);
    }
    return out;
  }
  pixel(doc: Doc, x: number, y: number): Uint8ClampedArray {
    const t = this.compose(doc, { scale: 1, tx: -Math.floor(x), ty: -Math.floor(y) }, 1, 1), d = this.g.read(t).data;
    this.g.release(t);
    return d;
  }

  /** Bake filters into a canvas placed at x,y. */
  bake(c: HTMLCanvasElement, x: number, y: number, fs: FilterInst[], doc: { w: number; h: number }, pad = true): { canvas: HTMLCanvasElement; x: number; y: number } {
    const { g } = this, r = { x, y, w: c.width, h: c.height }, p = pad ? filterPad(fs, r, doc.w, doc.h) : [0, 0, 0, 0];
    const R = { x: x - p[0], y: y - p[1], w: r.w + p[0] + p[2], h: r.h + p[1] + p[3] };
    const t = g.target(R.w, R.h);
    g.draw(t, fragFor('normal'), { uTex: g.texture(c), uM: { m3: mul(scaling(1 / r.w, 1 / r.h), translate(-p[0], -p[1])) }, uOp: 1, uHasM: false, uAA: false }, { sampling: { uTex: 'nearest' } });
    const res = runFilters(g, t, fs, { x: p[0], y: p[1], w: r.w, h: r.h }, R), out = fromImageData(g.read(res));
    g.release(res);
    return { canvas: out, x: R.x, y: R.y };
  }

  /** Resample a canvas at (x,y) through matrix m (document space). Bicubic when enlarging, supersampled mips when reducing. */
  warp(c: HTMLCanvasElement, x: number, y: number, m: Mat3, bg?: number): { canvas: HTMLCanvasElement; x: number; y: number } {
    const { g } = this, src = { x, y, w: c.width, h: c.height }, out = outset(mapRect(m, src));
    // Pure integer moves need no resampling.
    if (isAffine(m) && m[0] === 1 && m[1] === 0 && m[3] === 0 && m[4] === 1 && Number.isInteger(m[2]) && Number.isInteger(m[5])) return { canvas: c, x: x + m[2], y: y + m[5] };
    const lim = Math.min(g.maxSize, 16384);
    if (!(out.w > 0 && out.h > 0) || out.w > lim || out.h > lim) throw new Error('Transform result is too large');
    const res = makeCanvas(out.w, out.h), gx = ctx2d(res), T = 2048, tex = g.texture(c, true), inv = invert(m);
    for (let ty = 0; ty < out.h; ty += T) for (let tx = 0; tx < out.w; tx += T) {
      const w = Math.min(T, out.w - tx), h = Math.min(T, out.h - ty), t = g.target(w, h, 'f16', false);
      g.draw(t, `uniform sampler2D uTex; uniform mat3 uM; uniform float uBg;
        vec4 cub(vec2 t,vec2 z){ vec2 p=t*z-.5,f=fract(p); ivec2 b=ivec2(floor(p)),hi=ivec2(z)-1; vec4 r=vec4(0); vec4 wx=vec4(((2.-f.x)*f.x-1.)*f.x,(3.*f.x-5.)*f.x*f.x+2.,((4.-3.*f.x)*f.x+1.)*f.x,(f.x-1.)*f.x*f.x)*.5,wy=vec4(((2.-f.y)*f.y-1.)*f.y,(3.*f.y-5.)*f.y*f.y+2.,((4.-3.*f.y)*f.y+1.)*f.y,(f.y-1.)*f.y*f.y)*.5;
          for(int j=0;j<4;j++) for(int i=0;i<4;i++) r+=wx[i]*wy[j]*texelFetch(uTex,clamp(b+ivec2(i-1,j-1),ivec2(0),hi),0); r.a=clamp(r.a,0.,1.); r.rgb=clamp(r.rgb,vec3(0),vec3(r.a)); return r; }
        void main(){ vec2 z=vec2(textureSize(uTex,0)),P=gl_FragCoord.xy; vec3 c=uM*vec3(P,1.); vec2 t0=c.xy/c.z*z; vec2 dx=dFdx(t0),dy=dFdy(t0); float mag=max(length(dx),length(dy)); vec4 a=vec4(0);
          const vec2 O[4]=vec2[4](vec2(.125,.375),vec2(-.375,.125),vec2(.375,-.125),vec2(-.125,-.375));
          vec2 w=max(abs(dx)+abs(dy),1e-4),e=clamp(min(t0,z-t0)/w+.5,0.,1.);
          float k=e.x*e.y; if(c.z<=0.) k=0.;
          if(mag<=1.05) a=cub(t0/z,z); else for(int i=0;i<4;i++){ vec3 q=uM*vec3(P+O[i],1.); a+=.25*textureGrad(uTex,q.xy/q.z,dx*.5/z,dy*.5/z); }
          a*=k; o=uBg<0.?a:vec4(a.rgb+uBg*(1.-a.a),1.); }`, {
        uTex: tex, uBg: bg === undefined ? -1 : bg / 255, uM: { m3: mul(scaling(1 / src.w, 1 / src.h), translate(-src.x, -src.y), inv, translate(out.x + tx, out.y + ty)) },
      }, { sampling: { uTex: 'mip' } });
      gx.putImageData(g.read(t), tx, ty);
      g.release(t);
    }
    return { canvas: res, x: out.x, y: out.y };
  }

  endFrame() {
    for (const [id, e] of this.leaves) if (this.g.frame - e.used > 300) { this.g.release(...e.own); this.leaves.delete(id); }
    this.g.endFrame();
  }
}
