import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// En développement, Vite sert l'interface et relaie /api vers le backend.
export default defineConfig({
  plugins: [react()],
  server: { port: 5174, proxy: { '/api': 'http://127.0.0.1:4100' } },
});
