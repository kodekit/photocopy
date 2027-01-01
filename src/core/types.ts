import type { Mat3, Pt } from './geom';
import type { Selection } from './selection';

export const BLENDS = ['normal', 'dissolve', 'darken', 'multiply', 'color burn', 'linear burn', 'darker color', 'lighten', 'screen',
  'color dodge', 'linear dodge', 'lighter color', 'overlay', 'soft light', 'hard light', 'vivid light', 'linear light', 'pin light',
  'hard mix', 'difference', 'exclusion', 'subtract', 'divide', 'hue', 'saturation', 'color', 'luminosity'] as const;
/** Groups additionally support 'pass through'. */
export type Blend = typeof BLENDS[number] | 'pass through';

export type Params = Record<string, any>;
/** Grayscale mask: R channel of an opaque canvas; `outside` is the value beyond its bounds. */
export interface Mask { canvas: HTMLCanvasElement; x: number; y: number; outside: number; enabled: boolean; linked: boolean }
/** Non-destructive filter or adjustment applied to a layer's own pixels. */
export interface FilterInst { type: string; params: Params; enabled: boolean; sel?: Selection | null }
export interface GradStop { pos: number; color: string; alpha: number }
export interface FillProps {
  type: 'solid' | 'gradient'; color: string; stops: GradStop[];
  style: 'linear' | 'radial' | 'angle' | 'reflected'; angle: number; scale: number;
}
export interface TextProps {
  text: string; font: string; size: number; weight: number; italic: boolean; underline: boolean; color: string;
  align: 'left' | 'center' | 'right'; leading: number; tracking: number;
  /** Wrapping width in px; 0 = point text. */
  box: number; m: Mat3;
}
export interface PathPt { x: number; y: number; ix: number; iy: number; ox: number; oy: number }
export interface SubPath { pts: PathPt[]; closed: boolean }
export interface ShapeProps {
  type: 'rect' | 'ellipse' | 'polygon' | 'star' | 'line' | 'path';
  w: number; h: number; radius: number; sides: number; inner: number; paths: SubPath[];
  fill: string | null; stroke: string | null; strokeWidth: number; dash: number; m: Mat3;
}
export interface SmartProps { src: HTMLCanvasElement; m: Mat3 }
export type Effects = Record<string, Params & { on: boolean }>;

export type LayerKind = 'raster' | 'group' | 'text' | 'shape' | 'adjust' | 'fill' | 'smart';
/**
 * Nested objects (mask, text, filters, ...) are immutable: replace, never mutate.
 * Snapshots rely on that, so history only needs a shallow clone of every layer.
 */
export interface Layer {
  id: number; kind: LayerKind; name: string; visible: boolean; opacity: number; fill: number; blend: Blend;
  clip: boolean; lockAlpha: boolean; locked: boolean;
  x: number; y: number; canvas: HTMLCanvasElement | null;
  mask: Mask | null; children: Layer[] | null; open: boolean;
  filters: FilterInst[]; fx: Effects | null;
  text: TextProps | null; shape: ShapeProps | null; adjust: { type: string; params: Params } | null;
  fillp: FillProps | null; smart: SmartProps | null;
  /** Transient preview transform (free transform, move). Never stored in history. */
  xf?: Mat3 | null;
}
export interface Guide { axis: 'x' | 'y'; pos: number }
export interface View { scale: number; tx: number; ty: number }
export interface PtrInfo extends Pt { sx: number; sy: number; pressure: number; shift: boolean; alt: boolean; ctrl: boolean; button: number }
