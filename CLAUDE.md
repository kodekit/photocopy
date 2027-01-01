# Photocopy: project memory

Browser image editor (Photopea alternative). Promise to users: no ads, no tracking, nothing uploaded. Keep the CSP in `index.html` at `'self'`.

## Commands
- `npm run dev`, `npm run typecheck`, `npm run build`, `npm run preview` (port 4173)
- `npm test`: Playwright against the production build. It reuses a server already on 4173, so rebuild first if one is running. One test: `npx playwright test -g "name"`. Screenshots go to `test-results/shots/`. `BROWSER=firefox|webkit` switches engine (needs `npx playwright install <engine>`).

## Working rules
- No pull requests; each version gets its own branch. Target Debian 13 and macOS (Intel).
- No migration or compatibility code for older project files unless asked.
- One runtime dependency (`ag-psd`, loaded on demand), no UI framework. Ask before adding more.
- US spelling in code and UI. Plain wording, no decorative icons.

## Architecture
- `src/core`: documents, selections, strokes, text and shape rasterizing, inpainting. No UI.
- `src/gpu`: `gl.ts` (programs, targets, canvas-to-texture cache), `compositor.ts` (the one renderer for screen, export and thumbnails), `filters.ts`/`adjust.ts`/`effects.ts` (GLSL plus parameter definitions; UI forms are generated from these).
- `src/ops.ts`: every document operation. `src/tools`: pointer tools. `src/io`: PSD, `.photocopy`, autosave. `src/ui`: panels, menus (`commands.ts` holds all commands and shortcuts).
- `window.photocopy = { app, cmd, ops, autosave }` is the scripting and test hook.

## Rules that break things if ignored
- CPU canvases are the truth; textures are a cache. After drawing into a layer canvas in place call `app.comp.g.touch(canvas, rect)`.
- History stores shallow layer clones plus tile patches. Nested objects (`text`, `fx`, `adjust`, `filters`...) must be replaced, never mutated. End each operation with `app.commit(label)`.
- Compositing is premultiplied RGBA16F; row 0 is the top row everywhere.
- Fragment shaders write `o`; the `o` output is left out when a shader declares its own `out uvec4`.
- Re-rendering a layer row during a double click drops the `dblclick`, and the list does not redraw while a rename field is open.
- Service worker lookups use `ignoreVary`; without it offline module loads fail on servers that send `Vary: Origin`.

## Adding things
- Filter or adjustment: add an entry to `FILTERS` or `ADJUST`; menus, dialogs, smart filters and tests pick it up. If its defaults change nothing, add it to the list in `tests/render.spec.ts`.
- Command: `add(id, label, fn, { sc })` in `src/ui/commands.ts`, then reference its id in a menu. `tests/more.spec.ts` runs it and checks undo.

## Status
0.1.0. Not done: 16-bit color, color management, RAW/HEIC/TIFF, mixed text styles, group layer styles, nested smart object editing. Speed has only been measured with software rendering, never on a real GPU. CI runs the suite in Chromium, Firefox and WebKit.
