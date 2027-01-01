const names = new Set(['sans-serif', 'serif', 'monospace', 'cursive', 'system-ui', 'Arial', 'Helvetica Neue', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Trebuchet MS', 'Impact', 'Avenir Next', 'Futura', 'Didot', 'Menlo', 'DejaVu Sans', 'DejaVu Serif', 'Liberation Sans', 'Noto Sans', 'Noto Serif', 'Cantarell']);
export const fontList = () => [...names].sort((a, b) => a.localeCompare(b));
/** Installed families, after the browser's own permission prompt. Nothing leaves the machine. */
export async function loadSystemFonts() { try { const fs = await (window as unknown as { queryLocalFonts(): Promise<{ family: string }[]> }).queryLocalFonts(); for (const f of fs) names.add(f.family); } catch { /* permission denied */ } }
export async function loadFontFile(f: File): Promise<string> { const n = f.name.replace(/\.[^.]+$/, '').replace(/["\\]/g, ''), face = new FontFace(n, await f.arrayBuffer()); await face.load(); document.fonts.add(face); names.add(n); return n; }
