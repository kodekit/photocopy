import type { GradStop, Params } from '../core/types';
import type { GL, Uniform } from './gl';
import { rgb } from '../core/color';
import { B, C, H, R, declare, uniforms, type ParamDef } from './params';

export interface AdjustDef {
  id: string; name: string; params: ParamDef[];
  /** Defines `vec3 adj(vec3 c)` on straight color. */
  glsl?: string;
  /** Alternative: a lookup curve, x in 0..1 -> rgb. `mono` indexes it by luminance. */
  lut?: (p: Params) => (x: number) => [number, number, number]; mono?: boolean;
}

export type Curve = [number, number][];
/** Natural cubic spline through points (0..255), evaluated at x in 0..255. */
export function spline(pts: Curve): (x: number) => number {
  const p = [...pts].sort((a, b) => a[0] - b[0]), n = p.length;
  if (!n) return x => x;
  if (n === 1) return () => p[0][1];
  const y2 = new Array(n).fill(0), u = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const s = (p[i][0] - p[i - 1][0]) / (p[i + 1][0] - p[i - 1][0]), q = s * y2[i - 1] + 2;
    y2[i] = (s - 1) / q;
    u[i] = (6 * ((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]) - (p[i][1] - p[i - 1][1]) / (p[i][0] - p[i - 1][0])) / (p[i + 1][0] - p[i - 1][0]) - s * u[i - 1]) / q;
  }
  for (let i = n - 2; i >= 0; i--) y2[i] = y2[i] * y2[i + 1] + u[i];
  return x => {
    if (x <= p[0][0]) return p[0][1];
    if (x >= p[n - 1][0]) return p[n - 1][1];
    let i = 0; while (p[i + 1][0] < x) i++;
    const h = p[i + 1][0] - p[i][0], a = (p[i + 1][0] - x) / h, b = 1 - a;
    return Math.max(0, Math.min(255, a * p[i][1] + b * p[i + 1][1] + ((a * a * a - a) * y2[i] + (b * b * b - b) * y2[i + 1]) * h * h / 6));
  };
}
export interface LevelsCh { ib: number; iw: number; g: number; ob: number; ow: number }
export const LEVELS0: LevelsCh = { ib: 0, iw: 255, g: 1, ob: 0, ow: 255 };
const level = (l: LevelsCh, x: number) => {
  const t = Math.max(0, Math.min(1, (x * 255 - l.ib) / Math.max(1, l.iw - l.ib)));
  return (l.ob + Math.pow(t, 1 / l.g) * (l.ow - l.ob)) / 255;
};
/** Returns [r,g,b,a] with r,g,b in 0..255 and a in 0..1. */
export function gradAt(stops: GradStop[], t: number): [number, number, number, number] {
  const s = [...stops].sort((a, b) => a.pos - b.pos);
  if (t <= s[0].pos) return [...rgb(s[0].color), s[0].alpha];
  for (let i = 1; i < s.length; i++) if (t <= s[i].pos) {
    const a = s[i - 1], b = s[i], k = (t - a.pos) / Math.max(1e-6, b.pos - a.pos), A = rgb(a.color), Bc = rgb(b.color);
    return [A[0] + (Bc[0] - A[0]) * k, A[1] + (Bc[1] - A[1]) * k, A[2] + (Bc[2] - A[2]) * k, a.alpha + (b.alpha - a.alpha) * k];
  }
  const e = s[s.length - 1];
  return [...rgb(e.color), e.alpha];
}
const same = (f: (x: number) => number) => (x: number): [number, number, number] => { const v = f(x); return [v, v, v]; };

const HSLFN = `
vec3 rgb2hsl(vec3 c){ float x=max(c.r,max(c.g,c.b)),n=min(c.r,min(c.g,c.b)),l=(x+n)*.5,d=x-n,h=0.,s=0.;
 if(d>1e-5){ s=d/(1.-abs(2.*l-1.)+1e-6); h=x==c.r?mod((c.g-c.b)/d,6.):x==c.g?(c.b-c.r)/d+2.:(c.r-c.g)/d+4.; } return vec3(h/6.,s,l); }
vec3 hsl2rgb(vec3 c){ vec3 k=clamp(abs(mod(c.x*6.+vec3(0,4,2),6.)-3.)-1.,0.,1.); return c.z+min(c.y,1.)*(k-.5)*(1.-abs(2.*c.z-1.)); }
float L(vec3 c){return dot(c,vec3(.299,.587,.114));}
`;
const BANDS = ['Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta'];

