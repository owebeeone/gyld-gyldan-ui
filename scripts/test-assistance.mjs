import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { evaluatePage, waitFor, withChrome } from './chrome-test.mjs';

const [viewer, chrome, config, chopstitch, mode] = process.argv.slice(2);
if (!viewer || !chrome || !config || !chopstitch || (mode !== undefined && mode !== '--write')) {
  throw new Error('Usage: node scripts/test-assistance.mjs <viewer-url> <chrome> <assistance-config> <chopstitch-workspace> [--write]');
}
const writeMode = mode === '--write';
const zoomGrip = 'Desktop.UiZoom';
const focusedPaneGrip = 'Gyld.Assistance.FocusedPane';

async function withMcp(exercise) {
  const bridge = resolve(chopstitch, 'glial-assistance-mcp');
  const child = spawn(process.execPath, [
    join(bridge, 'node_modules/tsx/dist/cli.mjs'),
    '--tsconfig', join(bridge, 'tsconfig.json'),
    join(bridge, 'src/cli.ts'), resolve(config),
    resolve(chopstitch, 'taut/corpus/glade.ir.json'),
  ], { stdio: ['pipe', 'pipe', 'inherit'] });
  const stopped = new Promise((resolve) => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  const messages = lines[Symbol.asyncIterator]();
  let launchError;
  child.on('error', (error) => {
    launchError = error;
    lines.close();
  });
  child.stdin.on('error', (error) => {
    launchError ??= error;
    lines.close();
  });

  let sequence = 0;
  async function call(method, params = {}) {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    let timer;
    try {
      const line = await Promise.race([
        messages.next(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`MCP timed out answering ${method}`)), 15_000);
        }),
      ]);
      if (line.done) {
        throw launchError ?? new Error(`MCP stopped before answering ${method}`);
      }
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id, 'MCP response correlation');
      if (reply.error) {
        throw new Error(`MCP ${method} failed: ${reply.error.message}`);
      }
      return reply.result;
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    const initialization = await call('initialize');
    assert.equal(initialization.serverInfo.name, 'glial-assistance-slice');
    const { tools } = await call('tools/list');
    assert.ok(tools.some(({ name }) => name === 'readState'), 'MCP does not provide readState');
    await exercise(async (name, args = {}) =>
      (await call('tools/call', { name, arguments: args })).structuredContent);
  } finally {
    child.stdin.end();
    lines.close();
    const exited = await Promise.race([stopped.then(() => true), pause(3_000, false, { ref: false })]);
    if (!exited) {
      child.kill('SIGKILL');
      await stopped;
    }
  }
}

function readValues(result, allowZoomWrites = false) {
  assert.equal(result.status, 'observed', 'MCP did not return the paired state');
  const { state } = result.payload;
  const allowlist = new Set([
    'Doc.WorkspaceName', 'Desktop.Current', 'Desktop.FocusedWindow',
    'Desktop.TabLinks', 'Gyld.Destination', focusedPaneGrip, zoomGrip,
  ]);
  assert.ok(state.values.length > 0, 'The paired projection was empty');
  assert.ok(state.values.every((entry) => allowlist.has(entry.grip)), 'A grip outside the viewer allowlist was exposed');
  const writable = state.values.filter((entry) => entry.writable || entry.ref !== undefined);
  if (allowZoomWrites) {
    assert.equal(writable.length, 1, 'The projection must expose exactly one writable setting');
    const [zoom] = writable;
    assert.equal(zoom.grip, zoomGrip);
    assert.equal(zoom.role, 'owner');
    assert.deepEqual(zoom.path, []);
    assert.equal(zoom.writable, true);
    assert.equal(typeof zoom.ref, 'string');
    assert.equal(typeof zoom.value, 'number');
  } else {
    assert.equal(writable.length, 0, 'The projection grants write authority');
  }
  return state.values;
}

const focusedPane = (values) => values.find((entry) =>
  entry.grip === focusedPaneGrip && entry.role === 'owner' && entry.path.length === 0)?.value;

