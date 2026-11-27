import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { assistanceDev } from './server/assistance-dev.mjs';
import { gyldGateway } from './server/gateway.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const sharedPackages = [
  '@grythjs/desktop',
  '@grythjs/plugin-api',
  '@grythjs/plugin-settings',
  '@owebeeone/glade-decl',
  '@owebeeone/glial-runtime',
  '@owebeeone/grip-core',
  '@owebeeone/grip-react',
];

export default defineConfig(({ command, isPreview }) => {
  const dependencies = realpathSync(resolve(root, 'node_modules'));
  const workspace = resolve(dependencies, '../..');
  const assistance = command === 'serve' && !isPreview ? assistanceDev(process.env, workspace) : undefined;
  const dependencyRoots = sharedPackages.map((name) => realpathSync(resolve(dependencies, name)));
  if (assistance) {
    dependencyRoots.push(resolve(workspace, 'glade/client-ts'), resolve(workspace, 'taut/corpus'));
  }

  return {
    root,
    cacheDir: '.vite-cache',
    plugins: [react(), gyldGateway(process.env), assistance],
    define: { __GYLD_ASSISTANCE__: Boolean(assistance) },
    resolve: {
      dedupe: ['react', 'react-dom', ...sharedPackages],
    },
    optimizeDeps: {
      // The dependency scan follows lazy imports before the dev flag is applied.
      exclude: [
        '@owebeeone/grip-react',
        '@viz-js/viz', // Already bundled ESM, loaded only when a diagram renders.
        ...(assistance ? [] : ['@gyld-assistance/client', '@gyld-assistance/loader', '@gyld-assistance/schema']),
      ],
    },
    server: {
      fs: { allow: [root, dependencies, ...dependencyRoots] },
      watch: { ignored: ['**/.vite-cache/**'] },
    },
  };
});
