import { defineConfig } from 'vitest/config';

// Material Color Utilities (src/material/scheme.ts) imports a few of its own files without the
// `.js` extension, which Node's ESM loader refuses and Metro accepts: let Vite resolve it instead.
export default defineConfig({
  test: {
    pool: 'threads',
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
});
