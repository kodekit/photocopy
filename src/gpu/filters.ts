import type { FilterInst, Params } from '../core/types';
import type { Rect } from '../core/geom';
import type { GL, Target, Tex, Uniform } from './gl';
import { ADJUST, adjustShader, adjustUniforms } from './adjust';
import { B, C, H, O, R, declare, uniforms, type ParamDef } from './params';

/** Runs passes over same-sized targets in layer-local pixels. */
export class FilterCtx {
  constructor(readonly g: GL, readonly w: number, readonly h: number, /** original layer box */ readonly box: Rect) {}
  /** `glsl` must define `vec4 fx(vec2 p)` where p is a pixel position; colors are premultiplied. */
  pass(src: Tex, glsl: string, u: Record<string, Uniform> = {}): Target {
    const t = this.g.target(this.w, this.h, 'f16', false);
    this.g.draw(t, LIB + glsl + '\nvoid main(){ o=fx(gl_FragCoord.xy); }', { uTex: src, uSize: [this.w, this.h], uBox: [this.box.x, this.box.y, this.box.w, this.box.h], ...u });
    return t;
  }
  /** Separable Gaussian. Large radii run on a reduced copy, so cost is roughly constant. */
  blur(src: Tex, sigma: number): Target {
    const { g } = this;
    if (sigma < 0.05) return this.pass(src, 'vec4 fx(vec2 p){ return S(p); }');
    let f = 1, cur: Tex = src, own: Target | null = null, w = src.w, h = src.h;
    while (sigma / f > 6 && Math.min(w, h) > 8) {
      w = Math.ceil(w / 2); h = Math.ceil(h / 2); f *= 2;
      const t = g.target(w, h, 'f16', false);
      g.draw(t, 'uniform sampler2D uTex; void main(){ vec2 d=.5/vec2(textureSize(uTex,0)); o=.25*(texture(uTex,vUV+d)+texture(uTex,vUV-d)+texture(uTex,vUV+vec2(d.x,-d.y))+texture(uTex,vUV+vec2(-d.x,d.y))); }', { uTex: cur });
      g.release(own); own = t; cur = t;
    }
    const s = sigma / f;
    for (const d of [[1, 0], [0, 1]]) {
      const t = g.target(w, h, 'f16', false);
      g.draw(t, `uniform sampler2D uTex; uniform vec2 uDir; uniform float uS; void main(){ vec2 d=uDir/vec2(textureSize(uTex,0)); vec4 a=texture(uTex,vUV); float n=1.; int r=int(ceil(uS*3.));
        for(int i=1;i<=r;i+=2){ float x=float(i),w0=exp(-x*x/(2.*uS*uS)),w1=i+1<=r?exp(-(x+1.)*(x+1.)/(2.*uS*uS)):0.,W=w0+w1,off=x+w1/W; a+=W*(texture(uTex,vUV+d*off)+texture(uTex,vUV-d*off)); n+=2.*W; } o=a/n; }`, { uTex: cur, uDir: d, uS: s });
      g.release(own); own = t; cur = t;
    }
    if (w === this.w && h === this.h) return own!;
    const t = g.target(this.w, this.h, 'f16', false);
    // Bicubic B-spline upsampling hides the reduced grid.
    g.draw(t, `uniform sampler2D uTex; void main(){ vec2 z=vec2(textureSize(uTex,0)),p=vUV*z-.5,f=fract(p); p-=f; vec2 f2=f*f,f3=f2*f,w0=(1.-3.*f+3.*f2-f3)/6.,w1=(4.-6.*f2+3.*f3)/6.,w3=f3/6.,w2=1.-w0-w1-w3,s0=w0+w1,s1=w2+w3;
      vec2 a=(p-.5+w1/s0)/z,b=(p+1.5+w3/s1)/z; o=s0.y*(s0.x*texture(uTex,a)+s1.x*texture(uTex,vec2(b.x,a.y)))+s1.y*(s0.x*texture(uTex,vec2(a.x,b.y))+s1.x*texture(uTex,b)); }`, { uTex: cur });
    g.release(own);
    return t;
  }
}
const LIB = `
uniform sampler2D uTex; uniform vec2 uSize; uniform vec4 uBox;
vec4 S(vec2 p){ return texture(uTex,p/uSize); }
vec3 U(vec4 c){ return c.a>0.?c.rgb/c.a:vec3(0); }
vec4 P(vec3 c,float a){ return vec4(clamp(c,0.,1.)*a,a); }
float lu(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
vec2 mid(){ return uBox.xy+uBox.zw*.5; }
float hash(vec2 p,uint s){ uvec2 q=uvec2(ivec2(floor(p)))*uvec2(1597334673u,3812015801u); uint n=(q.x^q.y^(s*2654435769u))*1597334673u; n^=n>>15; n*=2246822519u; n^=n>>13; n*=3266489917u; n^=n>>16; return float(n)/4294967295.; }
float noise(vec2 p,uint s){ vec2 i=floor(p),f=fract(p); f=f*f*f*(f*(f*6.-15.)+10.); return mix(mix(hash(i,s),hash(i+vec2(1,0),s),f.x),mix(hash(i+vec2(0,1),s),hash(i+1.,s),f.x),f.y); }
float fbm(vec2 p,uint s){ float a=.5,v=0.; for(int i=0;i<7;i++){ v+=a*noise(p,s+uint(i)); p*=2.03; a*=.5; } return v/.992; }
`;

