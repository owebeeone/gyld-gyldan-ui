import { spawn } from 'node:child_process';
import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_BIN = fileURLToPath(new URL('../../gyld-gyldan-db/glade-api/target/debug/gyldan-glade-api', import.meta.url));
const CONFIG = '/api/gyld/config';
const COMMAND = '/api/gyld/command';
const STREAM = '/api/gyld/stream';
const SELECTION = '/api/gyld/selection';
const CONCEPTS = '/api/gyld/concepts/stream';
const WORKSPACE_WATCH = '/api/gyld/workspace/stream';
const VIEWER_SESSION_HEADER = 'x-gyld-viewer-session';
const REQUEST_LIMIT = 1024 * 1024;
const REPLY_LIMIT = 2 * 1024 * 1024;
const SUBMISSION_LIMIT = REQUEST_LIMIT + 256;
const STREAM_LIMIT = 8;
const SUBMISSION_COUNT_LIMIT = STREAM_LIMIT * 2;
const READY_TIMEOUT = 10_000;
const REPLY_TIMEOUT = 25_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const decoder = new TextDecoder('utf-8', { fatal: true });
const jsonObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasContent = (value) => typeof value === 'string' && value.trim().length > 0;
const isUuid = (value) => typeof value === 'string' && UUID.test(value);
const isDesktopId = (value) => Number.isSafeInteger(value) && value > 0;
const isText = (value) => typeof value === 'string';
const isBoolean = (value) => typeof value === 'boolean';
const isTaskNote = (value) => hasContent(value) && [...value].length <= 1000;
const WORKSPACE_VIEWS = new Set(['documents', 'folders', 'folder-entries', 'sessions', 'concepts', 'activity', 'release']);
const DOCUMENT_CONCEPTS = new Set([
  'Document', 'SectionedDocument', 'RequirementsDocument', 'Design', 'PlanDocument', 'InstructionsDocument', 'NoteDocument',
]);
const REQUIREMENT_FIELDS = new Set(['statement', 'acceptance_criteria', 'priority']);

function areRequirementDrafts(value) {
  return Array.isArray(value) && value.length > 0 && value.every(row =>
    jsonObject(row) && Object.keys(row).every(field => REQUIREMENT_FIELDS.has(field)) &&
    Object.hasOwn(row, 'statement') && hasContent(row.statement) &&
    Object.hasOwn(row, 'acceptance_criteria') && hasContent(row.acceptance_criteria) &&
    (!Object.hasOwn(row, 'priority') || isText(row.priority)));
}

function isRequirementUpdate(value) {
  return jsonObject(value) && Object.keys(value).length === 5 && isUuid(value.record_id)
    && hasContent(value.expected_revision) && hasContent(value.statement)
    && hasContent(value.acceptance_criteria) && isText(value.priority);
}

function areRequirementUpdates(value) {
  return Array.isArray(value) && value.length > 0 && value.every(isRequirementUpdate)
    && new Set(value.map(row => row.record_id.toLowerCase())).size === value.length;
}

function areSections(value, creating = false) {
  return Array.isArray(value) && value.length > 0 && value.every(row =>
    jsonObject(row) && Object.keys(row).every(key => ['id', 'section_number', 'title', 'body', 'diagrams'].includes(key))
    && isText(row.section_number) && /^[1-9][0-9]*(?:\.[1-9][0-9]*)*$/.test(row.section_number)
    && isText(row.title) && isText(row.body)
    && (!Object.hasOwn(row, 'id') || (!creating && isUuid(row.id)))
    && (!Object.hasOwn(row, 'diagrams') || (Array.isArray(row.diagrams) && row.diagrams.every(diagram =>
      jsonObject(diagram) && Object.keys(diagram).every(key => ['id', 'format', 'source'].includes(key))
      && diagram.format === 'graphviz-dot' && hasContent(diagram.source)
      && (!Object.hasOwn(diagram, 'id') || (!creating && isUuid(diagram.id)))))));
}

function isSectionEdit(value) {
  return jsonObject(value) && Object.keys(value).length === 2 && hasContent(value.expected_revision) && areSections(value.items);
}

function isTaskTitleCursor(value) {
  if (!isText(value)) return false;
  try {
    const key = JSON.parse(value);
    return Array.isArray(key) && key.length === 2 && isText(key[0]) && isUuid(key[1]);
  } catch {
    return false;
  }
}

