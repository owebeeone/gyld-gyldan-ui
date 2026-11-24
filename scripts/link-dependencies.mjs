import { access, readFile, realpath, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const link = fileURLToPath(new URL('../node_modules', import.meta.url));
const required = [
  '.bin/tsc',
  '.bin/vite',
  '@grythjs/desktop/package.json',
  '@grythjs/plugin-api/package.json',
  '@grythjs/plugin-settings/package.json',
  '@owebeeone/glade-decl/package.json',
  '@owebeeone/glial-runtime/package.json',
  '@owebeeone/grip-core/dist/index.d.ts',
  '@owebeeone/grip-react/dist/index.d.ts',
  '@vitejs/plugin-react/package.json',
  'react/package.json',
  'react-dom/package.json',
];

async function linkDependencies(directory) {
  const app = await realpath(directory);
  const manifest = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
  if (manifest.name !== 'chopstitch-ui') {
    throw new Error('Choose the chopstitch-ui directory in the dependency workzone.');
  }
  const dependencies = join(app, 'node_modules');
  for (const entry of required) {
    try {
      await access(join(dependencies, entry));
    } catch {
      throw new Error(`Install the ChopStitch dependencies and build its GRIP packages first. Missing ${entry}.`);
    }
  }
  const target = await realpath(dependencies);
  try {
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error;
    }
    const current = await realpath(link).catch(() => undefined);
    if (current !== target) {
      throw new Error(`The existing ${link} points elsewhere. Choose that checkout or move the existing path before setup.`);
    }
  }
  console.log(`Using dependencies from ${target}`);
}

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length > 0) {
  console.error('Usage: npm run setup -- /path/to/chopstitch-ui');
  process.exitCode = 1;
} else {
  try {
    await linkDependencies(directory);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