export interface FilterDef {
  id: string; name: string; cat: string; params: ParamDef[];
  glsl?: string;
  run?: (c: FilterCtx, src: Tex, p: Params) => Target;
  /** How far the result can spread beyond the layer, in px. */
  pad?: (p: Params) => number;
}
const ctr = [R('cx', 'Center X', 0, 100, 50, 1, '%'), R('cy', 'Center Y', 0, 100, 50, 1, '%')];
const CTR = 'vec2 ctr(){ return uBox.xy+uBox.zw*vec2(u_cx,u_cy)*.01; }';
const RAD = 'radians(u_angle)';
/** out = f(blurred, original) */
const withBlur = (sigma: (p: Params) => number, glsl: string) => (c: FilterCtx, src: Tex, p: Params, ps: ParamDef[]) => {
  const b = c.blur(src, sigma(p)), t = c.pass(src, 'uniform sampler2D uBlur; vec4 Bl(vec2 p){ return texture(uBlur,p/uSize); }' + declare(ps) + glsl, { uBlur: b, ...uniforms(ps, p) });
  c.g.release(b);
  return t;
};
const F = (cat: string, id: string, name: string, params: ParamDef[], body: string | ReturnType<typeof withBlur>, pad?: (p: Params) => number): FilterDef =>
  typeof body === 'string' ? { cat, id, name, params, glsl: body, pad } : { cat, id, name, params, run: (c, s, p) => body(c, s, p, params), pad };

