import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { createGateway, gyldGateway, loadMount } from '../server/gateway.mjs';

const roleId = 'c14731db-54d4-49b0-be23-06737abaf99d';
const recordId = '3bb8ade2-0f1c-4a36-9742-e0a63f85633c';
const requestId = 'c352538c-a619-4bc7-b9f2-bdf783870911';
const mount = {
  token: 'test-browser-token',
  mountId: 'example-mount',
  label: 'Mounted project',
  roles: [{ id: roleId, label: 'Engineer' }],
  keyFile: '/private/exchange.key',
  node: 'ws://127.0.0.1:9999',
};
const localMount = { ...mount, token: undefined, localAccess: true };
const auth = { authorization: `Bearer ${mount.token}` };
const createDocument = {
  v: 1, op: 'document.create', request_id: requestId, args: { title: 'Notes', body: 'Ready.' },
};
const createRequirements = { ...createDocument, args: {
  title: 'Shipping requirements', body: 'Context.', concept: 'RequirementsDocument', description: 'Define the release gate.',
  requirements: [{ statement: 'Publish the manifest.', acceptance_criteria: 'The manifest is available.', priority: 'must-have' }],
} };
const updateTask = {
  v: 1, op: 'task.update', request_id: requestId,
  args: { record_id: recordId, expected_revision: '7:9', title: 'Inspect', instructions: 'Review the revised report' },
};
const updateDocument = {
  v: 1, op: 'document.update', request_id: requestId,
  args: { record_id: recordId, expected_revision: '7', title: 'Notes revised', body: '', description: '' },
};
const updateRequirementDocument = { ...updateDocument, args: { ...updateDocument.args, requirement_update: {
  record_id: roleId, expected_revision: '9', statement: 'Edited requirement', acceptance_criteria: 'Full criteria', priority: '',
} } };
const batchRequirementDocument = { ...updateDocument, args: { ...updateDocument.args, requirement_updates: [
  updateRequirementDocument.args.requirement_update,
  { ...updateRequirementDocument.args.requirement_update, record_id: requestId },
] } };
const lookupDocument = { v: 1, op: 'document.get', args: { record_id: recordId } };
const documentRequirements = { v: 1, op: 'document.requirements', args: { record_id: recordId, after: roleId } };
const lookupProvenance = { v: 1, op: 'record.provenance', args: { record_id: recordId } };
const listTasks = { v: 1, op: 'task.list', args: {} };
const getWorkspace = { v: 1, op: 'workspace.get', args: {} };
const listHandles = { v: 1, op: 'handle.list', args: {} };
const createHandle = { v: 1, op: 'handle.create', args: { label: 'Review', mode: 'cow' }, request_id: requestId };
const createFolder = { v: 1, op: 'folder.create', args: { name: 'Review', parent_id: recordId }, request_id: requestId };
const moveEntry = { v: 1, op: 'folder.move', args: {
  entry_id: recordId, folder_id: roleId, from_folder_id: requestId,
}, request_id: requestId };
const removeFolder = { v: 1, op: 'folder.remove', args: { folder_id: recordId }, request_id: requestId };
const listFolders = { v: 1, op: 'workspace.list', args: { view: 'folders' } };
const committed = { v: 1, ok: true, result: { request_id: requestId, records: { document: recordId } } };

test('the environment profile is either absent or complete', () => {
  assert.equal(loadMount({}), null);
  assert.throws(() => loadMount({ GYLD_UI_TOKEN: 'test-browser-token' }), /Set GYLD_UI_TOKEN/);
  assert.throws(() => loadMount({ GYLD_UI_LOCAL_ACCESS: '0' }), /Set GYLD_UI_LOCAL_ACCESS to 1/);
  assert.throws(() => loadMount({ GYLD_UI_LOCAL_ACCESS: '1' }), /GYLD_UI_GLADE_NODE/);
  assert.throws(() => loadMount({ GYLD_UI_LOCAL_ACCESS: '1', GYLD_UI_TOKEN: '' }), /Unset GYLD_UI_TOKEN/);
  assert.throws(() => loadMount({
    GYLD_UI_GLADE_NODE: mount.node,
    GYLD_UI_GLADE_KEY_FILE: mount.keyFile,
  }), /Set GYLD_UI_TOKEN or GYLD_UI_LOCAL_ACCESS/);
});