export const ADJUST: AdjustDef[] = [
  { id: 'brightness', name: 'Brightness/Contrast', params: [R('b', 'Brightness', -150, 150, 0), R('c', 'Contrast', -100, 100, 0)],
    lut: p => { const g = Math.pow(2, -p.b / 100), c = p.c / 100; return same(x => { const y = Math.pow(x, g), s = y * y * (3 - 2 * y); return c >= 0 ? y + (s - y) * c * 1.6 : 0.5 + (y - 0.5) * (1 + c * 0.9); }); } },
  { id: 'levels', name: 'Levels', params: [{ key: 'levels', label: 'Levels', type: 'levels', def: { rgb: LEVELS0, r: LEVELS0, g: LEVELS0, b: LEVELS0 } }],
    lut: ({ levels: l }) => x => { const f = (c: LevelsCh) => level(l.rgb, level(c, x)); return [f(l.r), f(l.g), f(l.b)]; } },
  { id: 'curves', name: 'Curves', params: [{ key: 'curves', label: 'Curves', type: 'curves', def: { rgb: [[0, 0], [255, 255]], r: [[0, 0], [255, 255]], g: [[0, 0], [255, 255]], b: [[0, 0], [255, 255]] } }],
    lut: ({ curves: c }) => { const m = spline(c.rgb), r = spline(c.r), g = spline(c.g), b = spline(c.b); return x => [m(r(x * 255)) / 255, m(g(x * 255)) / 255, m(b(x * 255)) / 255]; } },
  { id: 'exposure', name: 'Exposure', params: [R('ev', 'Exposure', -5, 5, 0, .01), R('offset', 'Offset', -.5, .5, 0, .001), R('gamma', 'Gamma', .1, 5, 1, .01)],
    lut: p => same(x => { const l = x <= .04045 ? x / 12.92 : Math.pow((x + .055) / 1.055, 2.4), v = Math.pow(Math.max(0, l * Math.pow(2, p.ev) + p.offset), 1 / p.gamma); return v <= .0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - .055; }) },
  { id: 'vibrance', name: 'Vibrance', params: [R('v', 'Vibrance', -100, 100, 0), R('s', 'Saturation', -100, 100, 0)],
    glsl: 'vec3 adj(vec3 c){ float x=max(c.r,max(c.g,c.b)),n=min(c.r,min(c.g,c.b)),l=L(c),s=x-n; c=mix(vec3(l),c,1.+u_v*.01*(u_v>0.?(1.-s)*(1.-s)*1.5:1.-.5*s)); return mix(vec3(l),c,1.+u_s*.01); }' },
  { id: 'hue', name: 'Hue/Saturation', params: [R('h', 'Hue', -180, 180, 0), R('s', 'Saturation', -100, 100, 0), R('l', 'Lightness', -100, 100, 0), B('colorize', 'Colorize')],
    glsl: `vec3 adj(vec3 c){ vec3 h=rgb2hsl(c);
      if(u_colorize) h=vec3(fract(u_h/360.+1.),clamp(.5+u_s*.005,0.,1.),h.z); else { h.x=fract(h.x+u_h/360.+1.); h.y=clamp(u_s>0.?h.y/max(1.-u_s*.0099,.01):h.y*(1.+u_s*.01),0.,1.); }
      c=hsl2rgb(h); return u_l>0.?mix(c,vec3(1),u_l*.01):c*(1.+u_l*.01); }` },
  { id: 'mixer', name: 'HSL Color Mixer', params: BANDS.flatMap((b, i) => [H(b), R('h' + i, 'Hue', -100, 100, 0), R('s' + i, 'Saturation', -100, 100, 0), R('l' + i, 'Luminance', -100, 100, 0)]),
    glsl: `vec3 adj(vec3 c){ vec3 h=rgb2hsl(c); vec3 d=vec3(0); float hh=h.x*6.;
      ${BANDS.map((_, i) => `{ float k=abs(hh-${i}.); k=max(0.,1.-min(k,6.-k)); d+=k*vec3(u_h${i},u_s${i},u_l${i}); }`).join('')}
      d*=.01; h.x=fract(h.x+d.x/6.+1.); float k=smoothstep(0.,.15,h.y); h.y=clamp(h.y*(1.+d.y),0.,1.); c=hsl2rgb(h);
      return clamp(c*(1.+d.z*k*.7),0.,1.); }` },
  { id: 'balance', name: 'Color Balance', params: (['Shadows', 'Midtones', 'Highlights'] as const).flatMap((n, i) => [H(n), R('r' + i, 'Cyan / Red', -100, 100, 0), R('g' + i, 'Magenta / Green', -100, 100, 0), R('b' + i, 'Yellow / Blue', -100, 100, 0)]).concat(B('keep', 'Preserve luminosity', true)),
    glsl: `vec3 adj(vec3 c){ float l=L(c); float s=clamp((l-.333)/-.25+.5,0.,1.)*.7,h=clamp((l-.667)/.25+.5,0.,1.)*.7,m=clamp((l-.333)/.25+.5,0.,1.)*clamp((l-.667)/-.25+.5,0.,1.)*.7;
      vec3 r=clamp(c+.01*(s*vec3(u_r0,u_g0,u_b0)+m*vec3(u_r1,u_g1,u_b1)+h*vec3(u_r2,u_g2,u_b2)),0.,1.);
      if(u_keep){ vec3 t=rgb2hsl(r); t.z=rgb2hsl(c).z; r=hsl2rgb(t); } return r; }` },
  { id: 'bw', name: 'Black & White', params: [R('r', 'Reds', -200, 300, 40), R('y', 'Yellows', -200, 300, 60), R('g', 'Greens', -200, 300, 40), R('c', 'Cyans', -200, 300, 60), R('b', 'Blues', -200, 300, 20), R('m', 'Magentas', -200, 300, 80), B('tint', 'Tint'), C('color', 'Tint color', '#e1d3b3')],
    glsl: `vec3 adj(vec3 c){ float x=max(c.r,max(c.g,c.b)),n=min(c.r,min(c.g,c.b)),m=c.r+c.g+c.b-x-n;
      float p=x==c.r?u_r:x==c.g?u_g:u_b, q=n==c.b?u_y:n==c.r?u_c:u_m; float v=clamp(n+(m-n)*q*.01+(x-m)*p*.01,0.,1.);
      if(!u_tint) return vec3(v); vec3 h=rgb2hsl(u_color); return hsl2rgb(vec3(h.xy,v)); }` },
  { id: 'photo', name: 'Photo Filter', params: [C('color', 'Color', '#ec8a00'), R('d', 'Density', 1, 100, 25, 1, '%'), B('keep', 'Preserve luminosity', true)],
    glsl: 'vec3 adj(vec3 c){ vec3 r=mix(c,c*u_color,u_d*.01); if(u_keep) r*=L(c)/max(L(r),1e-4); return r; }' },
  { id: 'chmix', name: 'Channel Mixer', params: (['Red', 'Green', 'Blue'] as const).flatMap((n, i) => [H(n + ' output'), ...['r', 'g', 'b'].map((k, j) => R(k + i, ['Red', 'Green', 'Blue'][j], -200, 200, i === j ? 100 : 0, 1, '%')), R('k' + i, 'Constant', -200, 200, 0, 1, '%')]).concat(B('mono', 'Monochrome')),
    glsl: 'vec3 adj(vec3 c){ vec3 r=.01*vec3(dot(c,vec3(u_r0,u_g0,u_b0))+u_k0,dot(c,vec3(u_r1,u_g1,u_b1))+u_k1,dot(c,vec3(u_r2,u_g2,u_b2))+u_k2); return u_mono?vec3(r.r):r; }' },
  { id: 'lookup', name: 'Color Lookup (.cube)', params: [{ key: 'cube', label: 'LUT file', type: 'cube', def: null }, R('amt', 'Strength', 0, 100, 100, 1, '%')],
    glsl: 'uniform sampler3D uCube; uniform float uN; vec3 adj(vec3 c){ return uN<2.?c:mix(c,texture(uCube,(c*(uN-1.)+.5)/uN).rgb,u_amt*.01); }' },
  { id: 'invert', name: 'Invert', params: [], glsl: 'vec3 adj(vec3 c){ return 1.-c; }' },
  { id: 'posterize', name: 'Posterize', params: [R('n', 'Levels', 2, 255, 4)], glsl: 'vec3 adj(vec3 c){ return min(floor(c*u_n),u_n-1.)/(u_n-1.); }' },
  { id: 'threshold', name: 'Threshold', params: [R('t', 'Level', 1, 255, 128)], glsl: 'vec3 adj(vec3 c){ return vec3(step(u_t/255.-.002,L(c))); }' },
  { id: 'gradmap', name: 'Gradient Map', mono: true, params: [{ key: 'stops', label: 'Gradient', type: 'gradient', def: [{ pos: 0, color: '#000000', alpha: 1 }, { pos: 1, color: '#ffffff', alpha: 1 }] }, B('rev', 'Reverse')],
    lut: p => x => { const [r, g, b] = gradAt(p.stops, p.rev ? 1 - x : x); return [r / 255, g / 255, b / 255]; } },
  { id: 'temperature', name: 'White Balance', params: [R('t', 'Temperature', -100, 100, 0), R('n', 'Tint', -100, 100, 0)],
    glsl: 'vec3 adj(vec3 c){ float l=L(c); vec3 r=c*(1.+vec3(u_t*.3+u_n*.12,-u_n*.25,-u_t*.35+u_n*.12)*.01); return r*(l/max(L(r),1e-4)); }' },
  { id: 'shadows', name: 'Tone (Highlights/Shadows)', params: [R('hi', 'Highlights', -100, 100, 0), R('sh', 'Shadows', -100, 100, 0), R('wh', 'Whites', -100, 100, 0), R('bl', 'Blacks', -100, 100, 0)],
    glsl: `vec3 adj(vec3 c){ float l=L(c),n=l; n+=u_sh*.004*l*pow(1.-l,2.)*4.; n+=u_hi*.004*(1.-l)*l*l*4.; n+=u_wh*.0025*l*l*l; n+=u_bl*.0025*pow(1.-l,3.);
      return clamp(c*max(n,0.)/max(l,1e-4)+(u_bl>0.?u_bl*.0008*pow(1.-l,4.):0.),0.,1.); }` },
];
export const adjustDef = (id: string) => ADJUST.find(a => a.id === id);