export const FILTERS: FilterDef[] = [
  F('Develop', 'develop', 'Develop (Raw-style)', [
    H('Light'), R('ev', 'Exposure', -5, 5, 0, .01), R('con', 'Contrast', -100, 100, 0), R('hi', 'Highlights', -100, 100, 0), R('sh', 'Shadows', -100, 100, 0), R('wh', 'Whites', -100, 100, 0), R('bl', 'Blacks', -100, 100, 0),
    H('Color'), R('temp', 'Temperature', -100, 100, 0), R('tint', 'Tint', -100, 100, 0), R('vib', 'Vibrance', -100, 100, 0), R('sat', 'Saturation', -100, 100, 0),
    H('Effects'), R('cla', 'Clarity', -100, 100, 0), R('haze', 'Dehaze', -100, 100, 0), R('vig', 'Vignette', -100, 100, 0), R('grain', 'Grain', 0, 100, 0)],
    withBlur(() => 24, `vec4 fx(vec2 p){ vec4 s=S(p); if(s.a<=0.) return s; vec3 c=U(s); float bl=lu(U(Bl(p)));
      c=pow(c,vec3(2.2))*exp2(u_ev); c*=1.+vec3(u_temp*.35+u_tint*.1,-u_tint*.25,-u_temp*.4+u_tint*.1)*.01;
      c=pow(max(c,0.),vec3(1./2.2)); float e=exp2(u_ev/2.2); bl=clamp(bl*e,0.,1.); float l=lu(c);
      float shm=pow(1.-smoothstep(0.,.65,bl),1.),him=smoothstep(.35,1.,bl);
      c*=exp2(u_sh*.012*shm+u_hi*.009*him); l=lu(c);
      c+=u_cla*.006*(l-bl*exp2(u_sh*.012*shm+u_hi*.009*him))*(1.-abs(2.*clamp(l,0.,1.)-1.)*.6);
      c=(c-.5)*(1.+u_con*.006)+.5; c=(c-max(-u_bl,0.)*.0015+max(u_bl,0.)*.0015*(1.-c))/(1.-u_wh*.0025-max(-u_bl,0.)*.0015);
      if(u_haze!=0.){ float t=u_haze*.01; c=t>0.?(c-.35*t*(1.-.5*bl))/(1.-.35*t):mix(c,vec3(.8),-t*.6); }
      c=clamp(c,0.,1.); l=lu(c); float sa=max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));
      c=mix(vec3(l),c,(1.+u_vib*.01*(1.-sa))*(1.+u_sat*.01));
      vec2 q=(p-mid())/(uBox.zw*.5); c*=1.+u_vig*.01*smoothstep(.4,1.9,dot(q,q));
      c+=(hash(p,7u)+hash(p,9u)-1.)*u_grain*.0025*(1.-.5*l); return P(c,s.a); }`)),

  F('Blur', 'gauss', 'Gaussian Blur', [R('r', 'Radius', 0, 250, 5, .1, 'px')], ((c, s, p) => c.blur(s, p.r)) as ReturnType<typeof withBlur>, p => p.r * 3),
  F('Blur', 'motion', 'Motion Blur', [R('angle', 'Angle', -180, 180, 0, 1, '°'), R('d', 'Distance', 1, 500, 20, 1, 'px')],
    `vec4 fx(vec2 p){ vec2 d=vec2(cos(${RAD}),-sin(${RAD}))*u_d; int n=int(clamp(u_d,2.,160.)); vec4 a=vec4(0); float j=u_d>160.?hash(p,3u)-.5:0.; for(int i=0;i<n;i++) a+=S(p+d*((float(i)+.5+j)/float(n)-.5)); return a/float(n); }`, p => p.d / 2),
  F('Blur', 'radial', 'Radial Blur', [O('mode', 'Method', ['Spin', 'Zoom']), R('amt', 'Amount', 1, 100, 10), ...ctr],
    CTR + `vec4 fx(vec2 p){ vec2 c=ctr(),d=p-c; vec4 a=vec4(0); float j=hash(p,3u)-.5; for(int i=0;i<64;i++){ float t=(float(i)+.5+j)/64.-.5; vec2 q; if(u_mode==0){ float r=t*u_amt*.0175; q=mat2(cos(r),sin(r),-sin(r),cos(r))*d; } else q=d*(1.+t*u_amt*.01); a+=S(c+q); } return a/64.; }`),
  F('Blur', 'lens', 'Lens Blur (Bokeh)', [R('r', 'Radius', 1, 100, 15, 1, 'px'), R('hl', 'Highlight boost', 0, 100, 30), O('shape', 'Iris', ['Circle', 'Hexagon'])],
    `vec4 fx(vec2 p){ vec4 a=vec4(0); float n=0.,rot=hash(p,5u)*.6; for(int i=0;i<180;i++){ float r=sqrt((float(i)+.5)/180.),t=float(i)*2.39996+rot; if(u_shape==1){ float k=mod(t,1.0472)-.5236; r*=.866/cos(k); }
      vec4 s=S(p+u_r*r*vec2(cos(t),sin(t))); float w=1.+u_hl*.2*pow(lu(s.rgb),6.); a+=s*w; n+=w; } return a/n; }`, p => p.r),
  F('Blur', 'tilt', 'Tilt-Shift', [R('r', 'Blur', 1, 60, 12, 1, 'px'), R('pos', 'Focus position', 0, 100, 50, 1, '%'), R('size', 'Focus size', 0, 100, 15, 1, '%'), R('soft', 'Transition', 1, 100, 25, 1, '%'), R('angle', 'Angle', -90, 90, 0, 1, '°')],
    `vec4 fx(vec2 p){ vec2 n=vec2(sin(${RAD}),cos(${RAD})); float d=abs(dot(p-uBox.xy-uBox.zw*vec2(.5,u_pos*.01),n))/uBox.w*100.; float r=u_r*smoothstep(0.,1.,(d-u_size*.5)/u_soft); if(r<.3) return S(p); vec4 a=vec4(0); float w=0.,j=hash(p,2u)*6.28; for(int i=0;i<90;i++){ float q=sqrt((float(i)+.5)/90.),t=float(i)*2.39996+j; a+=S(p+r*q*vec2(cos(t),sin(t))); w+=1.; } return a/w; }`),
  F('Blur', 'surface', 'Surface Blur', [R('r', 'Radius', 1, 50, 8, 1, 'px'), R('t', 'Threshold', 1, 128, 20)],
    `vec4 fx(vec2 p){ vec4 c=S(p),a=c; float n=1.,k=255./u_t; for(int i=0;i<140;i++){ float r=sqrt((float(i)+.5)/140.)*u_r,t=float(i)*2.39996; vec4 s=S(p+r*vec2(cos(t),sin(t))); vec3 d=abs(s.rgb-c.rgb); float w=max(0.,1.-max(d.r,max(d.g,d.b))*k); a+=s*w; n+=w; } return a/n; }`),

  F('Sharpen', 'unsharp', 'Unsharp Mask', [R('amt', 'Amount', 1, 500, 80, 1, '%'), R('r', 'Radius', .1, 100, 1.5, .1, 'px'), R('t', 'Threshold', 0, 255, 0)],
    withBlur(p => p.r, 'vec4 fx(vec2 p){ vec4 s=S(p); vec3 c=U(s),d=c-U(Bl(p)); d*=smoothstep(u_t-1.,u_t+1.,abs(lu(d))*255.+(u_t<1.?1.:0.)); return P(c+d*u_amt*.01,s.a); }')),
  F('Sharpen', 'smart', 'Smart Sharpen', [R('amt', 'Amount', 1, 300, 100, 1, '%'), R('noise', 'Protect noise', 0, 100, 20)],
    `vec4 fx(vec2 p){ vec4 s=S(p); vec3 c=U(s),n=U(S(p+vec2(0,-1))),e=U(S(p+vec2(1,0))),w=U(S(p+vec2(-1,0))),b=U(S(p+vec2(0,1))); vec3 mn=min(c,min(min(n,e),min(w,b))),mx=max(c,max(max(n,e),max(w,b)));
      vec3 k=sqrt(clamp(min(mn,1.-mx)/max(mx,1e-3),0.,1.))*-.2*min(u_amt*.01,1.); vec3 r=(c+(n+e+w+b)*k)/(1.+4.*k); float g=smoothstep(0.,.0015*u_noise,lu(mx-mn)+1e-5); return P(c+(r-c)*g*max(1.,u_amt*.01),s.a); }`),
  F('Sharpen', 'highpass', 'High Pass', [R('r', 'Radius', .1, 250, 10, .1, 'px')], withBlur(p => p.r, 'vec4 fx(vec2 p){ vec4 s=S(p); return P(U(s)-U(Bl(p))+.5,s.a); }')),

  F('Noise', 'noise', 'Add Noise', [R('amt', 'Amount', 0, 200, 15, .5, '%'), B('mono', 'Monochromatic', true), B('gauss', 'Gaussian', true), R('seed', 'Seed', 0, 999, 1)],
    `float n(vec2 p,uint k){ uint s=uint(u_seed)*8u+k; float a=hash(p,s); if(!u_gauss) return a*2.-1.; return sqrt(-2.*log(max(a,1e-6)))*cos(6.2832*hash(p,s+4u))*.5; }
     vec4 fx(vec2 p){ vec4 s=S(p); vec3 r=vec3(n(p,0u)); if(!u_mono) r=vec3(r.x,n(p,1u),n(p,2u)); return P(U(s)+r*u_amt*.01,s.a); }`),
  F('Noise', 'median', 'Median', [R('r', 'Radius', 1, 6, 2, 1, 'px')],
    'vec4 fx(vec2 p){ int r=int(u_r); float n=0.; vec4 lo=vec4(0),hi=vec4(1); for(int y=-r;y<=r;y++) for(int x=-r;x<=r;x++) if(x*x+y*y<=r*r+1) n+=1.; for(int i=0;i<9;i++){ vec4 m=(lo+hi)*.5,c=vec4(0); for(int y=-r;y<=r;y++) for(int x=-r;x<=r;x++) if(x*x+y*y<=r*r+1) c+=step(S(p+vec2(x,y)),m); bvec4 g=greaterThan(c,vec4(n*.5)); hi=mix(hi,m,vec4(g)); lo=mix(m,lo,vec4(g)); } vec4 v=(lo+hi)*.5; v.rgb=min(v.rgb,v.a); return v; }'),
  F('Noise', 'denoise', 'Reduce Noise', [R('l', 'Luminance', 0, 100, 40), R('c', 'Color', 0, 100, 60), R('d', 'Preserve detail', 0, 100, 50)],
    `vec3 yc(vec3 c){ float y=lu(c); return vec3(y,c.b-y,c.r-y); } vec4 fx(vec2 p){ vec4 s=S(p); vec3 c=yc(U(s)),a=vec3(0),n=vec3(0); float sl=.002+u_l*.0025*(1.2-u_d*.01),sc=.002+u_c*.004; for(int i=-3;i<=3;i++) for(int j=-3;j<=3;j++){ vec2 o2=vec2(i,j)*1.5; vec3 q=yc(U(S(p+o2))),m=yc(U(S(p+o2*.7))); float g=exp(-dot(o2,o2)*.06); vec3 d=q-c,e=(q+m)*.5-c; vec3 w=g*exp(-vec3(e.x*e.x/(sl*sl*2.),vec2(dot(d.yz,d.yz)+e.x*e.x*.3)/(sc*sc*2.))); a+=w*q; n+=w; } a/=n; a=vec3(mix(c.x,a.x,min(1.,u_l*.1)),mix(c.yz,a.yz,min(1.,u_c*.1))); vec3 r; r.b=a.y+a.x; r.r=a.z+a.x; r.g=(a.x-.299*r.r-.114*r.b)/.587; return P(r,s.a); }`),

  F('Distort', 'twirl', 'Twirl', [R('angle', 'Angle', -999, 999, 90, 1, '°'), R('r', 'Radius', 1, 200, 100, 1, '%'), ...ctr],
    CTR + `vec4 fx(vec2 p){ vec2 d=p-ctr(); float R=min(uBox.z,uBox.w)*.005*u_r,l=length(d); if(l<R){ float k=1.-l/R,a=-${RAD}*k*k; d=mat2(cos(a),sin(a),-sin(a),cos(a))*d; } return S(ctr()+d); }`),
  F('Distort', 'bulge', 'Pinch / Bulge', [R('amt', 'Amount', -100, 100, 50), R('r', 'Radius', 1, 200, 100, 1, '%'), ...ctr],
    CTR + 'vec4 fx(vec2 p){ vec2 d=p-ctr(); float R=min(uBox.z,uBox.w)*.005*u_r,l=length(d)/R; if(l<1.&&l>0.) d*=pow(sin(l*1.5708),u_amt*.01); return S(ctr()+d); }'),
  F('Distort', 'wave', 'Wave', [R('ax', 'Amplitude X', 0, 200, 10, 1, 'px'), R('ay', 'Amplitude Y', 0, 200, 0, 1, 'px'), R('lx', 'Wavelength', 2, 1000, 120, 1, 'px'), R('ph', 'Phase', 0, 360, 0, 1, '°')],
    'vec4 fx(vec2 p){ vec2 q=p-uBox.xy; float k=6.2832/u_lx,f=radians(u_ph); return S(p+vec2(u_ax*sin(q.y*k+f),u_ay*sin(q.x*k+f))); }', p => Math.max(p.ax, p.ay)),
  F('Distort', 'ripple', 'Ripple', [R('amt', 'Amount', 0, 100, 10, 1, 'px'), R('s', 'Size', 2, 200, 30, 1, 'px')],
    'vec4 fx(vec2 p){ return S(p+u_amt*(vec2(noise(p/u_s,1u),noise(p/u_s,2u))*2.-1.)); }', p => p.amt),
  F('Distort', 'polar', 'Polar Coordinates', [O('mode', 'Mode', ['Rectangular to Polar', 'Polar to Rectangular'])],
    'vec4 fx(vec2 p){ vec2 q=(p-uBox.xy)/uBox.zw; if(u_mode==0){ vec2 d=(q-.5)*2.; q=vec2(fract(atan(d.x,-d.y)/6.28319+.5),length(d)); if(q.y>1.) return vec4(0); } else { float a=(q.x-.5)*6.28319; q=.5+.5*q.y*vec2(sin(a),-cos(a)); } return S(uBox.xy+clamp(q*uBox.zw,vec2(.5),uBox.zw-.5)); }'),
  F('Distort', 'lenscorr', 'Lens Correction', [R('k', 'Distortion', -100, 100, 0), R('z', 'Scale', 50, 200, 100, 1, '%'), R('ca', 'Chromatic aberration', -100, 100, 0), R('v', 'Vignette', -100, 100, 0)],
    'vec4 fx(vec2 p){ vec2 h=uBox.zw*.5,d=(p-mid())/length(h)/(u_z*.01); float r=dot(d,d); vec2 e=d*(1.+u_k*.005*r)*length(h); float c=u_ca*.0001; vec4 a=S(mid()+e),x=S(mid()+e*(1.+c)),y=S(mid()+e*(1.-c)); vec3 q=vec3(U(x).r,U(a).g,U(y).b)*(1.+u_v*.01*r); return P(q,a.a); }'),

  F('Pixelate', 'mosaic', 'Mosaic', [R('s', 'Cell size', 2, 200, 12, 1, 'px')],
    'vec4 fx(vec2 p){ vec2 c=floor((p-uBox.xy)/u_s)*u_s+uBox.xy; vec4 a=vec4(0); for(int i=0;i<8;i++) for(int j=0;j<8;j++) a+=S(min(c+(vec2(i,j)+.5)*u_s*.125,uBox.xy+uBox.zw-.5)); return a/64.; }'),
  F('Pixelate', 'crystal', 'Crystallize', [R('s', 'Cell size', 3, 200, 16, 1, 'px')],
    'vec4 fx(vec2 p){ vec2 g=floor(p/u_s),b=p; float m=1e9; for(int i=-1;i<2;i++) for(int j=-1;j<2;j++){ vec2 c=g+vec2(i,j); vec2 q=(c+vec2(hash(c,1u),hash(c,2u)))*u_s; float d=distance(q,p); if(d<m){ m=d; b=q; } } vec4 a=vec4(0); for(int i=0;i<12;i++){ float t=float(i)*2.4; a+=S(b+sqrt(float(i)/12.)*u_s*.35*vec2(cos(t),sin(t))); } return a/12.; }'),
  F('Pixelate', 'halftone', 'Halftone', [R('s', 'Dot size', 2, 100, 8, 1, 'px'), R('angle', 'Angle', 0, 90, 45, 1, '°'), O('mode', 'Mode', ['Mono', 'Color'])],
    `vec3 cell(vec2 p,float a){ mat2 m=mat2(cos(a),sin(a),-sin(a),cos(a)); vec2 q=m*p/u_s,c=(floor(q)+.5)*u_s; return vec3(transpose(m)*c,length(fract(q)-.5)); } float dot1(float v,float d){ float r=sqrt(clamp(1.-v,0.,1.))*.72; return smoothstep(r+.7/u_s,r-.7/u_s,d); }
     vec4 fx(vec2 p){ vec4 s=S(p); float a=${RAD}; if(u_mode==0){ vec3 c=cell(p,a); return P(vec3(1.-dot1(lu(U(S(c.xy))),c.z)),s.a); } vec3 r; for(int i=0;i<3;i++){ vec3 c=cell(p,a+float(i)*.5236); r[i]=1.-dot1(U(S(c.xy))[i],c.z); } return P(r,s.a); }`),

  F('Stylize', 'emboss', 'Emboss', [R('angle', 'Angle', -180, 180, 135, 1, '°'), R('h', 'Height', 1, 20, 2, 1, 'px'), R('amt', 'Amount', 1, 500, 100, 1, '%')],
    `vec4 fx(vec2 p){ vec2 d=vec2(cos(${RAD}),-sin(${RAD}))*u_h*.5; vec4 s=S(p); return P(vec3(.5+(lu(U(S(p-d)))-lu(U(S(p+d))))*u_amt*.01),s.a); }`),
  F('Stylize', 'edges', 'Find Edges', [R('amt', 'Strength', 10, 500, 100, 1, '%'), B('inv', 'Dark background')],
    'vec4 fx(vec2 p){ vec3 a=U(S(p+vec2(-1,-1))),b=U(S(p+vec2(0,-1))),c=U(S(p+vec2(1,-1))),d=U(S(p+vec2(-1,0))),e=U(S(p+vec2(1,0))),f=U(S(p+vec2(-1,1))),g=U(S(p+vec2(0,1))),h=U(S(p+vec2(1,1))); vec3 x=c+2.*e+h-a-2.*d-f,y=f+2.*g+h-a-2.*b-c,r=sqrt(x*x+y*y)*u_amt*.01; return P(u_inv?r:1.-r,S(p).a); }'),
  F('Stylize', 'oil', 'Oil Paint', [R('r', 'Brush size', 1, 10, 4, 1, 'px'), R('v', 'Vividness', 0, 100, 20)],
    'vec4 fx(vec2 p){ int r=int(u_r); float n=float((r+1)*(r+1)),best=1e9; vec4 res=vec4(0); for(int k=0;k<4;k++){ vec2 s=vec2(k%2==0?-1:1,k<2?-1:1); vec4 m=vec4(0); vec3 q=vec3(0); for(int i=0;i<=r;i++) for(int j=0;j<=r;j++){ vec4 c=S(p+vec2(i,j)*s); m+=c; q+=c.rgb*c.rgb; } m/=n; q=abs(q/n-m.rgb*m.rgb); float v=q.r+q.g+q.b; if(v<best){ best=v; res=m; } } vec3 c=U(res); return P(mix(vec3(lu(c)),c,1.+u_v*.01),res.a); }'),
  F('Stylize', 'glow', 'Glow / Bloom', [R('r', 'Radius', 1, 200, 30, 1, 'px'), R('amt', 'Amount', 0, 200, 60, 1, '%'), R('t', 'Threshold', 0, 100, 50, 1, '%')],
    (c, s, p, ps) => {
      const h = c.pass(s, 'uniform float uT; vec4 fx(vec2 p){ vec4 s=S(p); return s*smoothstep(uT-.15,uT+.15,lu(U(s))); }', { uT: p.t / 100 }), b = c.blur(h, p.r);
      const t = c.pass(s, 'uniform sampler2D uBlur;' + declare(ps) + 'vec4 fx(vec2 p){ vec4 s=S(p); vec3 b=clamp(texture(uBlur,p/uSize).rgb*u_amt*.01,0.,1.),c=U(s); return P(c+b-c*b,s.a); }', { uBlur: b, ...uniforms(ps, p) });
      c.g.release(h, b);
      return t;
    }),
  F('Stylize', 'vignette', 'Vignette', [R('amt', 'Amount', -100, 100, -50), R('mid', 'Midpoint', 0, 100, 50), R('f', 'Feather', 1, 100, 50), C('color', 'Color', '#000000')],
    'vec4 fx(vec2 p){ vec4 s=S(p); vec2 q=(p-mid())/(uBox.zw*.5); float r=length(q)/1.414,m=u_mid*.01,k=smoothstep(m-u_f*.005,m+u_f*.005+.01,r); vec3 c=U(s); return P(u_amt<0.?mix(c,u_color,-u_amt*.01*k):c+(1.-c)*u_amt*.01*k,s.a); }'),
  F('Stylize', 'rgbsplit', 'Chromatic Shift', [R('d', 'Distance', 0, 100, 6, .5, 'px'), R('angle', 'Angle', -180, 180, 0, 1, '°')],
    `vec4 fx(vec2 p){ vec2 d=vec2(cos(${RAD}),-sin(${RAD}))*u_d; vec4 a=S(p-d),b=S(p),c=S(p+d); float al=max(a.a,max(b.a,c.a)); return vec4(a.r,b.g,c.b,al); }`, p => p.d),
  F('Stylize', 'scan', 'Scanlines', [R('s', 'Spacing', 2, 50, 4, 1, 'px'), R('amt', 'Opacity', 0, 100, 40, 1, '%')],
    'vec4 fx(vec2 p){ vec4 s=S(p); return vec4(s.rgb*(1.-u_amt*.01*(.5+.5*cos(6.2832*p.y/u_s))),s.a); }'),

  F('Render', 'clouds', 'Clouds', [R('s', 'Scale', 5, 2000, 250, 1, 'px'), R('seed', 'Seed', 0, 999, 1), R('con', 'Contrast', 0, 300, 120, 1, '%'), C('a', 'Color A', '#1d3557'), C('b', 'Color B', '#f1faee')],
    'vec4 fx(vec2 p){ vec2 q=(p-uBox.xy)/u_s; float n=fbm(q,uint(u_seed)*8u); n=clamp((n-.5)*u_con*.02+.5,0.,1.); return vec4(mix(u_a,u_b,n),1.); }'),
  F('Render', 'grid', 'Checker / Grid', [R('s', 'Cell size', 2, 500, 32, 1, 'px'), R('line', 'Line width (0 = checker)', 0, 50, 0, 1, 'px'), C('a', 'Color A', '#ffffff'), C('b', 'Color B', '#cccccc')],
    'vec4 fx(vec2 p){ vec2 q=p-uBox.xy,c=floor(q/u_s); float k=u_line>0.?max(step(mod(q.x,u_s),u_line),step(mod(q.y,u_s),u_line)):mod(c.x+c.y,2.); return vec4(mix(u_a,u_b,k),1.); }'),

  F('Other', 'chromakey', 'Chroma Key', [C('color', 'Key color', '#00b140'), R('t', 'Tolerance', 0, 100, 25), R('f', 'Softness', 1, 100, 15), R('spill', 'Spill removal', 0, 100, 60)],
    'vec2 cc(vec3 c){ return vec2(-.169*c.r-.331*c.g+.5*c.b,.5*c.r-.419*c.g-.081*c.b); } vec4 fx(vec2 p){ vec4 s=S(p); vec3 c=U(s); float d=distance(cc(c),cc(u_color)),t=u_t*.006,k=smoothstep(t,t+u_f*.005,d); vec3 h=u_color; if(h.g>=h.r&&h.g>=h.b) c.g=mix(c.g,min(c.g,max(c.r,c.b)),u_spill*.01); else if(h.b>=h.r) c.b=mix(c.b,min(c.b,max(c.r,c.g)),u_spill*.01); return P(c,s.a*k); }'),
  F('Other', 'minmax', 'Maximum / Minimum', [O('mode', 'Mode', ['Maximum (spread white)', 'Minimum (spread black)']), R('r', 'Radius', 1, 12, 2, 1, 'px')],
    'vec4 fx(vec2 p){ int r=int(u_r); vec4 s=S(p); vec3 a=U(s); for(int y=-r;y<=r;y++) for(int x=-r;x<=r;x++) if(x*x+y*y<=r*r){ vec3 c=U(S(p+vec2(x,y))); a=u_mode==0?max(a,c):min(a,c); } return P(a,s.a); }'),
  F('Other', 'offset', 'Offset (Wrap)', [R('x', 'Horizontal', -100, 100, 50, 1, '%'), R('y', 'Vertical', -100, 100, 50, 1, '%')],
    'vec4 fx(vec2 p){ vec2 d=floor(vec2(u_x,u_y)*.01*uBox.zw); return S(uBox.xy+mod(p-uBox.xy-d,uBox.zw)); }'),
  ...ADJUST.map((a): FilterDef => ({
    id: 'adj:' + a.id, name: a.name, cat: 'Adjust', params: a.params,
    run: (c, s, p) => c.pass(s, adjustShader(a) + 'vec4 fx(vec2 p){ vec4 s=S(p); return s.a>0.?vec4(ADJ(clamp(U(s),0.,1.))*s.a,s.a):s; }', adjustUniforms(c.g, a, p)),
  })),
];
const byId = new Map(FILTERS.map(f => [f.id, f]));
export const filterDef = (id: string) => byId.get(id);