const commands = {
  'folder.create': { write: true, required: { name: hasContent }, optional: { parent_id: isUuid } },
  'folder.move': {
    write: true,
    required: { entry_id: isUuid, folder_id: isUuid },
    optional: { from_folder_id: isUuid },
  },
  'folder.remove': { write: true, required: { folder_id: isUuid } },
  'handle.create': {
    write: true,
    required: {
      label: value => hasContent(value) && Buffer.byteLength(value.trim()) <= 120
        && !/[\x00-\x1f\x7f]/.test(value.trim()),
      mode: value => value === 'cow' || value === 'overlay',
    },
  },
  'task.create': {
    write: true,
    required: { title: hasContent, instructions: hasContent, role_id: isUuid },
    optional: { agent_id: isUuid, parent_id: isUuid, expected_output: hasContent, review_required: isBoolean },
  },
  'document.create': {
    write: true,
    required: { title: hasContent, body: isText },
    optional: {
      description: isText, parent_id: isUuid, concept: value => DOCUMENT_CONCEPTS.has(value),
      requirements: areRequirementDrafts, sections: value => areSections(value, true),
    },
  },
  'task.update': {
    write: true,
    required: { record_id: isUuid, expected_revision: hasContent, title: hasContent, instructions: hasContent },
  },
  'task.note': {
    write: true,
    required: { record_id: isUuid, note: isTaskNote },
  },
  'task.transition': {
    write: true,
    required: { record_id: isUuid, expected_revision: hasContent, status: value => value === 'completed' || value === 'obsolete' },
    optional: { note: isTaskNote },
  },
  'document.update': {
    write: true,
    required: { record_id: isUuid, expected_revision: hasContent, title: hasContent, body: isText },
    optional: { description: isText, requirement_update: isRequirementUpdate, requirement_updates: areRequirementUpdates, section_edit: isSectionEdit },
  },
  'task.get': { required: { record_id: isUuid } },
  'task.history': { required: { record_id: isUuid }, optional: { after: isUuid } },
  'task.list': { required: {}, optional: { after: isText, order: value => value === 'title', hide_obsolete: isBoolean } },
  'handle.list': { required: {}, optional: { after: isUuid } },
  'document.get': { required: { record_id: isUuid } },
  'document.requirements': { required: { record_id: isUuid }, optional: { after: isUuid, expected_revision: hasContent } },
  'document.sections': { required: { record_id: isUuid }, optional: { after: isUuid, expected_revision: hasContent } },
  'record.provenance': { required: { record_id: isUuid } },
  'workspace.get': { required: {} },
  'workspace.list': {
    required: { view: value => WORKSPACE_VIEWS.has(value) },
    optional: { after: isUuid, folder_id: isUuid },
  },
  'command.status': { required: { request_id: isUuid } },
};

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function configuredRoles(input) {
  if (input === undefined) {
    return [];
  }
  let roles;
  try {
    roles = JSON.parse(input);
  } catch {
    throw new Error('GYLD_UI_ROLES must be a JSON array of role IDs and labels');
  }
  if (!Array.isArray(roles) || !roles.every((role) => jsonObject(role) && isUuid(role.id) && hasContent(role.label))) {
    throw new Error('GYLD_UI_ROLES must contain objects with a UUID id and a nonempty label');
  }
  const normalized = roles.map(({ id, label }) => ({ id: id.toLowerCase(), label }));
  if (new Set(normalized.map(({ id }) => id)).size !== normalized.length) {
    throw new Error('GYLD_UI_ROLES contains a repeated role ID');
  }
  return normalized;
}

function signingMountId(keyFile, share) {
  const keyStat = statSync(keyFile);
  if (!keyStat.isFile() || keyStat.size !== 32) {
    throw new Error('The Glade key file must contain exactly 32 bytes');
  }
  const key = readFileSync(keyFile);
  if (key.length !== 32) {
    throw new Error('The Glade key file must contain exactly 32 bytes');
  }
  return createHmac('sha256', key).update('gyld-viewer-mount:v1\0').update(share).digest('hex');
}

