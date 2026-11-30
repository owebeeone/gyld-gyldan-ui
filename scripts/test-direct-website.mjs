import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { evaluatePage, waitFor, withChrome } from './chrome-test.mjs';

const [website, glade, keyFile, chrome, records] = process.argv.slice(2);
const automatic = keyFile === '--automatic';
const canonical = new URL(website);
const alias = automatic && canonical.hostname === 'localhost' ? canonical.href : undefined;
if (alias) canonical.hostname = '127.0.0.1';
const origin = canonical.origin;
const expectedGlade = new URL(glade).href;
const http = new Set();
const forbidden = [];
const sockets = [];
const sent = [];
const received = [];
let upgraded = false;
let aliasRequests = 0;
let redirected = false;

await withChrome(chrome, join(tmpdir(), 'gyld-direct-website-'), async page => {
  page.observe('Network.requestWillBeSent', ({ request, type, redirectResponse }) => {
    const url = new URL(request.url);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    if (alias && url.href === alias && request.method === 'GET' && type === 'Document') {
      aliasRequests++;
      return;
    }
    if (alias && redirectResponse?.url === alias && redirectResponse.status === 307 && url.href === canonical.href) {
      redirected = true;
    }
    http.add(url.pathname);
    const asset = url.pathname === '/' || /^\/(assets|wallpapers)\//.test(url.pathname)
      || /^\/favicon\.(ico|png)$/.test(url.pathname);
    if (url.origin !== origin || url.search || request.method !== 'GET' || !asset || ['XHR', 'Fetch'].includes(type)) {
      forbidden.push(url.pathname);
    }
  });
  page.observe('Network.webSocketCreated', ({ url }) => sockets.push(new URL(url).href));
  page.observe('Network.webSocketHandshakeResponseReceived', ({ response }) => { upgraded = response.status === 101; });
  for (const [event, frames] of [['webSocketFrameSent', sent], ['webSocketFrameReceived', received]]) {
    page.observe(`Network.${event}`, ({ response }) => {
      if (response.opcode === 2) frames.push(Buffer.from(response.payloadData, 'base64'));
    });
  }
  await page.send('Network.enable');
  await page.send('Page.navigate', { url: website });
  if (!automatic) {
    await waitFor('the normal viewer key form', () =>
      evaluatePage(page, 'Boolean(document.querySelector(\'input[name="viewer-key"]\'))'));
    assert.deepEqual(sockets, []);
    const { root } = await page.send('DOM.getDocument');
    const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[name="viewer-key"]' });
    await page.send('DOM.setFileInputFiles', { nodeId, files: [resolve(keyFile)] });
    await evaluatePage(page, 'document.querySelector("form").requestSubmit()');
  }

  async function checkConcepts(expectedSockets, fromSent = 0, fromReceived = 0) {
    await waitFor('a catalog handle supplied by Glade', async () => {
      const alert = await evaluatePage(page, 'document.querySelector(\'[role="alert"]:not([hidden])\')?.textContent');
      if (alert) throw new Error(alert);
      return evaluatePage(page, 'document.querySelector("[data-gyld-active-handle]")?.textContent?.includes("· Handle ")');
    });
    const conceptRow = '[data-concept-list-id]';
    const conceptOpener = 'button[title="Open Concepts"]';
    await waitFor('the Concepts pane or opener', () => evaluatePage(page,
      `Boolean(document.querySelector(${JSON.stringify(`${conceptRow}, ${conceptOpener}`)}))`));
    await evaluatePage(page, `if (!document.querySelector('${conceptRow}')) document.querySelector('${conceptOpener}')?.click()`);
    const concepts = await waitFor('live Concepts', () => evaluatePage(page,
      `document.querySelectorAll('${conceptRow}').length`));
    const conceptId = await evaluatePage(page, `document.querySelector('${conceptRow}').dataset.conceptListId`);
    assert.deepEqual(forbidden, []);
    assert.ok(http.has('/') && [...http].some(path => path.endsWith('.js')));
    assert.deepEqual(sockets, Array(expectedSockets).fill(expectedGlade));
    assert.ok(upgraded);
    const requests = sent.slice(fromSent);
    assert.ok(requests.some(frame => frame.includes('"op":"viewer.mount.get"')), 'Expected a Glade mount request');
    assert.ok(requests.some(frame => frame.includes('"op":"viewer.selection.get"')), 'Expected a Glade selection request');
    assert.ok(requests.some(frame => frame.includes('"op":"viewer.watch","kind":"concepts"')
      || frame.includes('"op":"workspace.list","args":{"view":"concepts"')), 'Expected a Glade Concepts request');
    assert.ok(conceptId && received.slice(fromReceived).some(frame => frame.includes(conceptId)),
      'Expected a rendered concept in a Glade reply');
    if (automatic) {
      assert.ok(requests.some(frame => frame.includes('viewer-launch/v1\0')), 'Expected one-time Glade redemption');
      assert.ok(requests.some(frame => frame.includes('viewer-resume/v1\0')), 'Expected a Glade session proof');
      assert.equal(await evaluatePage(page, 'location.href'), canonical.href);
      assert.equal(await evaluatePage(page, 'Boolean(document.querySelector(\'input[type="file"], meta[name="gyldan-viewer-launch"]\'))'), false);
    }
    return concepts;
  }

  const concepts = await checkConcepts(1);
  if (alias) assert.ok(aliasRequests === 1 && redirected, 'Expected one redirect to the numeric viewer origin');
  if (records === '--records') {
    const click = selector => evaluatePage(page, `(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    const inspect = (panel, field) => waitFor(`${panel} concept fields`, () => evaluatePage(page,
      `(() => {
        const details = document.querySelector('[aria-label="${panel}"] .gyld-record-presentation');
        if (!details?.querySelector('[data-record-field="${field}"] dd')) return null;
        return { concept: details.querySelector('.gyld-record-concept').textContent, fields: details.querySelectorAll('[data-record-field]').length };
      })()`));
    await waitFor('a task row', () => click('[aria-label="Project tasks"] .gyld-row-main button'));
    const task = await inspect('Task details', 'objective');
    assert.equal(task.concept, 'Work Item');
    await waitFor('the Documents button', () => evaluatePage(page, `(() => {
      const button = [...document.querySelectorAll('button')].find(button => button.textContent === 'Open live Documents');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`));
    await waitFor('a document row', () => click('[aria-label="Project documents"] .gyld-list li > button'));
    const document = await inspect('Document details', 'project');
    assert.match(document.concept, /Document|Design|Note|Plan/);
    for (const operation of ['task.get', 'document.get']) {
      assert.ok(sent.some(frame => frame.includes(`"op":"${operation}"`)), `Expected ${operation} over Glade`);
    }
    assert.ok(received.some(frame => frame.includes('"presentation"')), 'Expected concept-derived fields from Glade');
    console.log(JSON.stringify({ task, document }));
  }
  let reloaded;
  if (automatic) {
    const previous = await evaluatePage(page, 'performance.timeOrigin');
    const fromSent = sent.length;
    const fromReceived = received.length;
    await page.send('Page.reload');
    await waitFor('a reloaded document', async () => (await evaluatePage(page, 'performance.timeOrigin')) > previous);
    reloaded = await checkConcepts(2, fromSent, fromReceived);
  }
  console.log(JSON.stringify({ concepts, reloaded, redirected, sockets, upgraded, framesSent: sent.length, framesReceived: received.length, http: [...http] }));
});
