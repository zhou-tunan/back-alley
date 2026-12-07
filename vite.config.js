import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the production build runs from any sub-path (GitHub Pages project sites, local file
  // previews of `dist/`). Runtime asset URLs go through `import.meta.env.BASE_URL`.
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