export function loadMount(env) {
  const token = env.GYLD_UI_TOKEN;
  const localSetting = env.GYLD_UI_LOCAL_ACCESS;
  const localAccess = localSetting === '1';
  const node = env.GYLD_UI_GLADE_NODE;
  const key = env.GYLD_UI_GLADE_KEY_FILE;
  if (localSetting !== undefined && !localAccess) {
    throw new Error('Set GYLD_UI_LOCAL_ACCESS to 1 for local access');
  }
  if (localAccess && token !== undefined) {
    throw new Error('Unset GYLD_UI_TOKEN when using GYLD_UI_LOCAL_ACCESS');
  }
  if (!localAccess && token === undefined && node === undefined && key === undefined) {
    return null;
  }
  const loopbackNode = (value) => {
    const port = /^ws:\/\/127\.0\.0\.1:([0-9]{1,5})$/.exec(value ?? '')?.[1];
    return port && Number(port) >= 1 && Number(port) <= 65535;
  };
  const hasToken = typeof token === 'string' && /^[!-~]{1,1024}$/.test(token);
  if ((!localAccess && !hasToken) || !loopbackNode(node) || !key) {
    throw new Error('Set GYLD_UI_TOKEN or GYLD_UI_LOCAL_ACCESS=1, plus GYLD_UI_GLADE_NODE (ws://127.0.0.1:PORT) and GYLD_UI_GLADE_KEY_FILE');
  }
  const share = env.GYLD_UI_GLADE_SHARE ?? 'ws-gyldan';
  if (!/^[a-z0-9_.-]{1,128}$/i.test(share)) {
    throw new Error('GYLD_UI_GLADE_SHARE must be a Glade share name');
  }
  const conceptsShare = env.GYLD_UI_CONCEPTS_GLADE_SHARE;
  if (conceptsShare !== undefined && (!/^[a-z0-9_.-]{1,128}$/i.test(conceptsShare) || conceptsShare === share)) {
    throw new Error('The Concepts watch requires a distinct Glade share name');
  }
  const conceptsNode = env.GYLD_UI_CONCEPTS_GLADE_NODE;
  if (conceptsNode !== undefined && (!conceptsShare || !loopbackNode(conceptsNode))) {
    throw new Error('Set GYLD_UI_CONCEPTS_GLADE_SHARE and a loopback GYLD_UI_CONCEPTS_GLADE_NODE');
  }
  const workspaceWatchShare = env.GYLD_UI_WORKSPACE_GLADE_SHARE;
  if (workspaceWatchShare !== undefined && (!/^[a-z0-9_.-]{1,128}$/i.test(workspaceWatchShare) || workspaceWatchShare === share)) {
    throw new Error('The workspace watch requires a Glade share distinct from the command share');
  }
  const workspaceWatchNode = env.GYLD_UI_WORKSPACE_GLADE_NODE;
  if (workspaceWatchNode !== undefined && (!workspaceWatchShare || !loopbackNode(workspaceWatchNode))) {
    throw new Error('Set GYLD_UI_WORKSPACE_GLADE_SHARE and a loopback GYLD_UI_WORKSPACE_GLADE_NODE');
  }
  const keyPath = resolve(key);
  const keyFile = realpathSync(keyPath);
  const mountId = signingMountId(keyFile, share);
  const bin = env.GYLD_UI_GLADE_BIN ? resolve(env.GYLD_UI_GLADE_BIN) : DEFAULT_BIN;
  const label = env.GYLD_UI_MOUNT_LABEL?.trim() || 'Gyldan project';
  return { token, localAccess, node, share, conceptsShare, conceptsNode, workspaceWatchShare, workspaceWatchNode,
    keyPath, keyFile, bin, mountId, label, roles: configuredRoles(env.GYLD_UI_ROLES) };
}

function localRequest(req) {
  const remote = req.socket.remoteAddress;
  const host = req.headers.host;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) ||
      typeof host !== 'string' || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i.test(host)) {
    return false;
  }
  const scheme = req.socket.encrypted ? 'https' : 'http';
  const origin = req.headers.origin;
  const fetchSite = req.headers['sec-fetch-site'];
  return (origin === undefined || origin === `${scheme}://${host}`) &&
    (fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none');
}

const digest = (value) => createHash('sha256').update(value).digest();

function authorized(req, tokenDigest) {
  const header = req.headers.authorization;
  const token = typeof header === 'string' && /^Bearer ([!-~]{1,1024})$/i.exec(header)?.[1];
  return Boolean(token && timingSafeEqual(tokenDigest, digest(token)));
}

