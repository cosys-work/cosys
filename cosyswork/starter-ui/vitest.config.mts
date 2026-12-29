import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Each view is compiled as its own app compiles it: the phone's for NativeScript, the rest for a page.
 * `inline` sends Solid through Vite, which picks its browser build. Node would pick the server build,
 * where writing a signal changes nothing; `test/solid.test.ts` fails if that happens.
 */
const phone = /\/ui\/src\/phone\/.*\.tsx$/;

export default defineConfig({
  plugins: [
    solid({ refresh: false, include: [/\.tsx$/, /\.rx$/], exclude: [phone], solid: { generate: 'dom', hydratable: false } }),
    solid({ refresh: false, include: [phone], solid: { generate: 'universal', hydratable: false, moduleName: '@nativescript-community/solid-js' } }),
  ],
  resolve: {
    // The binding's own renderer runs here. The native views it would put on a phone do not.
    alias: {
      dominative: fileURLToPath(new URL('test/no-native-views.ts', import.meta.url)),
      ws: createRequire(import.meta.url).resolve('ws'), // the relay is a server, and wants the one for Node
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'jsdom',
    server: { deps: { inline: [/solid-js/, /@solidjs/, /@nativescript-community/, /@reactivescript/] } },
  },
});
