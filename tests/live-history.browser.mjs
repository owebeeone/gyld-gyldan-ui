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
    const generated = '[data-generated-panel="record"]';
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
    assert.equal(await run(within(clean, 'old authorized page')), false);
    await run('test.page(1, "fresh page after retry")');
    await wait('new page', within(clean, 'fresh page after retry'));
    await run('test.disconnect(1)');
    await wait('transient connection message', within(clean, 'Reconnecting…'));
    assert.equal(await run(within(clean, 'No history yet.')), false);
    await wait('same-scope automatic reconnect', 'test.subscriptions.length === 3');
    assert.equal(await run(within(clean, 'fresh page after retry')), false);
    await run('test.retargetClean()');
    await wait('destination retarget', 'test.subscriptions[2].stopped && test.subscriptions[3]?.record === test.b');
    await run('test.page(2, "retired record page"); test.page(3, "active record page")');
    await click(clean, 'Edit task');
    await wait('retargeted page', within(clean, 'active record page'));
    assert.equal(await run(within(clean, 'retired record page')), false);
    assert.equal(await run(within(clean, 'Reconnecting…')), false);
    await run('test.retargetClean(test.a)');
    await wait('return to first record starts a new stream', 'test.subscriptions[3].stopped && test.subscriptions[4]?.record === test.a');
    assert.equal(await run(within(clean, 'old authorized page')), false);
    assert.equal(await run(within(clean, 'fresh page after retry')), false);
    await run('test.page(4)');
    await wait('returned record is now empty', within(clean, 'No history yet.'));
    assert.equal(await run('test.ordinaryHistoryCalls()'), 0);

    await run('test.openGenerated()');
    await wait('generated history query', 'test.queries[0]?.record === test.a');
    await wait('initial generated loading', within(generated, 'Loading view…'));
    await run('test.queryPage(0)');
    await wait('empty generated history', within(generated, 'No entries.'));
    await wait('workspace change watch', 'test.workspaceWatching()');
    await run('test.changed()');
    await wait('workspace change refreshes generated history', 'test.queries[1]?.record === test.a');
    await run('test.retargetGenerated()');
    await wait('retarget starts a new query', 'test.queries[2]?.record === test.b');
    await run('test.queryPage(1, "late result from the old query"); test.queryPage(2, "retargeted query result")');
    await wait('retargeted query result', within(generated, 'retargeted query result'));
    assert.equal(await run(within(generated, 'late result from the old query')), false);
    console.log('Clean Tasks history retries and reconnects in its active scope. Generated History follows workspace updates and discards retired query results.');
  });
} finally {
  await app.close();
}
