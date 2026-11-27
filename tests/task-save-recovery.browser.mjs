import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { evaluatePage, waitFor, withChrome } from '../scripts/test-live-viewer.mjs';

const chrome = process.argv[2];
assert.ok(chrome, 'Pass the path to Chrome or Chromium.');
const route = '/__save_recovery';
const app = await createServer({
  configLoader: 'native', server: { host: '127.0.0.1', port: 0 },
  plugins: [{ name: 'save-recovery-fixture', configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      if (request.url !== route) return next();
      response.setHeader('Content-Type', 'text/html');
      response.end(await vite.transformIndexHtml(route,
        '<!doctype html><html><body><div id="root"></div>' +
        '<script type="module" src="/tests/task-save-recovery.fixture.tsx"></script></body></html>'));
    });
  } }],
});

try {
  await app.listen();
  await withChrome(chrome, join(tmpdir(), 'gyld-save-recovery-'), async page => {
    const errors = [];
    page.observe('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails.exception?.description ?? event.exceptionDetails.text));
    await page.send('Runtime.enable');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${app.httpServer.address().port}${route}` });
    const run = expression => evaluatePage(page, expression);
    const wait = (label, code) => waitFor(label, () => run(code).catch(() => false), 10000);
    const text = contents => `document.body.innerText.includes(${JSON.stringify(contents)})`;
    const pending = '[aria-label="Pending saves"]';
    const details = '[aria-label="Task details"]';
    const edit = '[aria-label="Edit task"]';
    const taskList = '[data-gryth-tool="gyld.tasks"]';
    const tabSelector = tab => `[data-gryth-tab="${tab}"]`;
    const commands = `receiptTest.commands.filter(command => command.request_id)`;
    const reload = () => page.send('Page.reload');
    const click = (label, area = 'body', index = 0) => wait(label, `(() => {
      const buttons = [...(document.querySelector(${JSON.stringify(area)})?.querySelectorAll('button') ?? [])];
      const button = buttons.filter(node => !node.disabled && node.textContent.trim() === ${JSON.stringify(label)})[${index}];
      button?.click();
      return !!button;
    })()`);
    const inField = (name, area = 'body') => `[...(document.querySelector(${JSON.stringify(area)})?.querySelectorAll('label') ?? [])].find(label => label.textContent.trim() === ${JSON.stringify(name)})?.querySelector('input,textarea')`;
    const enter = (name, value, area) => wait(`enter ${name}`, `(() => {
      const field = ${inField(name, area)};
      if (!field || field.disabled) return false;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);

    const checked = `document.querySelector('${taskList} input[type=checkbox]')?.checked`;
    await wait('initial Task List filter', `!!document.querySelector('${taskList} input[type=checkbox]')`);
    await run(`document.querySelector('${taskList} input[type=checkbox]').click()`);
    await click('Load more tasks', taskList);
    await click('Existing task', taskList);
    const first = await wait('existing task in a record pane', 'receiptTest.recordTabs().find(tab => tab.link.recordId === receiptTest.anchor)?.id');
    const firstPane = tabSelector(first);
    await click('Second task', taskList);
    const second = await wait('second task in another pane', 'receiptTest.recordTabs().find(tab => tab.link.recordId === receiptTest.second)?.id');
    const secondPane = tabSelector(second);
    assert.notEqual(second, first);
    await click('Edit task', secondPane);
    await enter('Title', 'Isolated draft', secondPane);
    await click('Existing task', taskList);
    assert.equal(await run('receiptTest.recordTabs().length'), 2, 'opening the same record reuses its viewer');
    assert.equal(await run(checked), true);
    assert.equal(await run(`document.querySelector('${taskList}').innerText.includes('Second task')`), true);

    const firstDetails = `${firstPane} ${details}`;
    const firstEdit = `${firstPane} ${edit}`;
    await click('Edit task', firstDetails);
    await enter('Title', 'Discarded title', firstEdit);
    assert.equal(await run(`(${inField('Title', secondPane)})?.value`), 'Isolated draft');
    await enter('History note', 'Discarded note', firstEdit);
    await click('Cancel', firstEdit);
    await click('Edit task', firstDetails);
    await wait('Cancel restores saved task values', `(${inField('Title', firstEdit)})?.value === 'Existing task' && (${inField('History note', firstEdit)})?.value === ''`);
    assert.equal(await run(`${commands}.length`), 0);

    await enter('Title', 'Rejected edit', firstEdit);
    await run("receiptTest.setMode('lost-before')");
    await click('Save task', firstEdit);
    await wait('uncertain first update', text('The save may have landed'));
    await click('Cancel', firstEdit);
    await click('Edit task', firstDetails);
    await wait('Cancel clears editor even when the write still needs recovery', `(${inField('Title', firstEdit)})?.value === 'Existing task'`);
    await run('receiptTest.choose(receiptTest.child)');
    await wait('different handle cannot see either pinned record draft', `${text('This task is on another handle.')} && !document.querySelector('${edit}')`);
    await run('receiptTest.choose(null)');
    await wait('same handle restores the isolated draft', `(${inField('Title', secondPane)})?.value === 'Isolated draft'`);
    await run("receiptTest.choose(null, 'separate credential')");
    await wait('pending write hidden for another credential', `!document.querySelector('${pending}')`);
    await run('receiptTest.choose(null)');
    await run("receiptTest.setMode('forbidden')");
    await click('Retry same save', pending);
    await wait('access failure leaves retry available', `(${text('The save may have landed')}) && document.querySelector('${pending}').innerText.includes('Retry same save')`);
    await run("receiptTest.setMode('normal'); receiptTest.externalUpdate()");
    await click('Retry same save', pending);
    await wait('authoritative conflict retires exact retry', `${text('Reload the record before trying again')} && !document.querySelector('${pending}').innerText.includes('Retry same save')`);
    const oldUpdates = await run(`${commands}.filter(command => command.op === 'task.update')`);
    assert.equal(oldUpdates.length, 3);
    assert.deepEqual(oldUpdates.slice(1), [oldUpdates[0], oldUpdates[0]]);

    await click('Reload task', firstEdit);
    await click('Reload task', firstEdit);
    await wait('refreshed revision available for a corrected update', `(${inField('Title', firstEdit)})?.value === 'Authoritative task'`);
    await enter('Title', 'Corrected edit', firstEdit);
    await click('Save task', firstEdit);
    await wait('corrected update committed and editor reconciled', `document.querySelector('${firstDetails}')?.innerText.includes('Corrected edit')`);
    await wait('local save refreshes the independent list without a workspace watch', `document.querySelector('${taskList}').innerText.includes('Corrected edit')`);
    const update = await run(`${commands}.filter(command => command.op === 'task.update').at(-1)`);
    assert.notEqual(update.request_id, oldUpdates[0].request_id);
    assert.equal(update.args.expected_revision, '50');

    await click('Edit task', firstDetails);
    await enter('History note', 'Verified editor history', firstEdit);
    await click('Add note', firstEdit);
    await wait('confirmed history is visible and leaves the editor active', `document.querySelector('${firstEdit} [aria-label="Task history"]').innerText.includes('Verified editor history') && (${inField('History note', firstEdit)})?.value === ''`);
    await click('No longer needed', firstEdit);
    await enter('Reason (optional)', 'Verified status transition', firstEdit);
    await click('Save status', firstEdit);
    await wait('confirmed status and its history are visible', `document.querySelector('${firstEdit} [aria-label="Task status"]').innerText.includes('obsolete') && document.querySelector('${firstEdit} [aria-label="Task history"]').innerText.includes('Verified status transition')`)
      .catch(async error => { throw new Error(`${error.message}\n${await run('document.body.innerText')}\n${JSON.stringify(await run(commands))}`); });
    await click('Done', firstEdit);

    await click('New Task', taskList);
    const newTab = await wait('New opens independent task editor', 'receiptTest.recordTabs().find(tab => tab.link.create)?.id');
    const newPane = tabSelector(newTab);
    assert.ok(newTab !== first && newTab !== second);
    await enter('Title', 'Confirmed before editor cleanup', newPane);
    await enter('Instructions', 'Recover the original intent.', newPane);
    const frameBefore = await run(`receiptTest.frameOf(${JSON.stringify(newTab)})`);
    await run(`receiptTest.remember(${JSON.stringify(newTab)}); receiptTest.move(${JSON.stringify(newTab)}, ${JSON.stringify(second)})`);
    await wait('moving a New Task pane preserves its draft', `(${inField('Title', newPane)})?.value === 'Confirmed before editor cleanup'`);
    assert.notEqual(await run(`receiptTest.frameOf(${JSON.stringify(newTab)})`), frameBefore);
    assert.equal(await run(`receiptTest.sameContext(${JSON.stringify(newTab)})`), true);
    await run("receiptTest.setMode('lost-after')");
    await click('Create task', newPane);
    await wait('uncertain create offered for lookup', text('The save may have landed'));
    await run('receiptTest.pauseNextFlush()');
    await click('Check receipt', pending);
    await wait('verified receipt committed to IndexedDB but not delivered to the editor', 'receiptTest.paused()');
    const firstCreate = await run(`${commands}.find(command => command.op === 'task.create')`);
    await run('receiptTest.saveFromCurrentTab()');
    assert.equal(await run(`${commands}.filter(command => command.op === 'task.create').length`), 1);
    await reload();
    await wait('reloaded editor reconciles the verified task', `document.querySelector('${newPane} ${details}')?.innerText.includes('Confirmed before editor cleanup')`)
      .catch(async error => { throw new Error(`${error.message}\n${await run('document.body.innerText')}\n${JSON.stringify(errors)}`); });
    await wait('Task List filter and pagination survive browser reload', `${checked} && document.querySelector('${taskList}').innerText.includes('Second task')`);
    await click('Second task', taskList);
    await wait('unrelated record draft survives browser reload', `(${inField('Title', secondPane)})?.value === 'Isolated draft'`);
    assert.equal(await run(`${commands}.length`), 0);
    assert.equal(await run(`Object.keys(receiptTest.receipts).includes(${JSON.stringify(firstCreate.request_id)})`), true);

    await click('New Task', taskList);
    const nextPane = tabSelector(await wait('deliberate create opens another pane', 'receiptTest.recordTabs().find(tab => tab.link.create)?.id'));
    await enter('Title', 'Deliberate next create', nextPane);
    await enter('Instructions', 'This is an independent task.', nextPane);
    await run("receiptTest.setMode('lost-after')");
    await click('Create task', nextPane);
    await wait('open editor keeps its unresolved attempt', text('The save may have landed'));
    await click('Retry same save', pending);
    await wait('retry reconciles the still-open editor', `document.querySelector('${nextPane} ${details}')?.innerText.includes('Deliberate next create')`);
    await wait('recovered create appears in the independent filtered list', `${checked} && document.querySelector('${taskList}').innerText.includes('Deliberate next create')`);
    const creates = await run(`${commands}.filter(command => command.op === 'task.create')`);
    assert.equal(creates.length, 2);
    assert.deepEqual(creates[0], creates[1]);
    assert.notEqual(creates[0].request_id, firstCreate.request_id);

    await run('receiptTest.seedEarlier(); receiptTest.durable()');
    await reload();
    await wait('legacy task and document IDs survive upgrade', `document.querySelector('${pending}')?.querySelectorAll('button').length === 3`);
    assert.equal(await run(`document.querySelector('${pending}').textContent.includes('Retry same save')`), false);
    await run('receiptTest.choose(receiptTest.child)');
    await click('Check receipt', pending);
    await wait('wrong handle leaves legacy ID unresolved', text('No receipt is available on this handle yet.'));
    assert.equal(await run("JSON.parse(sessionStorage.getItem(receiptTest.earlierKey('task'))).length"), 2);
    await run('receiptTest.choose(null)');
    await click('Check receipt', pending);
    await wait('verified earlier task can be opened', text('Open saved task'));
    await wait('only verified earlier task ID retires', "JSON.parse(sessionStorage.getItem(receiptTest.earlierKey('task'))).join() === receiptTest.earlier.unresolved");
    await click('Check receipt', pending, 1);
    await wait('verified earlier document can be opened', text('Open saved document'));
    assert.equal(await run("sessionStorage.getItem(receiptTest.earlierKey('document'))"), null);
    assert.equal(await run(`${commands}.length`), 0);
    assert.deepEqual(errors, []);
  });
  console.log('Task cancel and scoped save recovery passed in Chrome.');
} finally {
  await app.close();
}