const N = 1024;
/** GLSL chunk defining `vec3 ADJ(vec3)` plus its uniforms. */
export function adjustShader(d: AdjustDef): string {
  const u = declare(d.params);
  return d.lut
    ? `${HSLFN}uniform sampler2D uLut; vec3 ADJ(vec3 c){ ${d.mono ? 'c=vec3(L(c));' : ''} vec3 t=(c*${N - 1}.+.5)/${N}.; return vec3(texture(uLut,vec2(t.r,.5)).r,texture(uLut,vec2(t.g,.5)).g,texture(uLut,vec2(t.b,.5)).b); }`
    : `${HSLFN}${u}${d.glsl} vec3 ADJ(vec3 c){ return clamp(adj(c),0.,1.); }`;
}
export function adjustUniforms(gl: GL, d: AdjustDef, p: Params): Record<string, Uniform> {
  if (d.lut) {
    const tex = gl.lut(p, () => {
      const f = d.lut!(p), a = new Float32Array(N * 4);
      for (let i = 0; i < N; i++) { const v = f(i / (N - 1)); a.set([v[0], v[1], v[2], 1], i * 4); }
      return a;
    }, N);
    return { uLut: { tex, w: N, h: 1 } };
  }
  const u = uniforms(d.params, p);
  if (d.id === 'lookup') {
    const c = p.cube as { n: number; data: number[] } | null;
    u.uN = c?.n ?? 0;
    u.uCube = { tex3: c
      ? gl.lut(c, () => { const a = new Float32Array(c.n ** 3 * 4); for (let i = 0; i < c.n ** 3; i++) a.set([c.data[i * 3], c.data[i * 3 + 1], c.data[i * 3 + 2], 1], i * 4); return a; }, c.n, true)
      : gl.lut(ADJUST, () => new Float32Array(4), 1, true) };
  }
  return u;
}
export function parseCube(text: string): { n: number; data: number[] } {
  let n = 0; const data: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t[0] === '#') continue;
    if (/^LUT_3D_SIZE/i.test(t)) n = +t.split(/\s+/)[1];
    else if (/^LUT_1D_SIZE/i.test(t)) throw new Error('1D LUTs are not supported; use a 3D .cube file');
    else if (/^[-+.\d]/.test(t)) { const v = t.split(/\s+/).map(Number); if (v.length >= 3) data.push(v[0], v[1], v[2]); }
  }
  if (!(n >= 2 && n <= 129) || data.length !== n ** 3 * 3 || data.some(v => !Number.isFinite(v))) throw new Error('Invalid .cube file');
  return { n, data };
}
