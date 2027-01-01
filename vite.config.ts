import { defineConfig, type Plugin } from 'vite';

/** Lists every built file so the service worker can cache the whole app on first visit. */
const precache = (): Plugin => ({
  name: 'precache', apply: 'build',
  generateBundle(_, bundle) { this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(Object.keys(bundle).filter(f => f.startsWith('assets/'))) }); },
});
// Relative base: the build works from any folder or sub-path.
export default defineConfig({ base: './', build: { target: 'es2022', chunkSizeWarningLimit: 900 }, worker: { format: 'es' }, plugins: [precache()] });
