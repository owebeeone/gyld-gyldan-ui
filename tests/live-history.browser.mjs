import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { evaluatePage, waitFor, withChrome } from '../scripts/chrome-test.mjs';

const chrome = process.argv[2];
assert.ok(chrome, 'Pass the path to Chrome or Chromium.');
const route = '/__live_history';
const app = await createServer({
  configLoader: 'native', server: { host: '127.0.0.1', port: 0 },
  plugins: [{ name: 'live-history-fixture', configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      if (request.url !== route) return next();
      response.setHeader('Content-Type', 'text/html');
      response.end(await vite.transformIndexHtml(route,
        '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>' +
        '<script type="module" src="/tests/live-history.fixture.tsx"></script></body></html>'));
    });
  } }],
});
try {
  await app.listen();
  await withChrome(chrome, join(tmpdir(), 'gyld-live-history-'), async page => {
    const run = code => evaluatePage(page, code);
    const clean = '[data-gryth-tool="gyld.task-record"]';
    const within = (selector, text) =>
      `document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(text)})`;
    const wait = (label, code) => waitFor(label, () => run(code));
    const click = (selector, title) => wait(title, `(() => {
      const target = [...document.querySelectorAll(${JSON.stringify(selector + ' button')})]
        .find(button => button.textContent.trim() === ${JSON.stringify(title)} && !button.disabled);
      target?.click();
      return !!target;
    })()`);
    await page.send('Page.navigate', { url: `http://127.0.0.1:${app.httpServer.address().port}${route}` });
    await wait('fixture', 'Boolean(window.test)');
    await run('test.openClean()');
    await wait('first live subscription', 'test.subscriptions.length === 1');
    await wait('initial loading', within(clean, 'Opening task…'));
    await run('test.page(0)');
    await click(clean, 'Edit task');
    await wait('empty success', within(clean, 'No history yet.'));
    await run('test.page(0, "old authorized page")');
    await wait('initial populated page', within(clean, 'old authorized page'));
    await run('test.refuse(0)');
    await wait('terminal scope error', within(clean, 'Task history access was revoked.'));
    assert.equal(await run(within(clean, 'old authorized page')), false);
    assert.equal(await run(within(clean, 'No history yet.')), false);
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(await run('test.subscriptions.length'), 1, 'terminal error queues no automatic retry');

    await click(clean, 'Retry');
    await wait('scoped manual retry', 'test.subscriptions.length === 2');
    await run('test.page(1, "fresh page after retry")');
    await wait('new page', within(clean, 'fresh page after retry'));
    await run('test.disconnect(1)');
    await wait('transient connection message', within(clean, 'Reconnecting…'));
    await wait('same-scope automatic reconnect', 'test.subscriptions.length === 3');
    assert.equal(await run(within(clean, 'fresh page after retry')), false);
    await run('test.retarget()');
    await wait('destination retarget', 'test.subscriptions[2].stopped && test.subscriptions[3]?.record === test.b');
    await run('test.page(2, "retired record page"); test.page(3, "active record page")');
    await click(clean, 'Edit task');
    await wait('retargeted page', within(clean, 'active record page'));
    assert.equal(await run(within(clean, 'retired record page')), false);
    assert.equal(await run(within(clean, 'Reconnecting…')), false);
    assert.equal(await run('test.ordinaryHistoryCalls()'), 0);
    console.log('Clean Tasks distinguishes pending, empty, and failed history and recover only in their active scope.');
  });
} finally {
  await app.close();
}
