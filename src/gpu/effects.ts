import type { Blend, Effects, Params } from '../core/types';
import { BLENDS } from '../core/types';
import type { Rect } from '../core/geom';
import type { GL, Target, Uniform } from './gl';
import { gradAt } from './adjust';
import { COMPOSE, blendFn } from './blend';
import { FilterCtx } from './filters';
import { rgb } from '../core/color';
import { B, C, O, R, type ParamDef } from './params';

const bl = (d: Blend) => O('blend', 'Blend mode', BLENDS, d as typeof BLENDS[number]), op = (d: number) => R('opacity', 'Opacity', 0, 100, d, 1, '%');
const ang = R('angle', 'Light angle', -180, 180, 120, 1, '°');
export interface FxDef { id: string; name: string; params: ParamDef[] }
/** Listed top to bottom, as they stack. */
export const FX: FxDef[] = [
  { id: 'stroke', name: 'Stroke', params: [R('size', 'Size', 1, 100, 3, 1, 'px'), O('pos', 'Position', ['outside', 'center', 'inside']), C('color', 'Color', '#000000'), op(100)] },
  { id: 'bevel', name: 'Bevel & Emboss', params: [R('size', 'Size', 1, 150, 8, 1, 'px'), R('depth', 'Depth', 1, 1000, 100, 1, '%'), O('dir', 'Direction', ['up', 'down']), ang, R('alt', 'Altitude', 0, 90, 30, 1, '°'), C('hi', 'Highlight', '#ffffff'), R('hiOp', 'Highlight opacity', 0, 100, 75, 1, '%'), C('lo', 'Shadow', '#000000'), R('loOp', 'Shadow opacity', 0, 100, 75, 1, '%')] },
  { id: 'innerShadow', name: 'Inner Shadow', params: [bl('multiply'), C('color', 'Color', '#000000'), op(50), ang, R('dist', 'Distance', 0, 300, 5, 1, 'px'), R('size', 'Size', 0, 250, 5, 1, 'px'), R('choke', 'Choke', 0, 100, 0, 1, '%')] },
  { id: 'innerGlow', name: 'Inner Glow', params: [bl('screen'), C('color', 'Color', '#ffffbe'), op(60), O('src', 'Source', ['edge', 'center']), R('size', 'Size', 0, 250, 10, 1, 'px'), R('choke', 'Choke', 0, 100, 0, 1, '%')] },
  { id: 'satin', name: 'Satin', params: [bl('multiply'), C('color', 'Color', '#000000'), op(50), R('angle', 'Angle', -180, 180, 19, 1, '°'), R('dist', 'Distance', 1, 250, 11, 1, 'px'), R('size', 'Size', 0, 250, 14, 1, 'px'), B('inv', 'Invert', true)] },
  { id: 'colorOverlay', name: 'Color Overlay', params: [bl('normal'), C('color', 'Color', '#ff3b30'), op(100)] },
  { id: 'gradOverlay', name: 'Gradient Overlay', params: [bl('normal'), op(100), { key: 'stops', label: 'Gradient', type: 'gradient', def: [{ pos: 0, color: '#000000', alpha: 1 }, { pos: 1, color: '#ffffff', alpha: 1 }] }, O('style', 'Style', ['linear', 'radial', 'angle', 'reflected']), R('angle', 'Angle', -180, 180, 90, 1, '°'), R('scale', 'Scale', 10, 150, 100, 1, '%'), B('rev', 'Reverse')] },
  { id: 'outerGlow', name: 'Outer Glow', params: [bl('screen'), C('color', 'Color', '#ffffbe'), op(75), R('size', 'Size', 0, 250, 12, 1, 'px'), R('spread', 'Spread', 0, 100, 0, 1, '%')] },
  { id: 'dropShadow', name: 'Drop Shadow', params: [bl('multiply'), C('color', 'Color', '#000000'), op(60), ang, R('dist', 'Distance', 0, 500, 8, 1, 'px'), R('size', 'Size', 0, 250, 10, 1, 'px'), R('spread', 'Spread', 0, 100, 0, 1, '%')] },
];
export const hasFx = (fx: Effects | null) => !!fx && Object.values(fx).some(e => e.on);
export function fxPad(fx: Effects): number {
  let n = 2;
  const on = (k: string) => fx[k]?.on ? fx[k] : null;
  const d = on('dropShadow'), o = on('outerGlow'), s = on('stroke');
  if (d) n = Math.max(n, d.dist + d.size * 1.5 + 2);
  if (o) n = Math.max(n, o.size * 1.5 + 2);
  if (s) n = Math.max(n, s.size + 3);
  return Math.ceil(n);
}
const off = (p: Params) => { const a = p.angle * Math.PI / 180; return [-Math.cos(a) * p.dist, Math.sin(a) * p.dist]; };
const col = (s: string) => rgb(s).map(v => v / 255);