test('mount IDs follow the Glade scope across gateway restarts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gyld-gateway-'));
  t.after(() => rm(directory, { recursive: true }));
  const keyFile = join(directory, 'exchange.key');
  await writeFile(keyFile, Buffer.alloc(32, 1), { mode: 0o600 });
  const env = {
    GYLD_UI_TOKEN: mount.token,
    GYLD_UI_GLADE_NODE: mount.node,
    GYLD_UI_GLADE_KEY_FILE: keyFile,
    GYLD_UI_MOUNT_LABEL: mount.label,
    GYLD_UI_ROLES: JSON.stringify(mount.roles),
  };
  const original = loadMount(env);
  assert.equal(original.label, mount.label);
  assert.deepEqual(original.roles, mount.roles);
  assert.equal(original.bin, resolve(import.meta.dirname, '../../gyld-gyldan-db/glade-api/target/debug/gyldan-glade-api'));
  const binOverride = join(directory, 'separate-supplier');
  assert.equal(loadMount({ ...env, GYLD_UI_GLADE_BIN: binOverride }).bin, binOverride);
  assert.match(original.mountId, /^[0-9a-f]{64}$/);
  assert.equal(loadMount({ ...env, GYLD_UI_GLADE_NODE: 'ws://127.0.0.1:1111' }).mountId, original.mountId);
  assert.notEqual(loadMount({ ...env, GYLD_UI_GLADE_SHARE: 'ws-other' }).mountId, original.mountId);
  const separateWatch = loadMount({ ...env, GYLD_UI_CONCEPTS_GLADE_SHARE: 'ws-concepts',
    GYLD_UI_CONCEPTS_GLADE_NODE: 'ws://127.0.0.1:1112' });
  assert.equal(separateWatch.conceptsNode, 'ws://127.0.0.1:1112');
  assert.throws(() => loadMount({ ...env, GYLD_UI_CONCEPTS_GLADE_SHARE: 'ws-concepts',
    GYLD_UI_CONCEPTS_GLADE_NODE: 'ws://192.0.2.1:3417' }), /loopback GYLD_UI_CONCEPTS_GLADE_NODE/);
  const local = loadMount({ ...env, GYLD_UI_TOKEN: undefined, GYLD_UI_LOCAL_ACCESS: '1' });
  assert.equal(local.localAccess, true);
  assert.equal(local.token, undefined);
  assert.equal(local.mountId, original.mountId);
  assert.throws(() => loadMount({ ...env, GYLD_UI_LOCAL_ACCESS: '1' }), /Unset GYLD_UI_TOKEN/);

  await writeFile(keyFile, Buffer.alloc(32, 2));
  assert.notEqual(loadMount(env).mountId, original.mountId);
});

test('a live gateway rejects a key in the custom preview output', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gyld-preview-'));
  t.after(() => rm(directory, { recursive: true }));
  const root = join(directory, 'viewer');
  const output = join(directory, 'output');
  await mkdir(root);
  await mkdir(output);
  const keyFile = join(output, 'exchange.key');
  await writeFile(keyFile, Buffer.alloc(32, 1), { mode: 0o600 });
  const gateway = gyldGateway({
    GYLD_UI_TOKEN: mount.token,
    GYLD_UI_GLADE_NODE: mount.node,
    GYLD_UI_GLADE_KEY_FILE: keyFile,
  });
  assert.throws(() => gateway.configurePreviewServer({
    config: { root, server: { fs: { allow: [root] } }, publicDir: false, build: { outDir: output } },
    middlewares: { use: () => assert.fail('registered an exposed key') },
  }), /Keep the Glade key file outside/);
});

function fakeChild() {
  const child = new EventEmitter();
  child.commands = [];
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new Writable({
    write(chunk, _, done) {
      const command = JSON.parse(chunk.toString());
      child.commands.push(command);
      child.emit('command', command);
      done();
    },
  });
  child.exitCode = null;
  child.exit = (code) => {
    if (child.exitCode !== null) {
      return;
    }
    child.exitCode = code;
    child.stdin.destroy();
    child.stdout.end();
    child.stderr.end();
    child.emit('exit', code, null);
    child.emit('close', code, null);
  };
  child.kill = () => {
    child.killed = true;
    child.exit(1);
    child.emit('killed');
    return true;
  };
  child.reply = (id, reply) => {
    child.stdout.write(JSON.stringify({ id, reply }) + '\n');
  };
  queueMicrotask(() => {
    if (child.exitCode === null) {
      child.stderr.write('stream ready\n');
    }
  });
  return child;
}

const sessionHeader = 'x-gyld-viewer-session';
const session = { [sessionHeader]: randomUUID() };

async function serve(t, fixtureMount, startWatch, startWorkspaceWatch) {
  const children = [];
  const middleware = createGateway(fixtureMount, (receivedMount) => {
    assert.equal(receivedMount, fixtureMount);
    const child = fakeChild();
    children.push(child);
    return child;
  }, startWatch, startWorkspaceWatch);
  const server = createServer((req, res) => {
    Promise.resolve(middleware(req, res, () => {
      res.writeHead(404).end();
    })).catch(() => {
      res.writeHead(500).end();
    });
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const credentials = fixtureMount?.token === undefined ? {} : { authorization: `Bearer ${fixtureMount.token}` };
  const get = (path, options) => fetch(base + path, {
    signal: AbortSignal.timeout(5000),
    ...options,
    headers: { ...session, ...options?.headers },
  });
  return {
    base,
    get,
    children,
    config: headers => get('/api/gyld/config', { headers }),
    getStream: (headers, signal = AbortSignal.timeout(5000)) => get('/api/gyld/stream', {
      headers: { ...credentials, ...headers }, signal,
    }),
    selection: (desktopId, intent, headers) => get(`/api/gyld/selection?desktopId=${desktopId}`, {
      headers: { 'content-type': 'application/json', ...credentials, ...headers },
      ...(intent ? { method: 'PUT', body: JSON.stringify(intent) } : {}),
    }),
    command: (command, headers = {}) => get('/api/gyld/command', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...credentials, ...headers },
      body: typeof command === 'string' ? command : JSON.stringify(command),
    }),
  };
}

