import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Backend (Express) address. Set API_URL when the server runs elsewhere.
const apiTarget = process.env.API_URL || 'http://localhost:5050';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
      // Uploaded pictures are served by the backend at /<file name>.
      '^/[^/]+\\.(png|jpe?g|gif|webp|avif)$': { target: apiTarget, changeOrigin: true },
    },
  },
});
