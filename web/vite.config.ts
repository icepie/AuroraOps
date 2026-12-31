import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import legacy from '@vitejs/plugin-legacy';
import tailwindcss from '@tailwindcss/vite';

const apiTarget = process.env.AURORAOPS_API_TARGET ?? 'http://127.0.0.1:8000';
const proxy = { '^/admin/': { target: apiTarget, ws: true } };

export default defineConfig({
  base: '/',
  plugins: [
    react(),
    tailwindcss(),
    legacy({
      targets: ['Chrome >= 87', 'Edge >= 88', 'Firefox >= 115', 'Safari >= 15', 'not IE 11'],
      modernTargets: ['Chrome >= 87', 'Edge >= 88', 'Firefox >= 115', 'Safari >= 15'],
      modernPolyfills: true,
    }),
  ],
  // Align CSS lowering target with legacy Chromium 87+ (Kylin / UOS) so `100vh`
  // fallbacks and legacy-compatible syntax are preserved in the compiled bundle.
  build: {
    cssTarget: ['chrome87', 'edge88', 'firefox115', 'safari15'],
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react-vendor', test: /node_modules[\\/](react|react-dom|react-router-dom|scheduler)[\\/]/, priority: 30 },
            { name: 'tanstack', test: /node_modules[\\/]@tanstack[\\/]/, priority: 25 },
            { name: 'radix', test: /node_modules[\\/]@radix-ui[\\/]/, priority: 20 },
            { name: 'xterm', test: /node_modules[\\/]@xterm[\\/]/, priority: 20 },
            { name: 'sugar-high', test: /node_modules[\\/]sugar-high[\\/]/, priority: 20 },
            { name: 'excel-export', test: /node_modules[\\/]write-excel-file[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
  server: { host: '127.0.0.1', proxy },
  preview: { host: '127.0.0.1', proxy },
});
