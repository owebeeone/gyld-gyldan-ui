import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';

function attemptUpgrade(port, headers) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1',
      port,
      path: '/__assistance/socket',
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13',
        ...headers,
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

test('Assistance uses the viewer origin and reaches only the isolated node', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'gyld-assistance-test-'));
  const configFile = join(scratch, 'config.json');
  t.after(() => rm(scratch, { recursive: true, force: true }));

  const upgradePaths = [];
  const backend = createHttpServer();
  backend.on('upgrade', (req, socket) => {
    upgradePaths.push(req.url);
    socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => backend.close(resolve)));

  const savedConfig = process.env.GYLD_UI_ASSISTANCE_CONFIG;
  process.env.GYLD_UI_ASSISTANCE_CONFIG = configFile;
  t.after(() => {
    if (savedConfig === undefined) {
      delete process.env.GYLD_UI_ASSISTANCE_CONFIG;
    } else {
      process.env.GYLD_UI_ASSISTANCE_CONFIG = savedConfig;
    }
  });
  const nodeUrl = `ws://127.0.0.1:${backend.address().port}`;
  await writeFile(configFile, JSON.stringify({
    namespace: 'transport-test', nodeUrl,
    directoryShare: 'assist-transport-test-directory', routes: ['assist-transport-test-0'],
  }));
  const viewer = await createServer({
    root: resolve(import.meta.dirname, '..'),
    configLoader: 'native',
    cacheDir: join(scratch, 'vite-cache'),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { hmr: false, watch: null },
  });
  t.after(() => viewer.close());
  await new Promise(resolve => viewer.httpServer.listen(0, '127.0.0.1', resolve));
  const port = viewer.httpServer.address().port;
  const base = `http://127.0.0.1:${port}`;
  const socketUrl = `ws://127.0.0.1:${port}/__assistance/socket`;

  const config = await fetch(`${base}/__assistance/config`);
  assert.equal(config.status, 200);
  assert.equal((await config.json()).nodeUrl, socketUrl);
  const rejectedOrigin = await fetch(`${base}/__assistance/config`, {
    headers: { Origin: 'http://localhost:1234' },
  });
  assert.equal(rejectedOrigin.status, 403);

  const route = await fetch(`${base}/__assistance/route`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Origin: base },
    body: JSON.stringify({ generation: 'browser-generation' }),
  });
  assert.equal(route.status, 200);
  assert.deepEqual(await route.json(), {
    share: 'assist-transport-test-0',
    nodeUrl: socketUrl,
    directoryShare: 'assist-transport-test-directory',
    namespace: 'transport-test',
  });

  assert.equal(await attemptUpgrade(port, { Origin: 'http://localhost:1234' }), 404);
  assert.equal(await attemptUpgrade(port, { Host: 'example.test', Origin: 'http://example.test' }), 404);
  assert.deepEqual(upgradePaths, []);
  assert.equal(await attemptUpgrade(port, { Origin: base }), 101);
  assert.deepEqual(upgradePaths, ['/']);
});
