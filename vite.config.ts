import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-pdf': ['pdf-lib'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
  server: {
    port: 3680,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3681',
        changeOrigin: true,
      },
    },
  },
});
