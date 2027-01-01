import { inpaint } from '../core/inpaint';
self.onmessage = (e: MessageEvent<{ id: number; px: Uint8ClampedArray; w: number; h: number; mask: Uint8Array }>) => {
  const { id, px, w, h, mask } = e.data;
  const out = inpaint(px, w, h, mask);
  (self as unknown as Worker).postMessage({ id, px: out }, [out.buffer]);
};