function send(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function sendError(res, status, code, message) {
  send(res, status, { v: 1, ok: false, error: { code, message } });
}

async function readBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'invalid_request', 'Send the command as application/json.');
  }
  const chunks = [];
  let size = 0;
  if (Number(req.headers['content-length']) > SUBMISSION_LIMIT) {
    throw new HttpError(413, 'request_too_large', 'Commands are limited to 1 MiB of JSON.');
  }
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > SUBMISSION_LIMIT) {
      throw new HttpError(413, 'request_too_large', 'Commands are limited to 1 MiB of JSON.');
    }
    chunks.push(chunk);
  }
  return decodeObject(Buffer.concat(chunks, size), { uniqueMembers: true });
}

async function readSubmission(req) {
  const submission = await readBody(req);
  if (!submission || Object.keys(submission).length !== 5 || !isUuid(submission.streamId) ||
      !isUuid(submission.id) || !isDesktopId(submission.desktopId) ||
      !Number.isSafeInteger(submission.selectionRevision) || !isCommand(submission.command)) {
    throw new HttpError(400, 'invalid_request', 'Send a stream ID, command ID, desktop, selection revision, and version 1 Gyld command.');
  }
  if (Buffer.byteLength(JSON.stringify(submission.command)) > REQUEST_LIMIT) {
    throw new HttpError(413, 'request_too_large', 'Commands are limited to 1 MiB of JSON.');
  }
  return submission;
}

function decodeObject(bytes, { uniqueMembers = false } = {}) {
  try {
    const source = decoder.decode(bytes);
    const value = JSON.parse(source);
    return jsonObject(value) && (!uniqueMembers || !hasDuplicateMembers(source)) ? value : null;
  } catch {
    return null;
  }
}