async function exerciseZoom(invoke, token, evaluate, click) {
  const readZoom = async () => {
    const result = await invoke('readState', { token });
    const setting = readValues(result, true).find((entry) => entry.writable);
    const { revision, sequence } = result.payload;
    return { ref: setting.ref, value: setting.value, expected: { revision, sequence } };
  };
  const write = ({ ref, expected }, value) => invoke('writeValue', { token, ref, value, expected });
  const rendered = (zoom) => evaluate(`(() => {
    const desktop = document.querySelector('[data-gryth-desktop]');
    return desktop !== null && Number(desktop.style.zoom || 1) === ${zoom};
  })()`);
  const scaleRow = `Array.from(document.querySelectorAll('.settings-facet .settings-row'))
    .find(row => row.firstElementChild?.textContent === 'Scale')`;
  const scaleLabel = () => evaluate(`(${scaleRow})?.querySelector('.settings-val')?.textContent`);
  const changeScale = (direction) => evaluate(`(${scaleRow})?.querySelector('button:${direction}-of-type')?.click()`);
  const sidebarWidth = () => evaluate("document.querySelector('[data-gryth-desktop] .sidebar')?.getBoundingClientRect().width");

  await click('+ Settings');
  await waitFor('Gryth Settings scale', async () => await scaleLabel() === '100%');
  const startWidth = await sidebarWidth();
  assert.ok(startWidth > 0, 'The desktop sidebar is missing');
  await changeScale('last');
  await waitFor('manual scale change appears in the workspace', async () =>
    await scaleLabel() === '105%' && await rendered(1.05));
  assert.equal((await readZoom()).value, 1.05, 'MCP did not read the Settings scale');
  assert.ok(await sidebarWidth() > startWidth, 'The manual scale change did not enlarge the desktop');
  await changeScale('first');
  await waitFor('manual scale restoration', () => rendered(1));

  const original = await readZoom();
  assert.equal(original.value, 1);
  assert.equal(await rendered(original.value), true);
  await click('Refresh state');
  assert.equal((await write(original, 1.6)).status, 'invalid', 'An out-of-range zoom write was accepted');
  assert.equal((await readZoom()).value, original.value);

  assert.equal((await write(original, 1.1)).status, 'applied', 'Zoom write failed');
  const updated = await readZoom();
  assert.equal(updated.value, 1.1);
  await waitFor('desktop renders the updated zoom', async () =>
    await rendered(1.1) && await scaleLabel() === '110%');
  assert.ok(await sidebarWidth() > startWidth * 1.08, 'The MCP zoom did not enlarge the desktop');
  assert.equal((await write(original, 1.2)).status, 'conflict', 'A stale zoom write was accepted');
  assert.equal((await write(updated, original.value)).status, 'applied', 'Restoring zoom failed');
  assert.equal((await readZoom()).value, original.value);
  await waitFor('desktop renders the restored zoom', () => rendered(original.value));
}

