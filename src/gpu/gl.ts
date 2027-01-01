import type { Mat3, Rect } from '../core/geom';
import { intersect, union } from '../core/geom';
import { imageData } from '../core/pixels';

export interface Tex { tex: WebGLTexture; w: number; h: number }
export interface Target extends Tex { fbo: WebGLFramebuffer; fmt: Fmt }
/** 'mip' is 8-bit with a full mip chain, for results that get minified on screen. */
export type Fmt = 'f16' | 'u8' | 'seed' | 'mip';
export type Uniform = number | boolean | number[] | Tex | { m3: Mat3 } | { int: number } | { tex3: WebGLTexture } | { utex: Tex };
interface Prog { p: WebGLProgram; loc: Map<string, WebGLUniformLocation | null> }
interface Cached extends Tex { mip: boolean; used: number; dirty: Rect | null; bytes: number; red: boolean }
export type Sampling = 'nearest' | 'linear' | 'mip';

const VERT = `#version 300 es
uniform vec4 uRect; uniform vec2 uTgt; out vec2 vUV;
void main(){ vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1); vUV=c; vec2 p=uRect.xy+c*uRect.zw; gl_Position=vec4(p/uTgt*2.-1.,0.,1.); }`;
export const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp usampler2D;
in vec2 vUV;
`;

/** Thin WebGL2 layer: programs, pooled render targets and a canvas->texture cache. Row 0 is always the top row. */
export class GL {
  readonly gl: WebGL2RenderingContext;
  readonly maxSize: number;
  readonly float: boolean;
  private progs = new Map<string, Prog>();
  private pool: (Target & { free: boolean; used: number })[] = [];
  private cache = new Map<HTMLCanvasElement, Cached>();
  private samplers: Record<Sampling, WebGLSampler>;
  frame = 0;
  lost = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available. Enable hardware acceleration or use a current browser.');
    this.gl = gl;
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.float = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.bindVertexArray(gl.createVertexArray());
    const S = (min: number, mag: number) => {
      const s = gl.createSampler()!;
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, min); gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, mag);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return s;
    };
    this.samplers = { nearest: S(gl.NEAREST, gl.NEAREST), linear: S(gl.LINEAR, gl.LINEAR), mip: S(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR) };
  }

  private program(frag: string): Prog {
    let pr = this.progs.get(frag);
    if (pr) return pr;
    const { gl } = this, p = gl.createProgram()!;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error('Shader: ' + gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n'));
      gl.attachShader(p, s);
    };
    sh(gl.VERTEX_SHADER, VERT); sh(gl.FRAGMENT_SHADER, HEAD + (/\bout uvec4\b/.test(frag) ? '' : 'out vec4 o;\n') + frag);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('Link: ' + gl.getProgramInfoLog(p));
    pr = { p, loc: new Map() };
    this.progs.set(frag, pr);
    return pr;
  }

  /** Draw a quad. `rect` is in target pixels; `dst` null draws to the screen. */
  draw(dst: Target | null, frag: string, u: Record<string, Uniform | undefined>, opt: { rect?: Rect; blend?: 'over' | 'atop' | null; sampling?: Record<string, Sampling> } = {}) {
    const { gl } = this, { p, loc } = this.program(frag);
    const W = dst ? dst.w : this.canvas.width, H = dst ? dst.h : this.canvas.height, r = opt.rect ?? { x: 0, y: 0, w: W, h: H };
    gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
    gl.viewport(0, 0, W, H);
    const L = (n: string) => { let l = loc.get(n); if (l === undefined) loc.set(n, l = gl.getUniformLocation(p, n)); return l; };
    gl.uniform4f(L('uRect'), r.x, r.y, r.w, r.h); gl.uniform2f(L('uTgt'), W, H);
    let unit = 0;
    for (const k in u) {
      const v = u[k], l = L(k);
      if (v === undefined || !l) continue;
      if (typeof v === 'number') gl.uniform1f(l, v);
      else if (typeof v === 'boolean') gl.uniform1i(l, v ? 1 : 0);
      else if (Array.isArray(v)) {
        if (v.length === 2) gl.uniform2fv(l, v); else if (v.length === 3) gl.uniform3fv(l, v); else if (v.length === 4) gl.uniform4fv(l, v); else gl.uniform1fv(l, v);
      } else if ('m3' in v) gl.uniformMatrix3fv(l, true, v.m3);
      else if ('int' in v) gl.uniform1i(l, v.int);
      else {
        gl.activeTexture(gl.TEXTURE0 + unit);
        if ('tex3' in v) { gl.bindTexture(gl.TEXTURE_3D, v.tex3); gl.bindSampler(unit, this.samplers.linear); }
        else if ('utex' in v) { gl.bindTexture(gl.TEXTURE_2D, v.utex.tex); gl.bindSampler(unit, this.samplers.nearest); }
        else { gl.bindTexture(gl.TEXTURE_2D, v.tex); gl.bindSampler(unit, this.samplers[opt.sampling?.[k] ?? 'linear']); }
        gl.uniform1i(l, unit++);
      }
    }
    if (opt.blend) {
      gl.enable(gl.BLEND);
      if (opt.blend === 'over') gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      else gl.blendFuncSeparate(gl.DST_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    } else gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // ---- render targets ----
  target(w: number, h: number, fmt: Fmt = 'f16', clear = true): Target {
    const { gl } = this;
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (fmt === 'f16' && !this.float) fmt = 'u8';
    let t = this.pool.find(t => t.free && t.w === w && t.h === h && t.fmt === fmt);
    if (!t) {
      const tex = gl.createTexture()!, fbo = gl.createFramebuffer()!;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, fmt === 'mip' ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1, fmt === 'f16' ? gl.RGBA16F : fmt === 'seed' ? gl.RGBA16UI : gl.RGBA8, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      t = { tex, fbo, w, h, fmt, free: false, used: 0 };
      this.pool.push(t);
    }
    t.free = false; t.used = this.frame;
    if (clear && fmt !== 'seed') this.clear(t);
    return t;
  }
  mipmap(t: Tex) { const { gl } = this; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.generateMipmap(gl.TEXTURE_2D); }
  clear(t: Target) { const { gl } = this; gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  release(...ts: (Target | null | undefined)[]) { for (const t of ts) { const e = t && this.pool.find(p => p.tex === t.tex); if (e) { e.free = true; e.used = this.frame; } } }
  /** Copy a region between same-format targets (used to read the backdrop while drawing on it). */
  blit(src: Target, dst: Target, r: Rect) {
    const { gl } = this;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst.fbo);
    gl.blitFramebuffer(r.x, r.y, r.x + r.w, r.y + r.h, r.x, r.y, r.x + r.w, r.y + r.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }
  /** Read premultiplied target content as straight-alpha 8-bit pixels. */
  read(t: Tex, r: Rect = { x: 0, y: 0, w: t.w, h: t.h }): ImageData {
    const { gl } = this, u = this.target(r.w, r.h, 'u8', false);
    this.draw(u, 'uniform sampler2D uTex; uniform vec2 uOff; void main(){ vec4 c=texelFetch(uTex,ivec2(gl_FragCoord.xy+uOff),0); o=c.a>0.?vec4(c.rgb/c.a,c.a):vec4(0); }', { uTex: t, uOff: [r.x, r.y] });
    const d = new ImageData(r.w, r.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, u.fbo);
    gl.readPixels(0, 0, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(d.data.buffer));
    this.release(u);
    return d;
  }

  // ---- canvas textures ----
  /** Mark canvas pixels as changed. Omit the rect for the whole canvas. */
  touch(c: HTMLCanvasElement, r?: Rect) {
    const t = this.cache.get(c);
    if (t) t.dirty = union(t.dirty, r ? intersect(r, { x: 0, y: 0, w: t.w, h: t.h }) : { x: 0, y: 0, w: t.w, h: t.h });
    this.versions.set(c, this.version(c) + 1);
  }
  private versions = new WeakMap<HTMLCanvasElement, number>();
  version(c: HTMLCanvasElement) { return this.versions.get(c) ?? 0; }

  texture(c: HTMLCanvasElement, mip = false, red = false): Tex {
    const { gl } = this;
    if (c.width > this.maxSize || c.height > this.maxSize) throw new Error(`Layer exceeds this GPU's ${this.maxSize}px limit`);
    let t = this.cache.get(c);
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !red);
    const int = red ? gl.R8 : gl.RGBA8, fmt = red ? gl.RED : gl.RGBA;
    if (!t || t.red !== red) {
      if (t) gl.deleteTexture(t.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, int, fmt, gl.UNSIGNED_BYTE, c);
      t = { tex, w: c.width, h: c.height, mip: false, used: 0, dirty: null, bytes: c.width * c.height * (red ? 1 : 4) * 1.34, red };
      this.cache.set(c, t);
    } else if (t.dirty && t.dirty.w > 0 && t.dirty.h > 0) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      const r = t.dirty;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, fmt, gl.UNSIGNED_BYTE, imageData(c, r));
      t.mip = false;
    }
    t.dirty = null;
    if (mip && !t.mip) { gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.generateMipmap(gl.TEXTURE_2D); t.mip = true; }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    t.used = this.frame;
    return t;
  }
  private bytesTex = new WeakMap<Uint8Array, Tex>();
  private reg = new FinalizationRegistry<WebGLTexture>(t => this.gl.deleteTexture(t));
  /** Single-channel texture from raw bytes (selections). Cached by array identity. */
  bytes(data: Uint8Array, w: number, h: number): Tex {
    let t = this.bytesTex.get(data);
    if (!t) {
      const { gl } = this, tex = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      this.bytesTex.set(data, t = { tex, w, h });
      this.reg.register(data, tex);
    }
    return t;
  }
  private arrTex = new WeakMap<object, WebGLTexture>();
  /** 1D (h=1) or 3D float lookup table, cached by owner identity. */
  lut(owner: object, data: () => Float32Array, n: number, d3 = false): WebGLTexture {
    let t = this.arrTex.get(owner);
    if (!t) {
      const { gl } = this;
      t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0);
      if (d3) { gl.bindTexture(gl.TEXTURE_3D, t); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, n, n, n, 0, gl.RGBA, gl.FLOAT, data()); }
      else { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, n, 1, 0, gl.RGBA, gl.FLOAT, data()); }
      this.arrTex.set(owner, t);
      this.reg.register(owner, t);
    }
    return t;
  }

  /** Free textures and targets that have not been used recently. */
  endFrame() {
    this.frame++;
    let total = 0;
    for (const t of this.cache.values()) total += t.bytes;
    for (const [c, t] of this.cache) if (this.frame - t.used > (total > 1.5e9 ? 2 : 600)) { this.gl.deleteTexture(t.tex); this.cache.delete(c); }
    this.pool = this.pool.filter(t => {
      if (!t.free || this.frame - t.used < 30) return true;
      this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fbo);
      return false;
    });
  }
}