function hasDuplicateMembers(source) {
  // JSON.parse already checked the syntax. Consume complete strings so punctuation
  // inside a value stays part of that value, and a colon identifies a member name.
  const tokens = /[{}\[\]]|("[^"\\]*(?:\\.[^"\\]*)*")([ \t\r\n]*:)?/g;
  const containers = [];
  for (const [token, key, colon] of source.matchAll(tokens)) {
    if (token === '{') {
      containers.push(new Set());
    } else if (token === '[') {
      containers.push(null);
    } else if (token === '}' || token === ']') {
      containers.pop();
    } else if (colon) {
      const members = containers.at(-1);
      const name = JSON.parse(key);
      if (members.has(name)) {
        return true;
      }
      members.add(name);
    }
  }
  return false;
}

function isCommand(command) {
  if (!jsonObject(command) || command.v !== 1 || typeof command.op !== 'string' ||
      !Object.hasOwn(commands, command.op) || !jsonObject(command.args)) {
    return false;
  }
  const { write, required, optional } = commands[command.op];
  const topLevel = write ? ['v', 'op', 'request_id', 'args'] : ['v', 'op', 'args'];
  if (Object.hasOwn(command, 'handle_id')) {
    if (!isUuid(command.handle_id)) {
      return false;
    }
    topLevel.push('handle_id');
  }
  if (Object.keys(command).length !== topLevel.length || !topLevel.every((field) => Object.hasOwn(command, field)) ||
      (write && !isUuid(command.request_id))) {
    return false;
  }
  if (command.op === 'workspace.list' && Object.hasOwn(command.args, 'folder_id') && command.args.view !== 'folders') {
    return false;
  }
  if (command.op === 'task.list' && Object.hasOwn(command.args, 'after')) {
    const validCursor = command.args.order === 'title' ? isTaskTitleCursor : isUuid;
    if (!validCursor(command.args.after)) return false;
  }
  if (command.op === 'document.create') {
    const structured = command.args.concept === 'RequirementsDocument';
    if (structured !== Object.hasOwn(command.args, 'requirements') ||
        (structured && (!hasContent(command.args.description) || Object.hasOwn(command.args, 'sections')))) {
      return false;
    }
  }
  if (command.op === 'document.update' && Object.hasOwn(command.args, 'requirement_update')
      && Object.hasOwn(command.args, 'requirement_updates')) return false;
  const validators = { ...required, ...optional };
  return Object.keys(required).every((field) => Object.hasOwn(command.args, field)) &&
    Object.entries(command.args).every(([field, value]) => Object.hasOwn(validators, field) && validators[field](value));
}

function isReply(reply) {
  if (!jsonObject(reply) || reply.v !== 1 || Object.keys(reply).length !== 3) {
    return false;
  }
  if (reply.ok === true) {
    return jsonObject(reply.result);
  }
  return reply.ok === false && jsonObject(reply.error) && typeof reply.error.code === 'string' &&
    typeof reply.error.message === 'string';
}

function launchGlade(mount, mode = 'stream', share = mount.share, node = mount.node) {
  try {
    if (signingMountId(mount.keyFile, mount.share) !== mount.mountId) {
      throw new Error('The mounted signing key changed');
    }
  } catch {
    throw new HttpError(503, 'unavailable', 'Restart the viewer to load the current Glade key.');
  }
  return spawn(mount.bin, [mode, '--node', node, '--key-file', mount.keyFile, '--share', share], {
    env: {},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function receiveLines(input, limit, onLine, onFailure) {
  let parts = [];
  let size = 0;
  let stopped = false;
  function consume(buffer) {
    let offset = 0;
    while (offset < buffer.length && !stopped) {
      const end = buffer.indexOf(10, offset);
      const part = buffer.subarray(offset, end === -1 ? buffer.length : end);
      size += part.length;
      if (size > limit) {
        stop();
        onFailure();
        return;
      }
      parts.push(part);
      if (end === -1) {
        return;
      }
      const line = Buffer.concat(parts, size);
      parts = [];
      size = 0;
      onLine(line);
      offset = end + 1;
    }
  }
  function stop() {
    stopped = true;
    input.off('data', consume);
    input.resume();
  }
  input.on('data', consume);
  input.on('error', onFailure);
  return stop;
}

function openStream(res, mount, streams, startChild, sessionId) {
  if (streams.size >= STREAM_LIMIT) {
    sendError(res, 429, 'busy', 'Close another live viewer stream before opening one.');
    return;
  }
  let child;
  try {
    child = startChild(mount);
  } catch (error) {
    if (error instanceof HttpError) {
      sendError(res, error.status, error.code, error.message);
    } else {
      sendError(res, 502, 'unavailable', 'The gateway could not open a Glade stream.');
    }
    return;
  }

  const streamId = randomUUID();
  let pendingId = null;
  let pendingCall = null;
  let hideObsolete = false;
  let ready = false;
  let closed = false;
  let replyTimer;
  const readyTimer = setTimeout(close, READY_TIMEOUT);
  const stopOutput = receiveLines(child.stdout, REPLY_LIMIT + 128, receive, close);
  const stopDiagnostics = receiveLines(child.stderr, 8192, onDiagnostic, close);
  streams.set(streamId, { submit, call, sessionId });
  res.once('close', close);
  child.once('close', close);
  child.on('error', close);
  child.stdin.on('error', close);

  function onDiagnostic(line) {
    if (closed || line.toString('utf8').trimEnd() !== 'stream ready') {
      return;
    }
    ready = true;
    clearTimeout(readyTimer);
    stopDiagnostics();
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    write({ type: 'ready', streamId });
  }

  function receive(line) {
    if (closed) {
      return;
    }
    const frame = decodeObject(line);
    if (!ready || !pendingId || !frame || frame.id !== pendingId || !isReply(frame.reply) ||
        Object.keys(frame).length !== 2 || Buffer.byteLength(JSON.stringify(frame.reply)) > REPLY_LIMIT) {
      close();
      return;
    }
    clearTimeout(replyTimer);
    pendingId = null;
    const reply = hideObsolete ? filteredTaskPage(frame.reply) : frame.reply;
    hideObsolete = false;
    if (pendingCall) {
      const completed = pendingCall;
      pendingCall = null;
      completed.resolve(reply);
    } else {
      write({ type: 'reply', id: frame.id, reply });
    }
  }

  function write(frame) {
    if (!res.write(JSON.stringify(frame) + '\n')) {
      child.stdout.pause();
      res.once('drain', () => child.stdout.resume());
    }
  }

  function close() {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(readyTimer);
    clearTimeout(replyTimer);
    streams.delete(streamId);
    stopOutput();
    stopDiagnostics();
    child.kill();
    pendingCall?.reject(new HttpError(502, 'unavailable', 'The gateway could not read from Gyldan.'));
    pendingCall = null;
    if (res.destroyed || res.writableEnded) {
      return;
    }
    if (res.headersSent) {
      res.end();
    } else {
      sendError(res, 502, 'unavailable', 'The gateway could not open a Glade stream.');
    }
  }

  function call(command) {
    return new Promise((resolve, reject) => {
      void submit(randomUUID(), command, { resolve, reject }).catch(reject);
    });
  }

  async function submit(id, command, onReply = null) {
    if (!ready || closed) {
      throw new HttpError(409, 'stream_unavailable', 'Reconnect to Glade before submitting commands.');
    }
    if (pendingId || res.writableNeedDrain) {
      throw new HttpError(429, 'busy', 'Another command is in progress. Retry this request.');
    }
    pendingId = id;
    pendingCall = onReply;
    if (command.op === 'task.list' && Object.hasOwn(command.args, 'hide_obsolete')) {
      const { hide_obsolete, ...args } = command.args;
      hideObsolete = hide_obsolete;
      command = { ...command, args };
    }
    replyTimer = setTimeout(close, REPLY_TIMEOUT);
    try {
      await new Promise((resolveWrite, reject) => {
        child.stdin.write(JSON.stringify({ id, command }) + '\n', (error) => {
          if (error) {
            reject(error);
          } else {
            resolveWrite();
          }
        });
      });
    } catch {
      close();
      if (commands[command.op].write) {
        throw new HttpError(502, 'outcome_unknown', 'The save outcome is unknown. Retry with the same request ID.');
      }
      throw new HttpError(502, 'unavailable', 'The gateway could not read from Gyldan.');
    }
  }
}

function filteredTaskPage(reply) {
  if (!reply.ok) return reply;
  const { tasks } = reply.result;
  if (!Array.isArray(tasks) || tasks.some(task => !jsonObject(task) || !isText(task.status))) {
    return { v: 1, ok: false, error: { code: 'unavailable', message: 'Gyldan returned an invalid task page.' } };
  }
  return { ...reply, result: { ...reply.result, tasks: tasks.filter(task => task.status !== 'obsolete') } };
}

function requireSelection(selection, expectedRevision) {
  if (selection.revision !== expectedRevision) {
    throw new HttpError(409, 'selection_changed', 'The desktop changed handles. Refresh and try again.');
  }
}

function getStream(streams, streamId, sessionId) {
  const stream = streams.get(streamId);
  if (!stream || stream.sessionId !== sessionId) {
    throw new HttpError(409, 'stream_unavailable', 'Reconnect to Glade before submitting commands.');
  }
  return stream;
}

function desktopScope(sessionId, desktopId) {
  return `${sessionId}:${desktopId}`;
}

async function runCommand(req, res, streams, selections, sessionId) {
  try {
    const { streamId, id, command, desktopId, selectionRevision } = await readSubmission(req);
    const stream = getStream(streams, streamId, sessionId);
    const selection = selections.get(desktopScope(sessionId, desktopId));
    requireSelection(selection, selectionRevision);
    if (selection.handleId !== (command.handle_id?.toLowerCase() ?? null)) {
      throw new HttpError(409, 'selection_changed', 'The command did not target the desktop’s active handle.');
    }
    await stream.submit(id, command);
    if (!res.destroyed) {
      send(res, 202, { type: 'queued', id });
    }
  } catch (error) {
    sendRequestError(req, res, error);
  }
}

function sendRequestError(req, res, error) {
  if (res.destroyed) {
    return;
  }
  if (error instanceof HttpError) {
    if (error.status === 413) {
      req.resume();
      res.setHeader('Connection', 'close');
    }
    sendError(res, error.status, error.code, error.message);
    return;
  }
  sendError(res, 400, 'invalid_request', 'The gateway could not read the submitted request.');
}

async function changeSelection(req, res, streams, selections, sessionId, scope) {
  try {
    const intent = await readBody(req);
    if (!intent || Object.keys(intent).length !== 3 || !isUuid(intent.streamId) ||
        !Number.isSafeInteger(intent.expectedRevision) || (intent.handleId !== null && !isUuid(intent.handleId))) {
      throw new HttpError(400, 'invalid_request', 'Send a handle ID, expected selection revision, and stream ID.');
    }
    const stream = getStream(streams, intent.streamId, sessionId);
    const selection = selections.get(scope);
    requireSelection(selection, intent.expectedRevision);
    const handleId = intent.handleId?.toLowerCase() ?? null;
    if (handleId !== selection.handleId) {
      if (handleId !== null) {
        const verified = await stream.call({ v: 1, op: 'workspace.get', args: {}, handle_id: handleId });
        if (!verified.ok && verified.error.code === 'busy') {
          throw new HttpError(429, 'busy', verified.error.message);
        }
        if (!verified.ok || verified.result.handle?.id !== handleId) {
          throw new HttpError(409, 'unavailable', 'This handle is unavailable in the current session.');
        }
      }
      requireSelection(selections.get(scope), intent.expectedRevision);
      selections.set(scope, handleId);
    }
    if (!res.destroyed) {
      send(res, 200, selections.get(scope));
    }
  } catch (error) {
    sendRequestError(req, res, error);
  }
}

function openWatch(res, mount, startWatch, watches, scope, selection, path) {
  if (watches.size >= 2 * STREAM_LIMIT) {
    sendError(res, 429, 'busy', 'Close another Gyldan watch first.');
    return;
  }
  let child;
  try {
    child = startWatch(mount);
  } catch {
    sendError(res, 503, 'unavailable', 'The Gyldan reader could not start.');
    return;
  }
  const watch = { scope, close };
  watches.add(watch);
  const timer = setTimeout(close, REPLY_TIMEOUT);
  const stopReading = receiveLines(child.stdout, REPLY_LIMIT, line => {
    let reply;
    try {
      reply = decodeObject(line);
    } catch {
      close();
      return;
    }
    if (!isReply(reply)) {
      close();
      return;
    }
    clearTimeout(timer);
    if (!reply.ok) {
      res.write(JSON.stringify({ type: 'error', selectionRevision: selection.revision, ...reply.error }) + '\n');
      close();
      return;
    }
    res.write(JSON.stringify({ ...reply.result, selectionRevision: selection.revision }) + '\n');
    // Reconnect with a snapshot if a slow reader accumulates more than one full frame.
    if (res.writableLength > REPLY_LIMIT) close();
  }, close);
  function close() {
    if (!watches.delete(watch)) return;
    clearTimeout(timer);
    stopReading();
    child.kill();
    res.end();
  }
  res.on('close', close);
  child.on('error', close);
  child.on('close', close);
  child.stdin.on('error', close);
  child.stderr?.resume();
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  res.flushHeaders();
  const request = path === CONCEPTS
    ? { op: 'workspace.list', args: { view: 'concepts' } }
    : { op: 'workspace.watch', args: {} };
  child.stdin.end(JSON.stringify({ v: 1, ...request,
    ...(selection.handleId === null ? {} : { handle_id: selection.handleId }) }) + '\n');
}

export function createGateway(mount, startChild = launchGlade, startWatch = mount?.conceptsShare
  ? current => launchGlade(current, 'watch', current.conceptsShare, current.conceptsNode) : undefined,
  startWorkspaceWatch = mount?.workspaceWatchShare
    ? current => launchGlade(current, 'watch', current.workspaceWatchShare, current.workspaceWatchNode) : undefined) {
  const localAccess = mount?.localAccess === true;
  const tokenDigest = mount && !localAccess ? digest(mount.token) : null;
  const streams = new Map();
  const watches = new Set();
  // Each viewer session can have several desktops with independent handles.
  let revision = randomInt(2 ** 40);
  const initialSelection = { handleId: null, revision };
  const byScope = new Map();
  const selections = {
    get(scope) {
      return byScope.get(scope) ?? initialSelection;
    },
    set(scope, handleId) {
      revision += 1;
      byScope.set(scope, { handleId, revision });
      for (const watch of watches) {
        if (watch.scope === scope) watch.close();
      }
    },
  };
  let submitting = 0;
  return (req, res, next) => {
    const path = req.url?.split('?', 1)[0];
    const watchPath = path === CONCEPTS || path === WORKSPACE_WATCH;
    if (path !== CONFIG && path !== COMMAND && path !== STREAM && path !== SELECTION && !watchPath) {
      next();
      return;
    }
    if (!localRequest(req)) {
      sendError(res, 403, 'forbidden', 'Use the viewer on its local origin.');
      return;
    }
    const requiredMethod = path === COMMAND ? 'POST' : 'GET';
    if (req.method !== requiredMethod && !(path === SELECTION && req.method === 'PUT')) {
      res.setHeader('Allow', path === SELECTION ? 'GET, PUT' : requiredMethod);
      sendError(res, 405, 'invalid_request', 'This route does not support the request method.');
      return;
    }
    const permitted = mount && (localAccess || authorized(req, tokenDigest));
    if (path === CONFIG) {
      if (permitted) {
        const { mountId, label, roles } = mount;
        send(res, 200, {
          available: true, authorized: true, mountId, label, roles,
          ...(localAccess ? { requiresToken: false } : {}),
          ...(startWatch ? { conceptsWatch: true } : {}),
          ...(startWorkspaceWatch ? { workspaceWatch: true } : {}),
        });
      } else {
        send(res, 200, mount ? { available: true, authorized: false } : { available: false });
      }
      return;
    }
    let desktopId;
    let expectedRevision;
    if (path === SELECTION || watchPath) {
      const query = new URLSearchParams(req.url.slice(path.length));
      const value = query.get('desktopId');
      desktopId = Number(value);
      if (query.size !== (path === SELECTION ? 1 : 2) || !value || !/^[1-9][0-9]*$/.test(value) || !isDesktopId(desktopId)) {
        sendError(res, 400, 'invalid_request', 'Choose a valid Gryth desktop.');
        return;
      }
      if (watchPath) {
        const revision = query.get('selectionRevision');
        expectedRevision = Number(revision);
        if (revision === null || !/^[0-9]+$/.test(revision) || !Number.isSafeInteger(expectedRevision)) {
          sendError(res, 400, 'invalid_request', 'Choose a valid selection revision.');
          return;
        }
      }
    }
    if (!mount) {
      sendError(res, 503, 'unavailable', 'Live Gyldan access is not configured.');
      return;
    } else if (!permitted) {
      sendError(res, 401, 'unauthorized', 'Enter the viewer access token.');
      return;
    }
    const suppliedSession = req.headers[VIEWER_SESSION_HEADER];
    if (!isUuid(suppliedSession)) {
      sendError(res, 400, 'invalid_request', 'Send a valid viewer session ID.');
      return;
    }
    const sessionId = suppliedSession.toLowerCase();
    const scope = desktopId === undefined ? undefined : desktopScope(sessionId, desktopId);
    if (path === STREAM) {
      openStream(res, mount, streams, startChild, sessionId);
    } else if (watchPath) {
      const selection = selections.get(scope);
      const start = path === CONCEPTS ? startWatch : startWorkspaceWatch;
      if (!start) {
        sendError(res, 503, 'unavailable', 'The Gyldan watch is not configured.');
      } else if (selection.revision !== expectedRevision) {
        sendError(res, 409, 'selection_changed', 'The desktop’s active handle changed.');
      } else {
        openWatch(res, mount, start, watches, scope, selection, path);
      }
    } else if (path === SELECTION && req.method === 'GET') {
      send(res, 200, selections.get(scope));
    } else if (submitting >= SUBMISSION_COUNT_LIMIT) {
      sendError(res, 429, 'busy', 'The gateway is receiving too many commands.');
    } else {
      submitting += 1;
      const request = path === SELECTION
        ? changeSelection(req, res, streams, selections, sessionId, scope)
        : runCommand(req, res, streams, selections, sessionId);
      return request.finally(() => { submitting -= 1; });
    }
  };
}

function containsFile(root, file) {
  const path = relative(root, file);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

function servedRoots(config) {
  const roots = [
    config.root,
    ...config.server.fs.allow,
    config.publicDir,
    resolve(config.root, config.build.outDir),
  ];
  return roots.filter(Boolean).flatMap((root) => {
    try {
      return [root, realpathSync(root)];
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [root];
      }
      throw error;
    }
  });
}

export function gyldGateway(env) {
  function install(server) {
    const mount = loadMount(env);
    if (mount && servedRoots(server.config).some((root) =>
      containsFile(root, mount.keyPath) || containsFile(root, mount.keyFile))) {
      throw new Error('Keep the Glade key file outside the viewer and its served dependencies');
    }
    server.middlewares.use(createGateway(mount));
  }
  return { name: 'gyld-local-gateway', configureServer: install, configurePreviewServer: install };
}