test('Concepts streams independently and closes the old reader when its desktop switches', async t => {
  const watchers = [];
  const api = await serve(t, mount, () => {
    const reader = fakeChild();
    watchers.push(reader);
    return reader;
  });
  const commandStream = await openStream(t, api);
  const watch = revision => `/api/gyld/concepts/stream?desktopId=1&selectionRevision=${revision}`;
  assert.equal((await api.get(watch(commandStream.revision))).status, 401);
  const config = await (await api.config(auth)).json();
  assert.equal(config.conceptsWatch, true);
  assert.equal(config.workspaceWatch, undefined);
  const workspaceWatch = `/api/gyld/workspace/stream?desktopId=1&selectionRevision=${commandStream.revision}`;
  assert.equal((await api.get(workspaceWatch, { headers: auth })).status, 503);
  assert.equal(watchers.length, 0, 'a Concepts-only supplier must not receive workspace.watch');
  const summary = frame(commandStream, getWorkspace);
  await assertQueued(api, summary);
  const summaryReply = { v: 1, ok: true, result: { project: { title: 'Example' } } };
  api.children[0].reply(summary.id, summaryReply);
  assert.deepEqual(await commandStream.next(), { type: 'reply', id: summary.id, reply: summaryReply });
  const response = await api.get(watch(commandStream.revision), { headers: auth });
  assert.equal(response.status, 200);
  assert.deepEqual(watchers[0].commands, [{ v: 1, op: 'workspace.list', args: { view: 'concepts' } }]);
  const otherWatch = await api.get(watch(commandStream.revision), { headers: { ...auth, [sessionHeader]: randomUUID() } });
  assert.equal(otherWatch.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const snapshot = { type: 'snapshot', version: 'old', items: [] };
  watchers[0].stdout.write(JSON.stringify({ v: 1, ok: true, result: snapshot }) + '\n');
  let received = '';
  while (!received.includes('\n')) received += (await reader.read()).value;
  assert.deepEqual(JSON.parse(received), { ...snapshot, selectionRevision: commandStream.revision });

  const command = once(api.children[0], 'command', { signal: AbortSignal.timeout(5000) });
  const switchResult = api.selection(1, { handleId: recordId, expectedRevision: commandStream.revision, streamId: commandStream.id });
  const [{ id }] = await command;
  api.children[0].reply(id, { v: 1, ok: true, result: { handle: { id: recordId } } });
  const next = await (await switchResult).json();
  assert.equal(next.handleId, recordId);
  assert.equal((await reader.read()).done, true);
  assert.equal(watchers[0].killed, true);
  assert.equal(watchers[1].exitCode, null);
  assert.equal((await api.get(watch(commandStream.revision), { headers: auth })).status, 409);
  const nextResponse = await api.get(watch(next.revision), { headers: auth });
  assert.equal(nextResponse.status, 200);
  assert.equal(watchers[2].commands[0].handle_id, recordId);
  const killed = once(watchers[2], 'killed', { signal: AbortSignal.timeout(5000) });
  await nextResponse.body.cancel();
  await otherWatch.body.cancel();
  await killed;
});

test('a separately configured workspace reader carries distinct data and handle updates', async t => {
  let watcher;
  const api = await serve(t, mount, undefined, () => (watcher = fakeChild()));
  const stream = await openStream(t, api);
  const cfg = await (await api.config(auth)).json();
  assert.equal(cfg.conceptsWatch, undefined);
  assert.equal(cfg.workspaceWatch, true);
  const revision = stream.revision;
  const response = await api.get(`/api/gyld/workspace/stream?desktopId=1&selectionRevision=${revision}`, { headers: auth });
  assert.equal(response.status, 200);
  assert.deepEqual(watcher.commands, [{ v: 1, op: 'workspace.watch', args: {} }]);
  const frames = [{ type: 'change', data: true, handles: false }, { type: 'change', data: false, handles: true }];
  for (const result of frames) watcher.stdout.write(JSON.stringify({ v: 1, ok: true, result }) + '\n');
  watcher.exit(0);
  assert.deepEqual((await response.text()).trim().split('\n').map(JSON.parse),
    frames.map(result => ({ ...result, selectionRevision: revision })));
});

test('task filter keeps obsolete rows outside the browser and preserves the supplier cursor', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const cursor = JSON.stringify(['retired', recordId]);
  const obsolete = { id: recordId, title: 'Retired', status: 'obsolete' };
  const pending = { id: roleId, title: 'Review', status: 'pending' };
  const completed = { id: requestId, title: 'Shipped', status: 'completed' };
  const pages = [
    { options: { hide_obsolete: true }, tasks: [obsolete], next: cursor, expected: [] },
    { options: { hide_obsolete: true, after: cursor }, tasks: [pending, completed], next: null, expected: [pending, completed] },
    { options: { hide_obsolete: false }, tasks: [obsolete], next: cursor, expected: [obsolete] },
  ];
  for (const { options, tasks, next, expected } of pages) {
    const command = frame(stream, { ...listTasks, args: { order: 'title', ...options } });
    await assertQueued(api, command);
    const { hide_obsolete: _filter, ...args } = command.command.args;
    const child = api.children[0];
    assert.deepEqual(child.commands.at(-1), { id: command.id, command: { ...listTasks, args } });
    child.reply(command.id, { v: 1, ok: true, result: { tasks, next_after: next } });
    assert.deepEqual((await stream.next()).reply, { v: 1, ok: true, result: { tasks: expected, next_after: next } });
  }
});