/** Nearest inside (rg) and outside (ba) pixel for every pixel, by jump flooding. */
function seeds(g: GL, src: Target, size: number): Target {
  const NONE = '65535u';
  let cur = g.target(src.w, src.h, 'seed', false);
  g.draw(cur, `uniform sampler2D uTex; out uvec4 s; void main(){ uvec2 p=uvec2(gl_FragCoord.xy); bool i=texelFetch(uTex,ivec2(p),0).a>=.5; s=uvec4(i?p:uvec2(${NONE}),i?uvec2(${NONE}):p); }`, { uTex: src });
  const steps = [1]; for (let k = 1; k < size + 2; k *= 2) steps.unshift(k);
  for (const k of steps) {
    const t = g.target(src.w, src.h, 'seed', false);
    g.draw(t, `uniform usampler2D uTex; uniform int uK; out uvec4 s; void main(){ ivec2 p=ivec2(gl_FragCoord.xy),z=textureSize(uTex,0); vec2 d=vec2(1e9); s=uvec4(${NONE});
      for(int y=-1;y<2;y++) for(int x=-1;x<2;x++){ ivec2 q=p+ivec2(x,y)*uK; if(any(lessThan(q,ivec2(0)))||any(greaterThanEqual(q,z))) continue; uvec4 c=texelFetch(uTex,q,0);
        if(c.x!=${NONE}){ float e=distance(vec2(c.xy),vec2(p)); if(e<d.x){ d.x=e; s.xy=c.xy; } } if(c.z!=${NONE}){ float e=distance(vec2(c.zw),vec2(p)); if(e<d.y){ d.y=e; s.zw=c.zw; } } } }`, { uTex: { utex: cur }, uK: { int: k } });
    g.release(cur); cur = t;
  }
  return cur;
}

