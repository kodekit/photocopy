import type { Params } from '../core/types';
import type { Uniform } from './gl';
import { rgb } from '../core/color';

export interface ParamDef {
  key: string; label: string; type: 'range' | 'select' | 'color' | 'bool' | 'curves' | 'levels' | 'gradient' | 'cube' | 'section' | 'font';
  def?: any; min?: number; max?: number; step?: number; unit?: string; options?: readonly string[];
}
export const R = (key: string, label: string, min: number, max: number, def: number, step = 1, unit = ''): ParamDef => ({ key, label, type: 'range', min, max, def, step, unit });
export const B = (key: string, label: string, def = false): ParamDef => ({ key, label, type: 'bool', def });
export const C = (key: string, label: string, def: string): ParamDef => ({ key, label, type: 'color', def });
export const O = (key: string, label: string, options: readonly string[], def = options[0]): ParamDef => ({ key, label, type: 'select', options, def });
export const H = (label: string): ParamDef => ({ key: '', label, type: 'section' });

export const defaults = (ps: ParamDef[]): Params => Object.fromEntries(ps.filter(p => p.key).map(p => [p.key, structuredClone(p.def)]));
/** Scalar params are exposed to GLSL as u_<key>. */
export const declare = (ps: ParamDef[]) => ps.map(p =>
  p.type === 'range' ? `uniform float u_${p.key};` : p.type === 'bool' ? `uniform bool u_${p.key};` : p.type === 'select' ? `uniform int u_${p.key};` : p.type === 'color' ? `uniform vec3 u_${p.key};` : '').join('');
export function uniforms(ps: ParamDef[], v: Params): Record<string, Uniform> {
  const o: Record<string, Uniform> = {};
  for (const p of ps) {
    const x = v[p.key] ?? p.def, k = 'u_' + p.key;
    if (p.type === 'range') o[k] = +x;
    else if (p.type === 'bool') o[k] = !!x;
    else if (p.type === 'select') o[k] = { int: Math.max(0, p.options!.indexOf(x)) };
    else if (p.type === 'color') o[k] = rgb(x).map(c => c / 255);
  }
  return o;
}
