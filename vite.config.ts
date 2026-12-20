import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Deux pages : la vue 3D (index.html) et l'atelier de thèmes (atelier.html).
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        atelier: resolve(import.meta.dirname, 'atelier.html'),
      },
    },
  },
});