export interface Behind { tex: Target; blend: Blend; opacity: number }
/** Apply layer styles to `src` (premultiplied, padded by fxPad). Consumes src. */
export function runFx(g: GL, src: Target, fx: Effects, fill: number, box: Rect): { main: Target; behind: Behind[] } {
  const c = new FilterCtx(g, src.w, src.h, box), on = (k: string) => fx[k]?.on ? fx[k] : null, behind: Behind[] = [];
  const tmp: Target[] = [], keep = (t: Target) => { tmp.push(t); return t; };
  const soft = (size: number) => keep(c.blur(src, size / 2.4));
  const TIGHT = 'float tight(float a,float s){ return clamp(a/max(1.-s*.01,.01),0.,1.); }';

  const ds = on('dropShadow'), og = on('outerGlow');
  if (ds) behind.push({ tex: c.pass(soft(ds.size), `${TIGHT} uniform vec2 uOff; uniform float uSp; uniform vec3 uC; vec4 fx(vec2 p){ return P(uC,tight(S(p-uOff).a,uSp)); }`, { uOff: off(ds), uSp: ds.spread, uC: col(ds.color) }), blend: ds.blend, opacity: ds.opacity / 100 });
  if (og) behind.push({ tex: c.pass(soft(og.size), `${TIGHT} uniform float uSp; uniform vec3 uC; vec4 fx(vec2 p){ return P(uC,min(1.,1.6*tight(S(p).a,uSp))); }`, { uSp: og.spread, uC: col(og.color) }), blend: og.blend, opacity: og.opacity / 100 });

  // Interior: computed as if fully covered, then cut by the original alpha, so antialiased edges stay exact.
  let inr = c.pass(src, 'uniform float uF; vec4 fx(vec2 p){ vec4 s=S(p); return s.a>0.?vec4(U(s)*uF,uF):vec4(0); }', { uF: fill });
  const layer = (blend: string, opacity: number, src2: Target, glsl: string, u: Record<string, Uniform>) => {
    const t = c.pass(src2, `uniform sampler2D uIn; uniform float uO;${blendFn(blend)}${COMPOSE.replace('float hash(vec2 p)', 'float hash1(vec2 p)')}${TIGHT}${glsl} vec4 fx(vec2 p){ vec4 e=E(p); return compose(texelFetch(uIn,ivec2(p),0),e.rgb,e.a*uO,false); }`, { uIn: inr, uO: opacity / 100, ...u });
    g.release(inr); inr = t;
  };
  const go = on('gradOverlay'), co = on('colorOverlay'), sa = on('satin'), ig = on('innerGlow'), is = on('innerShadow'), bv = on('bevel'), st = on('stroke');
  if (go) layer(go.blend, go.opacity, src, `uniform sampler2D uG; uniform float uAng,uSc; uniform int uSty; uniform bool uRev; vec4 E(vec2 p){ vec2 d=p-mid(),v=vec2(cos(uAng),-sin(uAng)); float len=(abs(v.x)*uBox.z+abs(v.y)*uBox.w)*uSc,t=dot(d,v)/len;
      t=uSty==0?t+.5:uSty==1?length(d)/len*2.:uSty==2?fract(atan(-d.y,d.x)/6.28319-uAng/6.28319+1.):abs(t)*2.; t=clamp(t,0.,1.); return texture(uG,vec2(((uRev?1.-t:t)*255.+.5)/256.,.5)); }`,
    { uG: { tex: g.lut(go.stops, () => { const a = new Float32Array(1024); for (let i = 0; i < 256; i++) { const q = gradAt(go.stops, i / 255); a.set([q[0] / 255, q[1] / 255, q[2] / 255, q[3]], i * 4); } return a; }, 256), w: 256, h: 1 }, uAng: go.angle * Math.PI / 180, uSc: go.scale / 100, uSty: { int: ['linear', 'radial', 'angle', 'reflected'].indexOf(go.style) }, uRev: go.rev });
  if (co) layer(co.blend, co.opacity, src, 'uniform vec3 uC; vec4 E(vec2 p){ return vec4(uC,1); }', { uC: col(co.color) });
  if (sa) layer(sa.blend, sa.opacity, soft(sa.size), 'uniform vec3 uC; uniform vec2 uOff; uniform bool uInv; vec4 E(vec2 p){ float a=abs(S(p+uOff).a-S(p-uOff).a); return vec4(uC,uInv?1.-a:a); }', { uC: col(sa.color), uOff: off(sa), uInv: sa.inv });
  if (ig) layer(ig.blend, ig.opacity, soft(ig.size), 'uniform vec3 uC; uniform float uCh; uniform bool uCen; vec4 E(vec2 p){ float a=S(p).a; return vec4(uC,tight(uCen?a:min(1.,(1.-a)*1.6),uCh)); }', { uC: col(ig.color), uCh: ig.choke, uCen: ig.src === 'center' });
  if (is) layer(is.blend, is.opacity, soft(is.size), 'uniform vec3 uC; uniform vec2 uOff; uniform float uCh; vec4 E(vec2 p){ return vec4(uC,tight(1.-S(p-uOff).a,uCh)); }', { uC: col(is.color), uOff: off(is), uCh: is.choke });
  if (bv) {
    const a = bv.angle * Math.PI / 180, e = bv.alt * Math.PI / 180, h = soft(bv.size);
    const u = { uL: [Math.cos(a) * Math.cos(e), -Math.sin(a) * Math.cos(e), Math.sin(e)], uD: bv.depth / 100 * bv.size * (bv.dir === 'down' ? -1 : 1) };
    const N = 'uniform vec3 uL,uC; uniform float uD,uSign; vec4 E(vec2 p){ vec2 g=vec2(S(p+vec2(1,0)).a-S(p-vec2(1,0)).a,S(p+vec2(0,1)).a-S(p-vec2(0,1)).a)*.5*uD; vec3 n=normalize(vec3(-g,1)); float v=(dot(n,uL)-uL.z)*uSign; return vec4(uC,clamp(v/max(uSign>0.?1.-uL.z*.6:uL.z+.35,.1),0.,1.)); }';
    layer('screen', bv.hiOp, h, N, { ...u, uC: col(bv.hi), uSign: 1 });
    layer('multiply', bv.loOp, h, N, { ...u, uC: col(bv.lo), uSign: -1 });
  }
  let main = c.pass(src, 'uniform sampler2D uIn; vec4 fx(vec2 p){ return texelFetch(uIn,ivec2(p),0)*S(p).a; }', { uIn: inr });
  g.release(inr);
  if (st) {
    const sd = keep(seeds(g, src, st.size)), t = c.pass(main, `uniform sampler2D uShape; uniform usampler2D uSeed; uniform vec3 uC; uniform float uO,uZ; uniform int uPos;
      vec4 fx(vec2 p){ ivec2 q=ivec2(p); vec4 m=texelFetch(uTex,q,0); uvec4 s=texelFetch(uSeed,q,0); float a=texelFetch(uShape,q,0).a,A=a; bool in_=a>=.5;
        uvec2 k=in_?s.zw:s.xy; float d=1e6; if(k.x!=65535u){ float sa=texelFetch(uShape,ivec2(k),0).a; d=distance(vec2(k),vec2(q))-(in_?.5-sa:sa-.5); }
        float ow=uPos==0?uZ:uPos==1?uZ*.5:0.,iw=uPos==2?uZ:uPos==1?uZ*.5:0.;
        float co=in_?1.:clamp(ow-d+.5,0.,1.), ci=in_?clamp(iw-d+.5,0.,1.)*A:(iw>0.?A:0.);
        if(ow<=0.) co=0.; co*=uO; ci*=uO;
        vec4 r=vec4(uC*co,co); if(ow>0.) r*=(uO<1.&&in_)?(1.-A):1.; r=m+r*(1.-m.a); return vec4(uC*ci,ci)+r*(1.-ci); }`,
      { uShape: src, uSeed: { utex: sd }, uC: col(st.color), uO: st.opacity / 100, uZ: st.size, uPos: { int: ['outside', 'center', 'inside'].indexOf(st.pos) } });
    g.release(main); main = t;
  }
  g.release(src, ...tmp);
  return { main, behind };
}
