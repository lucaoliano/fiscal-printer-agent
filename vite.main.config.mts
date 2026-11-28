import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
  build: {
    rollupOptions: {
      // La libreria della stampante carica `serialport` (modulo nativo) solo per il collegamento seriale:
      // non va incluso nel bundle.
      external: ['serialport', /^@serialport\//],
    },
  },
});
