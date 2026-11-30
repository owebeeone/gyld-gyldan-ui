import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { assistanceDev } from './server/assistance-dev.mjs';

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
  const alias = {};
  const source = process.env.GYLD_DIRECT_GLADE_WORKSPACE;
  if (!source) throw new Error('Set GYLD_DIRECT_GLADE_WORKSPACE to the Glade workspace with transient channels.');
  for (const [name, path] of Object.entries({
    '@gyld-direct/client': 'glade/client-ts/src/client.ts',
    '@gyld-direct/schema-loader': 'glade/client-ts/src/taut/schema.ts',
    '@gyld-direct/schema': 'taut/corpus/glade.ir.json',
    '@gyld-direct/glial': 'glial/src/channel.ts',
  })) {
    alias[name] = resolve(source, path);
    if (!existsSync(alias[name])) throw new Error(`Missing Glade source ${alias[name]}`);
  }
  dependencyRoots.push(resolve(source, 'glade/client-ts'), resolve(source, 'glial/src'), resolve(source, 'taut/corpus'));
  const node = process.env.GYLD_DIRECT_NODE ?? '';
  if (node && !/^ws:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/.test(node)) {
    throw new Error('GYLD_DIRECT_NODE must use ws://127.0.0.1:PORT.');
  }
  const entry = {
    name: 'gyld-glade-entry',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html.replace('name="gyldan-glade-node" content=""', `name="gyldan-glade-node" content="${node}"`),
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'direct-viewer.txt', source: 'gyldan-direct-viewer-v1\n' });
    },
  };
  if (assistance) {
    dependencyRoots.push(resolve(workspace, 'glade/client-ts'), resolve(workspace, 'taut/corpus'));
  }

  return {
    root,
    publicDir: resolve(realpathSync(resolve(dependencies, '@grythjs/desktop')), '../../public'),
    cacheDir: '.vite-cache',
    plugins: [react(), entry, assistance],
    define: { __GYLD_ASSISTANCE__: Boolean(assistance) },
    resolve: {
      alias,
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
