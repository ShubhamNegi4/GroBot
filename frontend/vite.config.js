import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Use the authenticated Express routes in development. The Vercel build
// uses the matching same-origin functions configured by vercel.json.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    open: false,
    proxy: {
      '/db-api': { target: 'http://127.0.0.1:5000', changeOrigin: true },
      '/cloud-api': { target: 'http://127.0.0.1:5000', changeOrigin: true },
    },
  },
});