test('document gateway accepts one atomic ordered batch with distinct requirements', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const child = api.children[0];
  const [row] = batchRequirementDocument.args.requirement_updates;
  for (const args of [{ ...batchRequirementDocument.args, requirement_update: row },
    { ...batchRequirementDocument.args, requirement_updates: [row, { ...row, record_id: row.record_id.toUpperCase() }] },
    { ...batchRequirementDocument.args, requirement_updates: [] }]) {
    const refused = await api.command(frame(stream, { ...updateDocument, args }));
    assert.equal(refused.status, 400);
  }
  assert.deepEqual(child.commands, []);
  const submitted = frame(stream, batchRequirementDocument);
  await assertQueued(api, submitted);
  assert.deepEqual(child.commands, [{ id: submitted.id, command: batchRequirementDocument }]);
  const reply = { v: 1, ok: true, result: { request_id: requestId, records: {
    document: recordId, requirements: [roleId, requestId],
  } } };
  child.reply(submitted.id, reply);
  assert.deepEqual(await stream.next(), { type: 'reply', id: submitted.id, reply });
});

async function openStream(t, api, headers = {}) {
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await api.getStream(headers, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/x-ndjson/);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const next = async () => {
    while (!buffer.includes('\n')) {
      const { value, done } = await reader.read();
      if (done) {
        assert.equal(buffer, '', 'stream closed with a partial frame');
        return null;
      }
      buffer += value;
    }
    const end = buffer.indexOf('\n');
    const value = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    return value;
  };
  const ready = await next();
  assert.equal(ready.type, 'ready');
  assert.match(ready.streamId, /^[0-9a-f-]{36}$/i);
  const { revision } = await (await api.selection(1, undefined, headers)).json();
  assert.ok(Number.isSafeInteger(revision));
  return { id: ready.streamId, revision, next, close: () => controller.abort() };
}

function frame(stream, command, desktopId = 1, selectionRevision = stream.revision) {
  return { streamId: stream.id, id: randomUUID(), desktopId, selectionRevision, command };
}

async function assertQueued(api, envelope, headers) {
  const response = await api.command(envelope, headers);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { type: 'queued', id: envelope.id });
}

async function assertClosed(stream) {
  try {
    assert.equal(await stream.next(), null);
  } catch (error) {
    assert.ok(error instanceof TypeError && /terminated/.test(error.message), error);
  }
}

test('an unmounted gateway reports that the workspace is unavailable', async t => {
  const api = await serve(t, null);
  const response = await api.config();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { available: false });
});

