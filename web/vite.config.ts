import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2023' },
  server: { port: 4821, proxy: Object.fromEntries(['/api', '/media', '/mcp'].map(p => [p, 'http://localhost:4820'])) },
});