/** Padding per side [l,t,r,b]. Sides on or beyond the document edge are clamped instead, so full-bleed photos keep solid edges. */
export function filterPad(fs: FilterInst[], r: Rect, docW: number, docH: number): [number, number, number, number] {
  let n = 0;
  for (const f of fs) if (f.enabled) n += Math.ceil(filterDef(f.type)?.pad?.(f.params) ?? 0);
  n = Math.min(n, 1000);
  return [r.x <= 0 ? 0 : n, r.y <= 0 ? 0 : n, r.x + r.w >= docW ? 0 : n, r.y + r.h >= docH ? 0 : n];
}

/** Apply filters to `src` (already padded). `org` is the document position of its top-left corner. Consumes src. */
export function runFilters(g: GL, src: Target, fs: FilterInst[], box: Rect, org: { x: number; y: number }): Target {
  const c = new FilterCtx(g, src.w, src.h, box);
  let cur = src;
  for (const f of fs) {
    const d = filterDef(f.type);
    if (!f.enabled || !d) continue;
    let out = d.run ? d.run(c, cur, f.params) : c.pass(cur, declare(d.params) + d.glsl, uniforms(d.params, f.params));
    if (f.sel) {
      const m = g.target(src.w, src.h, 'f16', false);
      g.draw(m, 'uniform sampler2D uA,uB,uSel; uniform vec2 uOrg; void main(){ ivec2 p=ivec2(gl_FragCoord.xy),q=p+ivec2(uOrg); ivec2 z=textureSize(uSel,0); float k=(q.x<0||q.y<0||q.x>=z.x||q.y>=z.y)?0.:texelFetch(uSel,q,0).r; o=mix(texelFetch(uA,p,0),texelFetch(uB,p,0),k); }',
        { uA: cur, uB: out, uSel: g.bytes(f.sel.data, f.sel.w, f.sel.h), uOrg: [org.x, org.y] });
      g.release(out);
      out = m;
    }
    g.release(cur);
    cur = out;
  }
  return cur;
}