test('only authenticated config includes mount and role details', async t => {
  const api = await serve(t, mount);
  const withoutToken = await api.config();
  assert.deepEqual(await withoutToken.json(), { available: true, authorized: false });

  const loggedIn = await api.config(auth);
  assert.equal(loggedIn.status, 200);
  assert.match(loggedIn.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(await loggedIn.json(), {
    available: true,
    authorized: true,
    mountId: mount.mountId,
    label: mount.label,
    roles: mount.roles,
  });
});

test('explicit local access opens a stream and submits writes without a token', async t => {
  const api = await serve(t, localMount);
  const config = {
    available: true,
    authorized: true,
    requiresToken: false,
    mountId: mount.mountId,
    label: mount.label,
    roles: mount.roles,
  };
  assert.deepEqual(await (await api.config()).json(), config);
  assert.deepEqual(await (await api.config(auth)).json(), config);
  assert.equal((await api.config({ origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await api.getStream({ origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal(api.children.length, 0);

  const stream = await openStream(t, api);
  const envelope = frame(stream, createDocument);
  assert.equal((await api.command(envelope, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.deepEqual(api.children[0].commands, []);
  await assertQueued(api, envelope, { origin: api.base });
  assert.deepEqual(api.children[0].commands, [{ id: envelope.id, command: createDocument }]);
  api.children[0].reply(envelope.id, committed);
  assert.deepEqual(await stream.next(), { type: 'reply', id: envelope.id, reply: committed });
});

test('handle selection is shared only in the same viewer session and desktop', async t => {
  const api = await serve(t, mount);
  const first = await openStream(t, api);
  const second = await openStream(t, api);
  const independent = { [sessionHeader]: randomUUID() };
  const third = await openStream(t, api, independent);
  const child = api.children[0];
  const select = (handleId, expectedRevision) => api.selection(1, {
    handleId, expectedRevision, streamId: first.id,
  });
  const validate = async (handleId, reply) => {
    const received = once(child, 'command', { signal: AbortSignal.timeout(5000) });
    const result = select(handleId, first.revision);
    const [{ id, command }] = await received;
    assert.deepEqual(command, { ...getWorkspace, handle_id: handleId });
    child.reply(id, reply);
    return result;
  };
  assert.equal((await api.selection(1, undefined, { authorization: '' })).status, 401);
  assert.equal((await api.selection(1, {}, { origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await api.selection(0)).status, 400);
  assert.equal((await api.getStream({ [sessionHeader]: '' })).status, 400);
  assert.deepEqual(await (await api.selection(1)).json(), { handleId: null, revision: first.revision });
  const unknown = await validate(recordId, { v: 1, ok: false, error: { code: 'unavailable', message: 'Hidden' } });
  assert.equal(unknown.status, 409);
  assert.deepEqual(await (await api.selection(1)).json(), { handleId: null, revision: first.revision });

  const response = await validate(recordId, { v: 1, ok: true, result: { handle: { id: recordId } } });
  assert.equal(response.status, 200);
  const selected = await response.json();
  assert.equal(selected.handleId, recordId);
  assert.notEqual(selected.revision, first.revision);
  assert.deepEqual(await (await api.selection(1)).json(), selected);
  assert.deepEqual(await (await api.selection(2)).json(), { handleId: null, revision: first.revision });
  assert.deepEqual(await (await api.selection(37)).json(), { handleId: null, revision: first.revision });
  assert.deepEqual(await (await api.selection(1, undefined, independent)).json(), { handleId: null, revision: third.revision });

  const foreign = await api.command(frame(third, createDocument));
  assert.equal(foreign.status, 409);
  assert.equal((await foreign.json()).error.code, 'stream_unavailable');
  const foreignSwitch = await api.selection(1, { handleId: recordId, expectedRevision: third.revision, streamId: first.id }, independent);
  assert.equal(foreignSwitch.status, 409);
  assert.equal((await foreignSwitch.json()).error.code, 'stream_unavailable');
  const independentRead = frame(third, getWorkspace);
  await assertQueued(api, independentRead, independent);
  api.children[2].reply(independentRead.id, committed);
  assert.deepEqual(await third.next(), { type: 'reply', id: independentRead.id, reply: committed });

  const stale = await api.command(frame(second, createDocument));
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'selection_changed');
  const wrongTarget = await api.command(frame(second, createDocument, 1, selected.revision));
  assert.equal(wrongTarget.status, 409);
  assert.deepEqual(api.children[1].commands, []);

  const childWrite = frame(second, { ...createDocument, handle_id: recordId }, 1, selected.revision);
  await assertQueued(api, childWrite);
  assert.equal(api.children[1].commands[0].command.handle_id, recordId);
  api.children[1].reply(childWrite.id, committed);
  assert.deepEqual(await second.next(), { type: 'reply', id: childWrite.id, reply: committed });
  await assertQueued(api, frame(second, lookupDocument, 37));
  assert.equal(api.children[1].commands[1].command.handle_id, undefined);

  const restored = await (await select(null, selected.revision)).json();
  assert.equal(restored.handleId, null);
  assert.notEqual(restored.revision, first.revision);
  const staleAfterRestore = await api.command(frame(first, createDocument));
  assert.equal(staleAfterRestore.status, 409);
  assert.equal((await staleAfterRestore.json()).error.code, 'selection_changed');
});

test('token and browser origin checks run before streams and commands reach Glade', async t => {
  const api = await serve(t, mount);
  assert.equal((await api.getStream({ authorization: '' })).status, 401);
  assert.equal((await api.getStream({ origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal(api.children.length, 0);

  const stream = await openStream(t, api);
  const envelope = frame(stream, createDocument);
  const noToken = await api.command(envelope, { authorization: '' });
  assert.equal(noToken.status, 401);
  assert.equal((await noToken.json()).error.code, 'unauthorized');

  const wrongToken = await api.command(envelope, { authorization: 'Bearer incorrect-token' });
  assert.equal(wrongToken.status, 401);
  const wrongOrigin = await api.command(envelope, { origin: 'https://elsewhere.invalid' });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(api.children[0].commands.length, 0);

  await assertQueued(api, envelope, { origin: api.base });
  assert.deepEqual(api.children[0].commands, [{ id: envelope.id, command: createDocument }]);
  api.children[0].reply(envelope.id, committed);
  assert.deepEqual(await stream.next(), { type: 'reply', id: envelope.id, reply: committed });
});

test('a loopback connection with a non-loopback Host cannot access the mount', async t => {
  for (const access of [mount, localMount]) {
    const { base } = await serve(t, access);
    const status = await new Promise((resolve, reject) => {
      const request = httpRequest(base + '/api/gyld/config', {
        headers: { ...auth, host: 'other.invalid' },
        signal: AbortSignal.timeout(5000),
      }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(status, 403);
  }
});

test('malformed and out-of-scope commands are rejected before invocation', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const envelope = frame(stream, createDocument);
  assert.equal((await api.command(envelope, { 'content-type': 'text/plain' })).status, 415);

  const invalid = [
    '{]',
    { ...envelope, id: 'invalid' },
    { ...envelope, streamId: 'invalid' },
    { ...envelope, mount: 'foreign' },
    { ...envelope, command: { ...createDocument, op: 'document.delete' } },
    { ...envelope, command: { ...createDocument, op: ['document.create'] } },
    { ...envelope, command: { ...createDocument, request_id: 'invalid' } },
    { ...envelope, command: { ...createDocument, args: { title: 'Missing body' } } },
    { ...envelope, command: { ...createDocument, args: { ...createDocument.args, project: 'foreign' } } },
    { ...envelope, command: { ...createDocument, args: { ...createDocument.args, concept: 'Artifact' } } },
    { ...envelope, command: { ...createRequirements, args: { ...createRequirements.args, description: ' ' } } },
    { ...envelope, command: { ...createRequirements, args: { ...createRequirements.args, requirements: [] } } },
    { ...envelope, command: { ...createRequirements, args: { ...createRequirements.args, concept: 'NoteDocument' } } },
    { ...envelope, command: { ...createRequirements, args: { ...createRequirements.args,
      requirements: [{ statement: 'Missing criteria.' }],
    } } },
    { ...envelope, command: { ...createRequirements, args: { ...createRequirements.args,
      requirements: [{ ...createRequirements.args.requirements[0], source: recordId }],
    } } },
    { ...envelope, command: { ...lookupDocument, request_id: requestId } },
    { ...envelope, command: { ...lookupDocument, args: { record_id: 12 } } },
    { ...envelope, command: { ...lookupDocument, mount: 'foreign' } },
    { ...envelope, command: { ...documentRequirements, request_id: requestId } },
    { ...envelope, command: { ...documentRequirements, args: { after: roleId } } },
    { ...envelope, command: { ...documentRequirements, args: { record_id: recordId, after: 'invalid' } } },
    { ...envelope, command: { ...lookupProvenance, request_id: requestId } },
    { ...envelope, command: { ...lookupProvenance, args: { record_id: 'invalid' } } },
    { ...envelope, command: { ...lookupProvenance, args: { record_id: recordId, handle_id: roleId } } },
    { ...envelope, command: { ...createFolder, args: { name: ' ' } } },
    { ...envelope, command: { ...createFolder, args: { name: 'Review', parent_id: 'foreign' } } },
    { ...envelope, command: { ...moveEntry, request_id: undefined } },
    { ...envelope, command: { ...moveEntry, args: { ...moveEntry.args, from_folder_id: null } } },
    { ...envelope, command: { ...removeFolder, request_id: undefined } },
    { ...envelope, command: { ...removeFolder, args: { folder_id: 'invalid' } } },
    { ...envelope, command: { ...removeFolder, args: { folder_id: recordId, recursive: true } } },
    { ...envelope, command: { ...listTasks, request_id: requestId } },
    { ...envelope, command: { ...listTasks, args: { after: 'invalid' } } },
    { ...envelope, command: { ...listTasks, args: { after: null } } },
    { ...envelope, command: { ...listTasks, args: { after: recordId, project: 'foreign' } } },
    { ...envelope, command: { ...getWorkspace, request_id: requestId } },
    { ...envelope, command: { ...getWorkspace, args: { project_id: recordId } } },
    { ...envelope, command: { ...listHandles, args: { after: 'invalid' } } },
    { ...envelope, command: { ...listHandles, args: { parent_id: recordId } } },
    { ...envelope, command: { ...createHandle, request_id: undefined } },
    { ...envelope, command: { ...createHandle, args: { label: 'Review' } } },
    { ...envelope, command: { ...createHandle, args: { label: 'Review', mode: 'main' } } },
    { ...envelope, command: { ...createHandle, args: { ...createHandle.args, label: 'é'.repeat(61) } } },
    { ...envelope, command: { ...createHandle, args: { ...createHandle.args, label: 'A\nB' } } },
    { ...envelope, command: { ...createHandle, args: { ...createHandle.args, parent_id: recordId } } },
    { ...envelope, command: { ...listFolders, request_id: requestId } },
    { ...envelope, command: { ...listFolders, args: {} } },
    { ...envelope, command: { ...listFolders, args: { view: 'private' } } },
    { ...envelope, command: { ...listFolders, args: { view: 'folders', after: null } } },
    { ...envelope, command: { ...listFolders, args: { view: 'folders', folder_id: 'invalid' } } },
    { ...envelope, command: { ...listFolders, args: { view: 'documents', folder_id: recordId } } },
    { ...envelope, command: { ...listFolders, args: { view: 'folders', handle_id: recordId } } },
    { ...envelope, command: { v: 1, op: 'task.create', request_id: requestId, args: {
      title: 'Task', instructions: 'Review', role_id: roleId, review_required: 'true',
    } } },
    { ...envelope, command: { ...updateDocument, request_id: undefined } },
    { ...envelope, command: { ...updateDocument, args: { ...updateDocument.args, expected_revision: undefined } } },
    { ...envelope, command: { ...updateDocument, args: { ...updateDocument.args, expected_revision: 7 } } },
    { ...envelope, command: { ...updateDocument, args: { ...updateDocument.args, record_id: 'invalid' } } },
    { ...envelope, command: { ...updateDocument, args: { ...updateDocument.args, description: null } } },
    { ...envelope, command: { ...updateRequirementDocument, args: { ...updateRequirementDocument.args,
      requirement_update: { ...updateRequirementDocument.args.requirement_update, source: recordId },
    } } },
    { ...envelope, command: { ...updateRequirementDocument, args: { ...updateRequirementDocument.args,
      requirement_update: { ...updateRequirementDocument.args.requirement_update, expected_revision: 9 },
    } } },

    { ...envelope, command: { ...updateTask, args: { ...updateTask.args, role_id: roleId } } },
  ];
  for (const request of invalid) {
    const response = await api.command(request);
    assert.equal(response.status, 400, JSON.stringify(request));
    const reply = await response.json();
    assert.equal(reply.v, 1);
    assert.equal(reply.ok, false);
  }
  assert.deepEqual(api.children[0].commands, []);
});

test('rejects duplicate members at any request level without treating document text as JSON', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const child = api.children[0];
  const envelope = frame(stream, createDocument);
  const encoded = JSON.stringify(envelope);
  const invalid = [
    encoded.replace('"streamId":', '"streamId":"other","streamId":'),
    encoded.replace('"op":', '"op":"task.create","op":'),
    encoded.replace('"body":', String.raw`"bo\u0064y":"earlier","body":`),
  ];
  for (const raw of invalid) {
    const response = await api.command(raw);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'invalid_request');
  }
  assert.deepEqual(child.commands, []);

  const command = { ...createDocument, args: { title: 'Notes', body: '{"op":1,"op":2} ["args"]' } };
  const document = frame(stream, command);
  await assertQueued(api, document);
  assert.deepEqual(child.commands, [{ id: document.id, command }]);
});

test('all supported operations reuse the stream and return ordered worker replies', async t => {
  const conflict = { v: 1, ok: false, error: { code: 'conflict', message: 'Revision has changed.' } };
  const nextTaskPage = { ...listTasks, args: { after: recordId } };
  const folderPage = { ...listFolders, args: { view: 'folders', folder_id: recordId, after: roleId } };
  const workspacePage = { v: 1, ok: true, result: { items: [], next_after: null } };
  const listWorkspace = ['documents', 'folder-entries', 'sessions', 'concepts', 'activity', 'release']
    .map(view => ({ v: 1, op: 'workspace.list', args: { view } }));
  const replies = new Map([
    [updateTask, conflict],
    [lookupProvenance, { v: 1, ok: true, result: {
      record_id: recordId, present_in: [{ id: roleId, label: 'main', mounted: true }],
    } }],
    [listTasks, { v: 1, ok: true, result: {
      tasks: [{ id: recordId, title: 'Inspect', status: 'pending', role_id: roleId,
        present_in: [{ id: roleId, label: 'main', mounted: true }], differs_from_parent: false }],
      next_after: recordId,
    } }],
    [nextTaskPage, { v: 1, ok: true, result: { tasks: [], next_after: null } }],
    [getWorkspace, { v: 1, ok: true, result: {
      project: { id: recordId, title: 'Project', purpose: null, scope: null },
      handle: { id: roleId, label: 'main' },
      read_only: false,
    } }],
    [listHandles, { v: 1, ok: true, result: { handles: [{ id: roleId, label: 'main', mode: 'mounted' }] } }],
    [createHandle, { v: 1, ok: true, result: { request_id: requestId, records: { handle: recordId } } }],
    [createFolder, { v: 1, ok: true, result: { request_id: requestId, records: { folder: recordId } } }],
    [moveEntry, { v: 1, ok: true, result: { request_id: requestId, records: { folder: roleId, entry: recordId } } }],
    [removeFolder, { v: 1, ok: true, result: { request_id: requestId, records: { folder: recordId, removed: true } } }],
    [listFolders, workspacePage],
    [folderPage, { ...workspacePage, result: { ...workspacePage.result, folder_title: 'Folder' } }],
    [documentRequirements, workspacePage],
    [{ ...documentRequirements, args: { ...documentRequirements.args, expected_revision: '7' } }, workspacePage],
    [updateRequirementDocument, committed],
    ...listWorkspace.map(command => [command, workspacePage]),
  ]);
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const child = api.children[0];
  const commands = [
    listHandles,
    createHandle,
    createFolder,
    moveEntry,
    removeFolder,
    { ...createDocument, args: { ...createDocument.args, concept: 'SectionedDocument' } },
    { ...createDocument, args: { ...createDocument.args, concept: 'PlanDocument', sections: [
      { section_number: '1', title: 'Overview', body: '**Plan**', diagrams: [{ format: 'graphviz-dot', source: 'digraph {}' }] },
    ] } },
    createRequirements,
    updateRequirementDocument,
    { ...documentRequirements, args: { ...documentRequirements.args, expected_revision: '7' } },
    { v: 1, op: 'task.create', request_id: requestId, args: {
      title: 'Inspect', instructions: 'Review the report', role_id: roleId, review_required: false,
    } },
    lookupDocument,
    documentRequirements,
    { v: 1, op: 'document.sections', args: { record_id: recordId, expected_revision: 'sections-1' } },
    { ...updateDocument, args: { ...updateDocument.args, section_edit: { expected_revision: 'sections-1', items: [
      { id: recordId, section_number: '1', title: 'Overview', body: 'Revised' },
    ] } } },
    lookupProvenance,
    updateDocument,
    updateTask,
    { v: 1, op: 'task.get', args: { record_id: recordId } },
    { v: 1, op: 'task.history', args: { record_id: recordId, after: recordId } },
    { v: 1, op: 'task.note', request_id: requestId, args: { record_id: recordId, note: 'Checklist signed' } },
    { v: 1, op: 'task.transition', request_id: requestId, args: {
      record_id: recordId, expected_revision: '7', status: 'obsolete', note: 'Work was superseded',
    } },
    listTasks,
    nextTaskPage,
    { v: 1, op: 'task.list', args: { order: 'title' } },
    { v: 1, op: 'task.list', args: { order: 'title', after: JSON.stringify(['assemble', recordId]) } },
    getWorkspace,
    listFolders,
    folderPage,
    ...listWorkspace,
    { v: 1, op: 'command.status', args: { request_id: requestId } },
  ];
  const expected = [];
  for (const command of commands) {
    const envelope = frame(stream, command);
    await assertQueued(api, envelope);
    expected.push({ id: envelope.id, command });
    const reply = replies.get(command) ?? committed;
    child.reply(envelope.id, reply);
    assert.deepEqual(await stream.next(), { type: 'reply', id: envelope.id, reply });
  }
  assert.equal(api.children.length, 1);
  assert.deepEqual(child.commands, expected);
});

test('acknowledgment precedes the reply, with only one command in flight per stream', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const child = api.children[0];
  const write = frame(stream, createDocument);
  const read = frame(stream, lookupDocument);
  await assertQueued(api, write);

  const overlapping = await api.command(read);
  assert.equal(overlapping.status, 429);
  assert.equal((await overlapping.json()).error.code, 'busy');
  assert.deepEqual(child.commands, [{ id: write.id, command: createDocument }]);

  child.reply(write.id, committed);
  assert.deepEqual(await stream.next(), { type: 'reply', id: write.id, reply: committed });
  await assertQueued(api, read);
  child.reply(read.id, committed);
  assert.deepEqual(await stream.next(), { type: 'reply', id: read.id, reply: committed });
});

test('the gateway preserves the application byte limit inside the HTTP envelope', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const oversized = { ...createDocument, args: { title: 'Notes', body: 'é'.repeat(524288) } };
  const response = await api.command(frame(stream, oversized));
  assert.equal(response.status, 413);
  assert.equal((await response.json()).ok, false);

  const chunkedStatus = await new Promise((resolve, reject) => {
    const request = httpRequest(api.base + '/api/gyld/command', {
      method: 'POST',
      headers: { ...auth, ...session, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      signal: AbortSignal.timeout(5000),
    }, reply => {
      reply.resume();
      resolve(reply.statusCode);
    });
    request.on('error', reject);
    request.write(' '.repeat((1 << 20) + 256));
    request.end(' ');
  });
  assert.equal(chunkedStatus, 413);
  const child = api.children[0];
  assert.deepEqual(child.commands, []);

  const boundary = { ...createDocument, args: { title: 'Notes', body: '' } };
  boundary.args.body = 'a'.repeat((1 << 20) - Buffer.byteLength(JSON.stringify(boundary)));
  const accepted = frame(stream, boundary);
  await assertQueued(api, accepted);
  assert.equal(Buffer.byteLength(JSON.stringify(child.commands[0].command)), 1 << 20);
  child.reply(accepted.id, committed);
  assert.deepEqual(await stream.next(), { type: 'reply', id: accepted.id, reply: committed });
});

test('browser disconnect stops the child and retires the stream', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  const child = api.children[0];
  const killed = once(child, 'killed', { signal: AbortSignal.timeout(5000) });
  stream.close();
  await killed;
  assert.equal(child.killed, true);

  const stale = await api.command(frame(stream, lookupDocument));
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'stream_unavailable');
});

test('worker exit after acknowledging an edit closes the stream, leaving status to a new stream', async t => {
  const api = await serve(t, mount);
  const stream = await openStream(t, api);
  await assertQueued(api, frame(stream, updateDocument));
  api.children[0].exit(1);
  await assertClosed(stream);

  const expired = await api.command(frame(stream, lookupDocument));
  assert.equal(expired.status, 409);
  assert.equal((await expired.json()).error.code, 'stream_unavailable');
  const reopened = await openStream(t, api);
  assert.notEqual(reopened.id, stream.id);
  const status = frame(reopened, { v: 1, op: 'command.status', args: { request_id: requestId } });
  await assertQueued(api, status);
  api.children[1].reply(status.id, committed);
  assert.deepEqual(await reopened.next(), { type: 'reply', id: status.id, reply: committed });
  assert.deepEqual(api.children[1].commands, [{ id: status.id, command: status.command }]);
});

test('a failed handoff to Glade leaves a save outcome unknown and a read unavailable', async t => {
  const api = await serve(t, mount);
  for (const [command, code] of [
    [updateTask, 'outcome_unknown'], [listTasks, 'unavailable'], [listFolders, 'unavailable'],
  ]) {
    const stream = await openStream(t, api);
    const child = api.children.at(-1);
    child.stdin.destroy();

    const response = await api.command(frame(stream, command));
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, code);
    await assertClosed(stream);
  }
});

test('malformed, mismatched and oversized worker frames close the stream', async t => {
  const api = await serve(t, mount);
  for (const output of ['{]\n', JSON.stringify({ id: randomUUID(), reply: committed }) + '\n',
    'é'.repeat(1024 * 1024 + 1024) + '\n']) {
    const stream = await openStream(t, api);
    const child = api.children.at(-1);
    await assertQueued(api, frame(stream, lookupDocument));
    child.stdout.write(output);
    await assertClosed(stream);

    const retired = await api.command(frame(stream, lookupDocument));
    assert.equal(retired.status, 409);
    assert.equal(child.killed, true);
  }
});
