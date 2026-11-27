import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { withChrome, waitFor } from '../scripts/test-live-viewer.mjs';

const chrome = process.argv[2];
assert.ok(chrome, 'Pass the path to Chrome or Chromium.');
const route = '/__requirements_editor';
const app = await createServer({
  configLoader: 'native', server: { host: '127.0.0.1', port: 0 },
  plugins: [{ name: 'requirements-editor-fixture', configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url !== route) return next();
      res.setHeader('Content-Type', 'text/html');
      res.end(await vite.transformIndexHtml(route,
        '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>' +
        '<script type="module" src="/tests/clean-requirements.fixture.tsx"></script></body></html>'));
    });
  } }],
});

try {
  await app.listen();
  await withChrome(chrome, join(tmpdir(), 'gyld-requirements-proof-'), async page => {
    const errors = [];
    page.observe('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails.exception?.description ?? event.exceptionDetails.text));
    await page.send('Runtime.enable');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${app.httpServer.address().port}${route}` });
    const run = async expression => {
      const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const wait = (description, expression) => waitFor(description, () => run(expression));
    const text = phrase => `document.body.innerText.includes(${JSON.stringify(phrase)})`;
    const edit = 'form[aria-label="Edit requirements document"]';
    const value = selector => `document.querySelector(${JSON.stringify(selector)})?.value`;
    const set = (selector, next) => wait(`set ${selector}`, `(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      if (!field || field.matches(':disabled')) return false;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(next)});
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      return true;
    })()`);
    const click = (label, scope) => wait(`click ${label}`, `(() => {
      const root = ${scope ? `document.querySelector(${JSON.stringify(scope)})` : 'document'};
      const button = [...root?.querySelectorAll('button') ?? []].find(item => !item.matches(':disabled') &&
        (item.getAttribute('aria-label') ?? item.textContent.trim()) === ${JSON.stringify(label)});
      if (!button) return false;
      button.click(); return true;
    })()`);
    const reads = `requirementsProof.log.filter(request => request.op === 'document.requirements')`;
    const writes = `requirementsProof.log.filter(request => request.op === 'document.update')`;
    const ready = () => wait('editor with two enabled requirement rows',
      `document.querySelectorAll('${edit} [data-requirement-id]').length === 2 && !document.querySelector('${edit} > fieldset').disabled`);
    const list = '[aria-label="Project documents"]';

    try {
      await wait('original Documents list and restored legacy record',
        `!!document.querySelector('${list}') && [...document.querySelectorAll('[aria-label="Document details"]')].some(item => item.textContent.includes('Legacy document'))`);
      await run('requirementsProof.rememberList()');
      await click('Acceptance', list);
      const ids = await run('requirementsProof.id');
      const firstTab = await wait('first record pane', `requirementsProof.tab(${JSON.stringify(ids.document)})`);
      const firstPane = `[data-gryth-tab="${firstTab}"][data-gryth-tool="gyld.document-record"]`;
      await wait('first page revision rejection', text('The document changed while loading.'));
      assert.equal(await run(`${reads}.length`), 1);
      assert.equal(await run(`${reads}[0].args.expected_revision`), 'document-0');
      await run(`requirementsProof.fault('item')`);
      await click('Retry', firstPane);
      await wait('later item revision rejection', text('Gyldan returned an incomplete requirement revision.'));
      assert.ok(await run(`${reads}.some(request => request.args.after && request.args.expected_revision === 'document-0')`));
      await run(`requirementsProof.fault('duplicate')`);
      await click('Retry', firstPane);
      await wait('duplicate across pages rejected', `${reads}.filter(request => request.args.after).length === 2`);
      assert.equal(await run(`!![...document.querySelectorAll('${firstPane} button')].find(item => item.textContent === 'Edit Document')`), false);
      await run(`requirementsProof.fault('')`);
      await click('Retry', firstPane);
      await click('Acceptance', list);
      await click('Edit Document', firstPane);
      await ready();
      assert.equal(await run(`requirementsProof.count(${JSON.stringify(ids.document)})`), 1);

      await click('Second document', list);
      const secondTab = await wait('independent record pane', `requirementsProof.tab(${JSON.stringify(ids.other)})`);
      const secondPane = `[data-gryth-tab="${secondTab}"][data-gryth-tool="gyld.document-record"]`;
      const independent = `${secondPane} form[aria-label="Edit document"] [name="body"]`;
      await click('Edit Document', secondPane);
      await set(independent, 'Independent document draft');
      assert.equal(await run('requirementsProof.sameList()'), true);
      const field = (id, name) => `${edit} [data-requirement-id="${id}"] [name="${name}"]`;
      const first = field(ids.first, 'statement');
      const second = field(ids.second, 'statement');
      const body = `${edit} [name="body"]`;
      assert.ok(await run(`${value(field(ids.first, 'acceptance_criteria'))}.length > 4000`));
      assert.ok(await run(text('Invalid stored priority')));
      assert.equal(await run(`document.querySelectorAll('${edit} button[type="submit"]').length`), 1);
      await set(body, 'Atomic body');
      await set(first, 'Edited first');
      await set(second, 'Edited second');
      await click('Save', edit);
      await wait('row-level priority error', text('Nothing was saved.'));
      assert.equal(await run(`${writes}.length`), 0);
      await set(field(ids.second, 'priority'), 'routine');
      await run('requirementsProof.move()');
      await ready();
      assert.equal(await run('requirementsProof.sameContext()'), true);
      assert.equal(await run(value(second)), 'Edited second');
      await run('requirementsProof.durable()');
      await page.send('Page.reload');
      await ready();
      await wait('independent pane and list restore', `${value(independent)} === 'Independent document draft' && !!document.querySelector('${list}')`);
      assert.equal(await run(value(first)), 'Edited first');
      assert.equal(await run(value(second)), 'Edited second');
      assert.equal(await run(value(body)), 'Atomic body');

      await click('Save', edit);
      await wait('one atomic document and two-row save', text('Document and requirements saved together.'));
      await ready();
      let commands = await run(writes);
      assert.equal(commands.length, 1);
      assert.equal(commands[0].args.expected_revision, 'document-0');
      assert.deepEqual(commands[0].args.requirement_updates.map(update => [update.record_id, update.expected_revision]),
        [[ids.first, 'one-original'], [ids.second, 'two-original']]);
      assert.equal(await run('requirementsProof.state.document.body'), 'Atomic body');
      assert.deepEqual(await run('requirementsProof.state.requirements.map(row => row.statement)'), ['Edited first', 'Edited second']);
      assert.equal(await run(value(independent)), 'Independent document draft');

      await set(body, 'Document-only body');
      await click('Save', edit);
      await wait('save without dirty linked requirements', text('Document saved.'));
      await ready();
      commands = await run(writes);
      assert.equal(commands[1].args.expected_revision, 'document-1');
      assert.equal(commands[1].args.requirement_updates, undefined);

      await set(first, 'Keep this unrelated edit');
      await set(second, 'Retain this conflicted edit');
      await set(body, 'Keep these document edits');
      await run('requirementsProof.changeSecond()');
      await click('Save', edit);
      await wait('one stale row rejects the entire write', text('The record has changed since it was opened.'));
      commands = await run(writes);
      assert.equal(commands[2].args.expected_revision, 'document-2');
      assert.deepEqual(commands[2].args.requirement_updates.map(update => update.expected_revision), ['requirement-1', 'requirement-1']);
      assert.equal(await run('requirementsProof.state.document.body'), 'Document-only body');
      assert.equal(await run('requirementsProof.state.requirements[0].statement'), 'Edited first');
      await click('Reload current values; keep drafts', edit);
      await ready();
      await wait('only the stale requirement is marked', `${text('This requirement changed on Gyldan.')} && ${value(second)} === 'Retain this conflicted edit'`);
      assert.equal(await run(value(first)), 'Keep this unrelated edit');
      assert.equal(await run(value(body)), 'Keep these document edits');
      await click('Use current requirement values', `[data-requirement-id="${ids.second}"]`);
      await wait('explicit reset restores only the conflicted requirement', `${value(second)} === 'Changed by another editor'`);
      assert.equal(await run(value(first)), 'Keep this unrelated edit');

      await set(second, 'Recovered atomic write');
      await run('requirementsProof.loseReply()');
      await click('Save', edit);
      await wait('uncertain request surfaced', text('Check Pending saves'));
      await wait('root receipt recovery', 'requirementsProof.recover()');
      await wait('confirmed recovery reconciles the editor', text('Document and requirements saved together.'));
      await ready();
      commands = await run(writes);
      assert.equal(commands.length, 4);
      assert.deepEqual(commands[3].args.requirement_updates.map(update => update.expected_revision), ['requirement-1', 'external-second']);
      assert.equal(await run(`requirementsProof.log.find(request => request.op === 'command.status')?.args.request_id`), commands[3].request_id);
      assert.deepEqual(await run('requirementsProof.state.requirements.map(row => row.statement)'), ['Keep this unrelated edit', 'Recovered atomic write']);

      await set(body, 'Committed before read failure');
      await run('requirementsProof.failReadAfterSave()');
      await click('Save', edit);
      await wait('confirmed save cannot resend after read failure',
        `${text('Save confirmed. The fresh document cannot be read yet.')} && document.querySelector('${edit} > fieldset').disabled`);
      assert.equal(await run('requirementsProof.state.document.body'), 'Committed before read failure');
      await click('Reload current values; keep drafts', edit);
      await ready();
      assert.equal(await run(`${writes}.length`), 5);
      assert.equal(await run(value(body)), 'Committed before read failure');
      assert.equal(await run(value(independent)), 'Independent document draft');
      assert.deepEqual(errors, []);
    } catch (error) {
      const state = await run('({ text: document.body.innerText.slice(0, 1600), log: window.requirementsProof?.log })').catch(() => undefined);
      throw new Error(`${error.message} ${JSON.stringify({ errors, ...state }).slice(0, 6500)}`, { cause: error });
    }
  });
  console.log('Separate document panes, pinned requirements, atomic batch saves and receipt recovery passed in Gryth.');
} finally {
  await app.close();
}
