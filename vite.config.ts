import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    // Off by default to keep the deploy folder small; `SOURCEMAP=true npm run build` for debugging.
    sourcemap: process.env.SOURCEMAP === 'true',
    chunkSizeWarningLimit: 1600,
  },
  server: {
    host: true,
    allowedHosts: [process.env.RAILWAY_PUBLIC_DOMAIN].filter(Boolean) as string[],
    port: 5173,
  },
  preview: {
    port: 4173,
  },
});
