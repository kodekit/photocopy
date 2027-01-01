import { BLENDS } from '../core/types';

/** GLSL for B(cb, cs) of each blend mode on straight colors, per the PDF/W3C compositing definitions. */
const HSL = `
float lum(vec3 c){return dot(c,vec3(.3,.59,.11));}
vec3 clipC(vec3 c){float l=lum(c),n=min(c.r,min(c.g,c.b)),x=max(c.r,max(c.g,c.b));
 if(n<0.)c=l+(c-l)*l/max(l-n,1e-6); if(x>1.)c=l+(c-l)*(1.-l)/max(x-l,1e-6); return c;}
vec3 setLum(vec3 c,float l){return clipC(c+l-lum(c));}
float sat(vec3 c){return max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b));}
vec3 setSat(vec3 c,float s){float n=min(c.r,min(c.g,c.b)),d=sat(c);return d>0.?(c-n)*s/d:vec3(0);}
`;
const per = (e: string) => `vec3 r; for(int i=0;i<3;i++){ float b=cb[i],s=cs[i]; r[i]=${e}; } return r;`;
const BURN = 'b>=1.?1.:s<=0.?0.:1.-min(1.,(1.-b)/s)', DODGE = 'b<=0.?0.:s>=1.?1.:min(1.,b/(1.-s))';
const BODY: Record<string, string> = {
  normal: 'return cs;', dissolve: 'return cs;',
  darken: 'return min(cb,cs);', multiply: 'return cb*cs;', lighten: 'return max(cb,cs);', screen: 'return cb+cs-cb*cs;',
  'color burn': per(BURN), 'color dodge': per(DODGE),
  'linear burn': 'return max(cb+cs-1.,0.);', 'linear dodge': 'return min(cb+cs,1.);',
  'darker color': 'return lum(cb)<lum(cs)?cb:cs;', 'lighter color': 'return lum(cb)>lum(cs)?cb:cs;',
  overlay: per('b<=.5?2.*b*s:1.-2.*(1.-b)*(1.-s)'), 'hard light': per('s<=.5?2.*b*s:1.-2.*(1.-b)*(1.-s)'),
  'soft light': per('s<=.5?b-(1.-2.*s)*b*(1.-b):b+(2.*s-1.)*((b<=.25?((16.*b-12.)*b+4.)*b:sqrt(b))-b)'),
  'vivid light': per('s<=.5?(s<=0.?(b>=1.?1.:0.):1.-min(1.,(1.-b)/(2.*s))):(s>=1.?(b<=0.?0.:1.):min(1.,b/(2.*(1.-s))))'),
  'linear light': 'return clamp(cb+2.*cs-1.,0.,1.);', 'pin light': per('s<=.5?min(b,2.*s):max(b,2.*s-1.)'),
  'hard mix': 'return step(vec3(.9999),cb+cs);', difference: 'return abs(cb-cs);', exclusion: 'return cb+cs-2.*cb*cs;',
  subtract: 'return max(cb-cs,0.);', divide: per('s<=0.?(b<=0.?0.:1.):min(1.,b/s)'),
  hue: 'return setLum(setSat(cs,sat(cb)),lum(cb));', saturation: 'return setLum(setSat(cb,sat(cs)),lum(cb));',
  color: 'return setLum(cs,lum(cb));', luminosity: 'return setLum(cb,lum(cs));',
};
for (const b of BLENDS) if (!BODY[b]) throw new Error('Missing blend ' + b);

export const blendFn = (mode: string, name = 'B') => `${name === 'B' ? HSL : ''}vec3 ${name}(vec3 cb,vec3 cs){ ${BODY[mode] ?? BODY.normal} }\n`;
/** Composite straight (cs, as) over premultiplied backdrop b. */
export const COMPOSE = `
vec4 compose(vec4 b,vec3 cs,float as,bool atop){
  vec3 cb=b.a>0.?clamp(b.rgb/b.a,0.,1.):vec3(0);
  vec3 m=B(cb,cs);
  if(atop) return vec4((1.-as)*b.rgb+as*b.a*m,b.a);
  return vec4((1.-as)*b.rgb+as*((1.-b.a)*cs+b.a*m),as+b.a*(1.-as));
}
float hash(vec2 p){ uvec2 q=uvec2(ivec2(floor(p)))*uvec2(1597334673u,3812015801u); uint n=(q.x^q.y)*1597334673u; n^=n>>15; n*=2246822519u; n^=n>>13; return float(n)/4294967295.; }
`;
