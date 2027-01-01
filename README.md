# Photocopy

A layered image editor that runs entirely in your browser. No ads, no tracking, no accounts, no uploads: files never leave your computer, and the page's security policy blocks requests to any other site. After the first visit it works offline.

## Run it

Needs Node 22 or newer and a browser with WebGL2 (current Chrome, Edge, Firefox or Safari). Same steps on Debian and macOS:

    npm ci
    npm run build
    npm run preview     # http://localhost:4173

`npm run dev` starts a live-reloading development server. `dist/` is a plain static site that can be hosted from any folder; use HTTPS (or localhost) so offline mode works.

## What it does

- **Files**: opens PSD, PNG, JPEG, WebP, GIF, AVIF, BMP and SVG (whatever the browser decodes). Saves `.photocopy` projects (everything stays editable), PSD, PNG, JPEG, WebP. Unsaved work is autosaved in the browser and offered again after a crash.
- **Layers**: groups, masks, clipping, 27 blend modes, adjustment layers, smart filters, smart objects, layer styles, text, shapes, fills.
- **Tools**: move, marquee, lasso, magic wand, quick selection, crop and straighten, brush (pressure, symmetry, smoothing, custom tips), pencil, eraser, clone, healing, spot removal, dodge, burn, sponge, blur, sharpen, smudge, liquify, gradient, bucket, pen, text, shapes, free transform with perspective.
- **Edits**: content-aware fill, raw-style Develop panel, curves, levels, `.cube` color tables and about 50 filters and adjustments.

## Getting around

Press **Ctrl/Cmd+K** to find any command. Scroll pans, Ctrl/Cmd+scroll zooms, Space drags the canvas, right-click a layer for its menu. Shortcuts follow Photoshop where the browser allows it; browsers keep Ctrl+T, Ctrl+N and Ctrl+W for themselves, so use Ctrl+Alt+T (transform), Ctrl+Alt+N (new) and Alt+W (close).

## Limits

- 8 bits per channel, sRGB only. 16-bit and CMYK PSDs are converted, without color profiles.
- No camera RAW, HEIC or TIFF. No AI background removal.
- One style per text layer. Layer styles on groups and nested editing of smart objects are not supported.
- PSD features that have no equivalent are listed when a file is opened or saved, so check that message before overwriting an original.
- Large images need memory and a real GPU. The maximum side is 16384 px or the GPU's limit, whichever is lower.
