// Exercise the Glade viewer in Chrome using a manual viewer credential.
// DevTools fulfills bundled asset requests from disk at a loopback origin.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { evaluatePage, waitFor, withChrome } from './chrome-test.mjs';

const [workspace, address, keyFile, chrome, scratch] = process.argv.slice(2);
const ui = fileURLToPath(new URL('../', import.meta.url));
const entry = await mkdtemp(join(scratch, 'direct-browser-'));
const assets = join(entry, 'built');
const modulePath = (path, root = workspace) => JSON.stringify(join(root, path).replaceAll('\\', '/'));
const html = join(entry, 'index.html');
const provision = { node: address, key: [...await readFile(keyFile)] };
await symlink(await realpath(join(ui, 'node_modules')), join(entry, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
await writeFile(html, `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
<script>window.gyldCatalogProvision = ${JSON.stringify(provision)}</script>
<div id="root"></div><script type="module" src="./renderer.ts"></script>`);
await writeFile(join(entry, 'renderer.ts'), `
  import { boot } from ${modulePath('src/boot.tsx', ui)};
  import { directCatalogFactory } from ${modulePath('src/direct-catalog.ts', ui)};
  import { GladeClient } from ${modulePath('glade/client-ts/src/client.ts')};
  import { loadSchema } from ${modulePath('glade/client-ts/src/taut/schema.ts')};
  import { TransientChannelSession } from ${modulePath('glial/src/channel.ts')};
  import schema from ${modulePath('taut/corpus/glade.ir.json')};
  const provision = window.gyldCatalogProvision;
  delete window.gyldCatalogProvision;
  const factory = directCatalogFactory(provision.node, 'ws-gyldan', new Uint8Array(provision.key),
    () => new GladeClient(loadSchema(schema), crypto.randomUUID()),
    carrier => new TransientChannelSession(carrier));
  void boot(document.getElementById('root'), factory);
`);
await build({
  root: entry,
  configFile: join(ui, 'vite.config.mjs'),
  configLoader: 'native',
  base: './',
  logLevel: 'error',
  build: { outDir: assets, rollupOptions: { input: html } },
});
const staticFiles = new Map();
const types = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
]);
for (const path of await readdir(assets, { recursive: true })) {
  const mime = types.get(extname(path));
  if (!mime) continue;
  const url = `/${path.replaceAll('\\', '/')}`;
  staticFiles.set(url, { mime, body: (await readFile(join(assets, path))).toString('base64') });
}
assert.ok(staticFiles.has('/index.html'), 'The browser fixture needs a bundled entry');

const origin = 'http://localhost:41517';
const failures = [];
const diagnostics = [];
const ws = [];
let binarySent = 0;
let binaryReceived = 0;
let upgraded = false;
await withChrome(chrome, join(entry, 'chrome-'), async page => {
  page.observe('Runtime.exceptionThrown', ({ exceptionDetails }) =>
    diagnostics.push(exceptionDetails.exception?.description ?? exceptionDetails.text));
  page.observe('Log.entryAdded', ({ entry }) => {
    if (entry.level === 'error') diagnostics.push(entry.text);
  });
  page.observe('Network.responseReceived', ({ response }) => {
    if (/^https?:/.test(response.url) && response.remoteIPAddress) failures.push('Network HTTP response');
  });
  page.observe('Network.webSocketCreated', ({ url }) => ws.push(new URL(url).href));
  page.observe('Network.webSocketHandshakeResponseReceived', ({ response }) => { upgraded = response.status === 101; });
  page.observe('Network.webSocketFrameSent', ({ response }) => { if (response.opcode === 2) binarySent++; });
  page.observe('Network.webSocketFrameReceived', ({ response }) => { if (response.opcode === 2) binaryReceived++; });
  page.observe('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      const url = new URL(request.url);
      const asset = url.origin === origin && request.method === 'GET' && !url.search && staticFiles.get(url.pathname);
      if (!asset) {
        failures.push(`Unexpected browser request to ${url.origin}${url.pathname}`);
        await page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
        return;
      }
      await page.send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, body: asset.body,
        responseHeaders: [{ name: 'Content-Type', value: asset.mime }],
      });
    } catch (error) {
      failures.push(error.message);
    }
  });
  await page.send('Network.enable');
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Browser.setPermission', {
    permission: { name: 'loopback-network' }, setting: 'granted', origin,
  });
  await page.send('Fetch.enable', { patterns: [{ urlPattern: 'http*://*' }] });
  await page.send('Page.navigate', { url: `${origin}/index.html` });
  const click = label => evaluatePage(page, `(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.innerText === ${JSON.stringify(label)} && !b.disabled);
    if (!button) return false;
    button.click();
    return true;
  })()`);
  const body = () => evaluatePage(page, 'document.body?.innerText ?? ""');
  let lastView = '';
  try {
    await waitFor('a live toolbar through direct Glade', async () => {
      lastView = await body();
      return lastView.includes('Direct Glade project');
    }, 12_000);
    await waitFor('the live Documents action', () => click('Open live Documents'));
    await waitFor('the previously saved Gyldan record', async () =>
      (await body()).includes('Saved over the direct Glade socket'));
  } catch (error) {
    throw new Error([error.message, lastView,
      `Glade sockets ${ws.length}, upgraded ${upgraded}, binary frames ${binarySent} sent and ${binaryReceived} received`,
      ...failures, ...diagnostics].filter(Boolean).join('\n'));
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(ws, [new URL(address).href]);
  assert.ok(upgraded && binarySent > 0 && binaryReceived > 0, 'The renderer must exchange Glade frames');
});
console.log('Chrome read live Gyldan data on one Glade socket with locally fulfilled assets.');
