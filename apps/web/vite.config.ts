import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Production: apps/server serves dist/ and injects the session token into the meta tag.
// Dev: run the server on 5317 and `npm run dev -w apps/web`; copy the token from the server-served page if needed.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: { host: '127.0.0.1', proxy: { '/api': { target: 'http://127.0.0.1:5317', changeOrigin: false } } },
});
