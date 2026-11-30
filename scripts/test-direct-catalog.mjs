import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DirectCatalogSession, directCatalogFactory } from '../src/direct-catalog.ts';

const [workspace, address, keyFile, applicationKeyFile] = process.argv.slice(2);
const source = path => import(pathToFileURL(join(workspace, path)).href);
const [{ GladeClient }, { loadSchema }, { TransientChannelSession }, schemaSource, key, applicationKey] = await Promise.all([
  source('glade/client-ts/src/client.ts'),
  source('glade/client-ts/src/taut/schema.ts'),
  source('glial/src/channel.ts'),
  readFile(join(workspace, 'taut/corpus/glade.ir.json'), 'utf8'),
  readFile(keyFile),
  readFile(applicationKeyFile),
]);
const session = crypto.randomUUID();
const client = new GladeClient(loadSchema(JSON.parse(schemaSource)), crypto.randomUUID());
const sockets = [];
const NativeWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends NativeWebSocket {
  constructor(url) {
    sockets.push(new URL(url).href);
    super(url);
  }
};
globalThis.fetch = () => assert.fail('The direct catalog client attempted HTTP');
const teardown = new AbortController();
const signal = AbortSignal.any([teardown.signal, AbortSignal.timeout(35_000)]);
const request = (op, args = {}, handle_id, request_id) => ({ v: 1, op, args, handle_id, request_id });
const next = async watch => {
  const event = await watch.next();
  assert.equal(event.done, false);
  return event.value;
};
const error = code => ({ code });
let channels;
const openCatalog = directCatalogFactory(address, 'ws-gyldan', key, () => client, carrier => {
  channels = new TransientChannelSession(carrier);
  return channels;
});
let connection;

try {
  connection = await openCatalog(session, signal);
  const catalog = connection.catalog;
  const joined = new DirectCatalogSession(channels, 'ws-gyldan', key, session);
  const other = new DirectCatalogSession(channels, 'ws-gyldan', key, crypto.randomUUID());
  const privileged = new DirectCatalogSession(channels, 'ws-gyldan', applicationKey, session);
  const inspect = command => catalog.invoke(1, 0, command, signal);
  const mount = await catalog.mount(1, signal);
  assert.deepEqual(mount.roles.map(role => role.label), ['Viewer manager']);
  assert.equal(mount.label, 'Direct Glade project');
  assert.equal((await other.mount(1, signal)).mountId, mount.mountId);
  assert.deepEqual(await catalog.selection(1, signal), { handleId: null, revision: 0 });
  assert.equal((await inspect(request('workspace.get'))).project.title, 'Direct Glade project');
  await assert.rejects(inspect(request('agent.task')), error('forbidden'));
  await assert.rejects(new DirectCatalogSession(channels, 'ws-gyldan', new Uint8Array(32), session)
    .selection(1, signal), error('unavailable'));
  await assert.rejects(privileged.selection(1, signal), error('invalid_request'));
  await assert.rejects(catalog.selectHandle(1, 0, crypto.randomUUID(), signal), error('unavailable'));

  const changes = joined.watchSelection(1, 0, signal)[Symbol.asyncIterator]();
  const workspaceWatch = catalog.watch('workspace', 1, 0, signal);
  const concepts = catalog.watch('concepts', 1, 0, signal);
  const [initial, changed, graph] = await Promise.all([next(changes), next(workspaceWatch), next(concepts)]);
  assert.deepEqual(initial, { handleId: null, revision: 0 });
  assert.equal(changed.type, 'change');
  assert.equal(graph.type, 'snapshot');
  assert.ok(graph.items.some(item => item.title === 'WorkItem'));
  assert.equal((await next(concepts)).type, 'provenance');

  const saveId = crypto.randomUUID();
  const write = await inspect(request('document.create', {
    concept: 'NoteDocument', title: 'Saved over the direct Glade socket', body: 'Direct catalog acceptance marker',
  }, undefined, saveId));
  const receipt = await inspect(request('command.status', { request_id: saveId }));
  assert.deepEqual(receipt.records, write.records);
  const update = await next(workspaceWatch);
  assert.equal(update.type, 'change');
  assert.equal(update.data, true);

  // Withdraw the channel after sending. The worker must finish an admitted write
  // and the next channel must be able to recover its authoritative receipt.
  const lostReceiptId = crypto.randomUUID();
  const disconnecting = new DirectCatalogSession({
    open(route, lifetime) {
      const channel = channels.open(route, lifetime);
      let receives = 0;
      return {
        ...channel,
        async receive() {
          if (++receives === 1) return await channel.receive();
          channel.close();
          throw new Error('The caller lost the reply');
        },
      };
    },
  }, 'ws-gyldan', key, session);
  await assert.rejects(disconnecting.invoke(1, 0, request('document.create', {
    concept: 'NoteDocument', title: 'Receipt recovery', body: 'Saved before the channel closed',
  }, undefined, lostReceiptId), signal), error('outcome_unknown'));
  let recovered;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      recovered = await inspect(request('command.status', { request_id: lostReceiptId }));
      if (recovered.records) break;
    } catch (failure) {
      if (failure.code !== 'busy') throw failure;
    }
    await pause(100, undefined, { signal });
  }
  assert.ok(recovered?.records?.document, 'The write must remain recoverable after channel loss');

  const child = await inspect(request('handle.create', { label: 'Scoped branch', mode: 'overlay' }, undefined, crypto.randomUUID()));
  const handleId = child.records.handle;
  const switched = await catalog.selectHandle(1, 0, handleId, signal);
  assert.deepEqual(switched, { handleId, revision: 1 });
  assert.deepEqual(await next(changes), switched);
  await assert.rejects(inspect(request('workspace.get')), error('selection_changed'));
  assert.equal((await catalog.invoke(1, 1, request('workspace.get', {}, handleId), signal)).handle.id, handleId);
  assert.deepEqual(await joined.selection(1, signal), switched);
  assert.deepEqual(await catalog.selection(2, signal), { handleId: null, revision: 0 });
  assert.deepEqual(await other.selection(1, signal), { handleId: null, revision: 0 });
  await assert.rejects(next(concepts), /selection_changed/);
  await changes.return();
  await workspaceWatch.return();
  connection.close();
  assert.equal(connection.ended.aborted, true);
  assert.deepEqual(sockets, [new URL(address).href]);
  console.log(JSON.stringify({ document: write.records.document, recovered: recovered.records.document, handleId }));
} finally {
  teardown.abort();
  connection?.close();
}