async function exercise(page, invoke) {
  const evaluate = (expression) => evaluatePage(page, expression);
  const click = (name) => waitFor(name, () => evaluate(`
    (() => {
      const button = [...document.querySelectorAll('button')].find((item) =>
        item.getClientRects().length && !item.disabled
        && (item.getAttribute('aria-label') ?? item.innerText).replace(/\\s+/g, ' ').trim() === ${JSON.stringify(name)}
      );
      if (!button) return false;
      button.click();
      return true;
    })()
  `));
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await page.send('Page.navigate', { url: viewer });
  await click(writeMode ? 'Enable read/write inspection' : 'Enable inspection');
  const label = await waitFor('the browser inspection label', () =>
    evaluate('document.body?.innerText.match(/Gryth viewer · [0-9a-f]{8}/)?.[0]'));
  await evaluate("document.querySelector('.gyld-assistance-snapshot summary').click()");
  const snapshot = () => evaluate(`JSON.parse(document.querySelector('[aria-label="Shared viewer state"]')?.textContent ?? 'null')`);
  const initial = await waitFor('the local state snapshot', snapshot);
  readValues({ status: 'observed', payload: initial });
  const session = await waitFor('this browser’s MCP session', async () => {
    const { sessions } = await invoke('listSessions');
    const matching = sessions.filter((item) => item.identity.application === 'gyld-viewer' && item.label === label);
    assert.ok(matching.length < 2, 'More than one MCP session matches the browser label');
    return matching[0];
  });
  const pairing = await invoke('requestPairing', { sessionKey: session.sessionKey });
  assert.equal(pairing.status, 'pending');
  const { token } = pairing;
  assert.ok(token, 'The pairing response contained no token');
  const unpaired = await invoke('readState', { token });
  assert.ok(['ended', 'refused'].includes(unpaired.status), 'MCP read state before consent');
  assert.equal(unpaired.payload?.state, undefined, 'The unpaired response contained state');
  await click(writeMode ? 'Accept write pairing' : 'Accept pairing');
  const accepted = await waitFor('accepted pairing', async () => {
    const result = await invoke('pairingStatus', { token });
    return result.status === 'accepted' && result;
  });
  assert.deepEqual(Object.keys(accepted.payload.capabilities.actions).sort(), writeMode ? ['browseConceptRecords', 'writeValue'] : []);
  const before = readValues(await invoke('readState', { token }), writeMode);
  assert.ok(before.some((entry) => entry.grip === 'Doc.WorkspaceName' && typeof entry.value === 'string'), 'No workspace state was exposed');
  await click('Open live Documents');
  await waitFor('the Document List pane in MCP state', async () =>
    focusedPane(readValues(await invoke('readState', { token }), writeMode)) === 'Document List');
  await click('Refresh state');
  await waitFor('the Document List pane in the refreshed local snapshot', async () =>
    focusedPane(readValues({ status: 'observed', payload: await snapshot() })) === 'Document List');
  const browse = ({ payload: { sequence, revision } }, args) => invoke('invokeAction', {
    token, action: 'browseConceptRecords', arguments: args, expected: { sequence, revision },
  });
  const documentList = await invoke('readState', { token });
  assert.equal((await browse(documentList, { concept: 'Component' })).status, writeMode ? 'invalid' : 'unsupported',
    'Navigation must require the write grant and a focused Concepts pane');
  await click('+ Concepts');
  const concepts = await waitFor('the Concepts pane in MCP state', async () => {
    const observed = await invoke('readState', { token });
    return focusedPane(readValues(observed, writeMode)) === 'Concepts' && observed;
  });
  if (writeMode) {
    assert.equal((await browse(documentList, { concept: 'Component' })).status, 'conflict');
    await waitFor('the Component concept in the active view', () =>
      evaluate("Boolean(document.querySelector('[aria-label=\"Browse records for Component\"]'))"));
    const ready = await invoke('readState', { token });
    assert.equal((await browse(ready, { concept: 'Component', extra: true })).status, 'invalid');
    assert.equal((await browse(ready, { concept: 'No matching concept' })).status, 'invalid');
    assert.equal((await browse(ready, { concept: 'Component' })).status, 'applied');
    await waitFor('the Component record list opened by MCP', () => evaluate(
      "[...document.querySelectorAll('[data-generated-panel=\"list\"] h2')].some(heading => heading.textContent === 'Component')"));
    await exerciseZoom(invoke, token, evaluate, click);
  }
  await click('Stop sharing');
  const stopped = await invoke('readState', { token });
  assert.ok(['refused', 'ended', 'unavailable', 'unknown'].includes(stopped.status), 'MCP read state after sharing stopped');
  assert.equal(stopped.payload?.state, undefined, 'The revoked response contained state');
  assert.ok(['refused', 'ended', 'unavailable', 'unknown'].includes(
    (await browse(concepts, { concept: 'Component' })).status), 'MCP browsed records after sharing stopped');
}

const scratch = await mkdtemp(join(tmpdir(), 'gyld-assistance-smoke-'));
try {
  await withMcp((invoke) => withChrome(chrome, join(scratch, 'chrome-'), (page) => exercise(page, invoke)));
  console.log(writeMode
    ? 'Verified approved record navigation, zoom writes, stale action rejection, and revocation through Glade.'
    : 'Verified explicit pairing, fresh read-only viewer state, and revocation through Glade.');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
