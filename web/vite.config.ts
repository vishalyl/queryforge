import { defineConfig, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

// The API accepts writes only from its own origin. Requests made by this dev server's own page are
// presented as such; an Origin from anywhere else is passed on unchanged and refused.
const OWN = ['http://127.0.0.1:8201', 'http://localhost:8201'];
const api: ProxyOptions = {
  target: 'http://127.0.0.1:8101',
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on('proxyReq', (out, req) => {
      if (req.headers.origin && OWN.includes(req.headers.origin)) out.setHeader('origin', 'http://127.0.0.1:8101');
    });
  },
};

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 8201,
    strictPort: true,
    proxy: { '/api': api },
    fs: { allow: ['..'] },
  },
  preview: { host: '127.0.0.1', port: 8201, proxy: { '/api': api } },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
