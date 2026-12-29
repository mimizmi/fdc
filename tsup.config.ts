import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    main: 'src/main/index.ts',
    preload: 'src/preload/index.ts',
    'engine-entry': 'src/main/headless-entry.ts',
  },
  outDir: 'dist-electron',
  format: ['cjs'],
  outExtension() {
    return { js: '.cjs' };
  },
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  splitting: false,
  external: [
    'electron',
    'electron-updater',
    '@duckdb/node-api',
    /^@duckdb\/.*/,
  ],
});
