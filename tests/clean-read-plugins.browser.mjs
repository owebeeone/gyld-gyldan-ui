import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const chrome = process.argv[2];
assert.ok(chrome, 'Pass the path to Chrome or Chromium.');
const profileRoot = resolve(root, '.vite-cache');
await mkdir(profileRoot, { recursive: true });
const profile = await mkdtemp(join(profileRoot, 'read-plugins-'));
const fixture = '/__read_plugins';
const server = await createServer({
  root, configLoader: 'native', cacheDir: join(profile, 'vite'),
  server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/.vite-cache/**'] } },
  plugins: [{ name: 'read-plugin-test-fixture', configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      if (request.url !== fixture) return next();
      response.setHeader('Content-Type', 'text/html');
      const html = '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>' +
        '<script type="module" src="/tests/clean-read-plugins.fixture.tsx"></script></body></html>';
      response.end(await vite.transformIndexHtml(fixture, html));
    });
  } }],
});

async function eventually(label, job, timeout = 20000) {
  const limit = Date.now() + timeout;
  let last;
  while (Date.now() < limit) {
    try { if (last = await job()) return last; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  if (last instanceof Error) throw new Error(label, { cause: last });
  throw new Error(`Timed out waiting for ${label}.`);
}

let browser;
let wire;
try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}${fixture}`;
  browser = spawn(chrome, ['--headless', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
    '--window-size=1350,920', `--user-data-dir=${profile}`, url], { stdio: 'ignore', windowsHide: true });
  const port = await eventually('Chrome debug port', async () => {
    const active = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
    return active.split('\n')[0];
  });
  const target = await eventually('browser fixture', async () => {
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return tabs.find(tab => tab.type === 'page' && tab.url === url)?.webSocketDebuggerUrl;
  });
  wire = new WebSocket(target);
  await new Promise((resolve, reject) => {
    wire.addEventListener('open', resolve, { once: true });
    wire.addEventListener('error', reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  const errors = [];
  wire.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    if (event.method === 'Runtime.exceptionThrown') errors.push(event.params.exceptionDetails.exception?.description ?? event.params.exceptionDetails.text);
    if (!pending.has(event.id)) return;
    const { done, failed } = pending.get(event.id);
    pending.delete(event.id);
    if (event.error) failed(new Error(event.error.message));
    else done(event.result);
  });
  const send = (method, params = {}) => new Promise((done, failed) => {
    const id = ++nextId;
    pending.set(id, { done, failed });
    wire.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (label, expression) => eventually(label, () => evaluate(expression));
  const contains = text => `document.body.textContent.includes(${JSON.stringify(text)})`;
  function click(label, aria = false) {
    return wait(`action ${label}`, `(() => {
      const button = [...document.querySelectorAll('article.gyld-view button')].find(button =>
        !button.disabled && button.getBoundingClientRect().width > 0 && ${aria ? 'button.getAttribute("aria-label")' : 'button.textContent.trim()'} === ${JSON.stringify(label)});
      if (!button) return false;
      button.click();
      return true;
    })()`);
  }

  await send('Runtime.enable');
  try {
    await wait('initial Concepts list', contains('Inherits Document'));
  } catch (error) {
    const detail = await evaluate(`({ page: document.body.innerText, calls: window.featureProbe?.calls })`);
    throw new Error(`${error.message} ${JSON.stringify({ ...detail, errors })}`, { cause: error });
  }
  await wait('release results', contains('Validate results'));
  await wait('native Concepts delta', contains('Model'));
  await wait('native Concepts provenance', contains('From Reference handle'));
  await click('Graph view');
  await wait('inheritance overview', `!!document.querySelector('[data-concept-id="design"]')`);
  // The overview draws references only for the concept under the pointer or keyboard.
  assert.equal(await evaluate(`!!document.querySelector('[data-reference-property="traces"]')`), false);
  await wait('focus Design', `(() => { const node = document.querySelector('[data-concept-id="design"]'); if (node) { node.click(); return true; } })()`);
  await wait('typed edges', `!!document.querySelector('[data-reference-property="traces"]')`);
  await wait('relationship details', contains('References'));
  const scale = `document.querySelector('[aria-label="Graph zoom level"]').textContent`;
  const fitted = await evaluate(scale);
  await click('Zoom in', true);
  const zoom = await wait('changed graph zoom', `(${scale} === ${JSON.stringify(fitted)} ? null : ${scale})`);
  const conceptTab = await wait('concept tab', 'featureProbe.tab(featureProbe.tool.concepts)');
  const releaseTab = await wait('release tab', 'featureProbe.tab(featureProbe.tool.release)');
  await evaluate(`featureProbe.remember(${JSON.stringify(conceptTab)}); featureProbe.move(${JSON.stringify(conceptTab)}, ${JSON.stringify(releaseTab)})`);
  await wait('switched pane retains selected design', `!!document.querySelector('[data-concept-id="design"][aria-pressed="true"]')`);
  assert.equal(await evaluate(`featureProbe.same(${JSON.stringify(conceptTab)})`), true);
  await evaluate('featureProbe.durable()');
  await send('Page.reload');
  await wait('reload retains selected design', `!!document.querySelector('[data-concept-id="design"][aria-pressed="true"]')`);
  await wait('reload retains saved graph zoom', `document.querySelector('[aria-label="Graph zoom level"]')?.textContent === ${JSON.stringify(zoom)}`);
  await evaluate('featureProbe.open(featureProbe.tool.concepts)');
  await wait('independent second Concepts pane', `!!document.querySelector('[data-concept-list-id="design"]')`);
  assert.equal(await evaluate(`featureProbe.calls.filter(call => call[1] === 'concepts opened').length`), 1);
  await click('Refresh concepts');
  await wait('manual native refresh reopens one reader', `featureProbe.calls.filter(call => call[1] === 'concepts opened').length === 2`);
  await wait('refreshed native reader delivers to both panes', `!!document.querySelector('[data-concept-list-id="design"]') && !!document.querySelector('[data-concept-id="design"][aria-pressed="true"]')`);
  assert.equal(await evaluate(`featureProbe.calls.filter(call => call[1] === 'concepts opened').length`), 2);
  await evaluate('featureProbe.switchHandle()');
  await wait('new handle destinations', contains('Other concept'));
  await wait('obsolete Concepts reader tears down', `featureProbe.calls.some(([key, event]) => key === 'one' && event === 'concepts closed')`);
  assert.equal(await evaluate(`!!document.querySelector('[data-concept-id="design"]')`), false);
  assert.equal(await evaluate(`featureProbe.calls.some(([, request]) => request.args?.view === 'concepts')`), false);
  await evaluate('featureProbe.disableConceptStream()');
  await wait('Concepts list fallback', contains('Fallback concept'));
  assert.equal(await evaluate(`featureProbe.calls.filter(([, request]) => request.args?.view === 'concepts').length`), 1);

  await evaluate(`featureProbe.open(featureProbe.tool.sessions, 'second')`);
  await wait('links beyond first session page', contains('Load more sessions to find the linked session.'));
  await click('Load more');
  await wait('highlight linked session after paging', `document.querySelector('strong[aria-current="true"]')?.textContent === 'Second session'`);
  await evaluate('featureProbe.durable()');
  await send('Page.reload');
  await wait('Glial restores Sessions page demand', `document.querySelector('strong[aria-current="true"]')?.textContent === 'Second session'`);
  await evaluate('featureProbe.switchHandle()');
  await wait('Sessions page demand stays local to its handle', `!${contains('Second session')} && ${contains('Load more sessions to find the linked session.')}`);
  await evaluate('featureProbe.disableConceptStream()');
  await wait('Sessions page demand returns with its handle', `document.querySelector('strong[aria-current="true"]')?.textContent === 'Second session'`);
  const sessionTab = await wait('session tab', 'featureProbe.tab(featureProbe.tool.sessions)');
  await evaluate(`featureProbe.remember(${JSON.stringify(sessionTab)}); featureProbe.retarget(${JSON.stringify(sessionTab)}, 'first')`);
  await wait('live Sessions retarget', `document.querySelector('strong[aria-current="true"]')?.textContent === 'First session'`);
  assert.equal(await evaluate(`featureProbe.same(${JSON.stringify(sessionTab)})`), true);
  await click('Open linked task');
  await wait('linked session opens its task', `featureProbe.hasLink(featureProbe.tool.taskRecord, 'task-b')`);

  await evaluate('featureProbe.open(featureProbe.tool.activity)');
  await wait('activity outputs', contains('Build results'));
  await click('Open task');
  await click('Open document');
  await wait('activity opens the right task', `featureProbe.hasLink(featureProbe.tool.taskRecord, 'task-a')`);
  await wait('activity opens the right document', `featureProbe.hasLink(featureProbe.tool.documentRecord, 'doc-a')`);
  await evaluate('featureProbe.open(featureProbe.tool.activity)');
  await wait('second Activity pane', 'featureProbe.sameToolCount(featureProbe.tool.activity) === 2');
  await wait('second Activity pane renders the same result', `document.querySelectorAll('[data-gryth-tool="gyld.activity"] li.gyld-row').length === 2`);
  assert.equal(await evaluate(`featureProbe.calls.filter(([, request]) => request.args?.view === 'activity').length`), 1);
  await evaluate('featureProbe.watchWorkspace(); featureProbe.open(featureProbe.tool.handles)');
  await wait('initial reads while configured workspace watch is silent', `featureProbe.calls.some(([key, event]) => key === 'workspace' && event === 'workspace waiting') &&
    featureProbe.calls.some(([key, request]) => key === 'workspace' && request.args?.view === 'activity') &&
    ${contains('Proof project')} && ${contains('Workspace handle 0')}`);
  await evaluate('featureProbe.publishWorkspaceChange(false, true)');
  await wait('handle-only update refreshes handles', contains('Workspace handle 1'));
  const activityReads = `featureProbe.calls.filter(([key, request]) => key === 'workspace' && request.args?.view === 'activity').length`;
  assert.equal(await evaluate(activityReads), 1);
  await evaluate('featureProbe.publishWorkspaceChange(true, false)');
  await wait('data update refreshes both matching Activity panes', `document.querySelectorAll('[data-gryth-tool="gyld.activity"] li.gyld-row').length === 2 && ${contains('Live build 1')}`);
  assert.equal(await evaluate(activityReads), 2);
  await evaluate('featureProbe.open(featureProbe.tool.handleExplorer)');
  const explorer = await wait('Handle Explorer tab', 'featureProbe.tab(featureProbe.tool.handleExplorer)');
  const graph = `document.querySelector('[aria-label="Handle hierarchy"]')`;
  const graphWidth = `Number(${graph}?.querySelector('svg')?.getAttribute('viewBox')?.split(' ')[2])`;
  await evaluate(`featureProbe.resize(${JSON.stringify(explorer)}, 780, 570)`);
  const wide = await wait('wide Handle Explorer layout', `(${graphWidth} > 40 ? ${graphWidth} : null)`);
  await wait('Handle Explorer parent links', `${graph}?.querySelectorAll('path[data-parent-id="workspace"][data-child-id]').length === 2`);
  await evaluate(`featureProbe.resize(${JSON.stringify(explorer)}, 295, 460)`);
  const narrow = await wait('responsive Handle Explorer resize', `(${graphWidth} < 28 ? ${graphWidth} : null)`);
  assert.ok(wide > narrow + 12);
  await wait('readable non-overlapping cards at narrow width', `(() => {
    const cards = [...${graph}.querySelectorAll('[data-handle-id]')].map(el => el.getBoundingClientRect());
    return cards.length === 3 && cards.every(card => card.width > 100 && card.height > 50)
      && cards.every((a, index) => cards.slice(index + 1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  })()`);
  await evaluate(`featureProbe.resize(${JSON.stringify(explorer)}, 220, 460); featureProbe.scale(1.5, 15)`);
  await wait('Gryth desktop and text scale settled', `(() => {
    const graph = ${graph};
    return graph?.currentCSSZoom === 1.5 && parseFloat(getComputedStyle(graph).fontSize) > 20;
  })()`);
  await wait('scaled Handle Explorer fits without horizontal scrolling', `(() => {
    const graph = ${graph};
    const canvas = graph.querySelector('.gyld-handle-graph-canvas');
    return graph.scrollWidth <= graph.clientWidth + 1 && canvas.clientWidth <= graph.clientWidth + 1;
  })()`);
  const scaled = await evaluate(graphWidth);
  assert.ok(scaled < 12, 'the graph can fit below its former twelve-em minimum');
  await evaluate('featureProbe.scale(0.7, 7)');
  await wait('Handle Explorer measures again at reduced scale', `(() => {
    const graph = ${graph};
    return Math.abs(graph.currentCSSZoom - 0.7) < 0.01 && ${graphWidth} > ${scaled} + 5 &&
      graph.scrollWidth <= graph.clientWidth + 1 && graph.querySelectorAll('path[data-parent-id]').length === 2;
  })()`);
  assert.deepEqual(errors, []);
  console.log('Concepts, Sessions, Activity, and Release checklist passed in the Gryth desktop.');
} finally {
  wire?.close();
  if (browser && browser.exitCode === null) {
    browser.kill();
    await new Promise(resolve => browser.once('exit', resolve));
  }
  await server.close();
  const parent = await realpath(profileRoot);
  const path = await realpath(profile);
  assert.ok(path.startsWith(parent + sep));
  await rm(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
}
