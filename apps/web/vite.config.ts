import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const apiTarget = process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:3001';
const port = Number(process.env.VITE_PORT ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    // GitHub Codespaces serves forwarded ports under *.app.github.dev (behind GitHub sign-in).
    allowedHosts: ['.app.github.dev'],
    // ws: the local agent may connect through the dev server.
    proxy: { '/api': { target: apiTarget, changeOrigin: false, ws: true } },
  },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
