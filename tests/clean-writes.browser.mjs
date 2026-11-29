import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { withChrome, waitFor } from '../scripts/test-live-viewer.mjs';

const chrome = process.argv[2];
assert.ok(chrome, 'Pass the path to Chrome or Chromium.');
const route = '/__write_plugins';
const app = await createServer({
  configLoader: 'native', server: { host: '127.0.0.1', port: 0 },
  plugins: [{ name: 'write-plugins-fixture', configureServer(vite) {
    vite.middlewares.use(async (request, response, next) => {
      if (request.url !== route) return next();
      response.setHeader('Content-Type', 'text/html');
      response.end(await vite.transformIndexHtml(route,
        '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>' +
        '<script type="module" src="/tests/clean-writes.fixture.tsx"></script></body></html>'));
    });
  } }],
});
try {
  await app.listen();
  await withChrome(chrome, join(tmpdir(), 'gyld-write-test-'), async page => {
    const errors = [];
    page.observe('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails.exception?.description ?? event.exceptionDetails.text));
    await page.send('Runtime.enable');
    const address = `http://127.0.0.1:${app.httpServer.address().port}${route}`;
    await page.send('Page.navigate', { url: address });
    async function run(expression) {
      const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    }
    const wait = (label, code) => waitFor(label, () => run(code).catch(() => false), 12000);
    const has = text => `document.body.innerText.includes(${JSON.stringify(text)})`;
    const click = (label, area = '') => wait(label, `(() => {
      const scope = ${area ? `document.querySelector(${JSON.stringify(area)})` : 'document'};
      const button = [...(scope?.querySelectorAll('button') ?? [])].find(node => !node.disabled && node.textContent.trim() === ${JSON.stringify(label)});
      button?.click();
      return !!button;
    })()`);
    async function field(name, value, area = '') {
      await wait(name, `(() => {
        const scope = ${area ? `document.querySelector(${JSON.stringify(area)})` : 'document'};
        const label = [...(scope?.querySelectorAll('label') ?? [])].find(node => node.textContent.trim() === ${JSON.stringify(name)});
        const field = label?.querySelector('input,textarea');
        if (!field) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set;
        set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
    }
    const val = name => `[...document.querySelectorAll('label')].find(label => label.textContent.trim() === ${JSON.stringify(name)})?.querySelector('input,textarea')?.value`;
    const listReads = `test.log.filter(cmd => cmd.op === 'task.list')`;
    const taskPane = '[data-gryth-tool="gyld.tasks"]';
    const recordPane = '[data-gryth-tool="gyld.task-record"]';
    let first;
    try {
      await wait('initial Tasks list', has('Beta'));
      first = await wait('original Tasks tab', 'test.tabs(test.tool.tasks)[0]');
      await run('test.open(test.tool.tasks)');
      const second = await wait('second Tasks tab', 'test.tabs(test.tool.tasks).find(id => id !== ' + JSON.stringify(first) + ')');
      await wait('second result', `document.querySelectorAll('${taskPane} [aria-label="Project tasks"] ul').length === 2`);
      assert.equal(await run(`${listReads}.length`), 1, 'equal destinations should share a read');
      await run(`document.querySelector('[data-gryth-tab="${second}"] input[type=checkbox]').click()`);
      await wait('different filter request', `${listReads}.some(cmd => cmd.args.hide_obsolete === true)`);
      await wait('obsolete remains in the original pane only', `document.querySelector('[data-gryth-tab="${first}"]').textContent.includes('Beta') &&
        !document.querySelector('[data-gryth-tab="${second}"]').textContent.includes('Beta')`);
      await run(`test.close(${JSON.stringify(second)})`);

      await click('Alpha', taskPane);
      const record = await wait('separate task record tab', 'test.tabs(test.tool.taskRecord)[0]');
      assert.notEqual(record, first);
      await click('Edit task', recordPane);
      const titleInput = `document.querySelector('${recordPane} [aria-label="Edit task"] input[required]')`;
      await wait('task title ready for typing', `${titleInput}?.value === 'Alpha'`);
      await run(`(() => {
        const title = ${titleInput};
        title.focus();
        title.setSelectionRange(2, 2);
      })()`);
      await page.send('Input.insertText', { text: 'X' });
      const titleState = `(() => {
        const title = ${titleInput};
        return [title === document.activeElement, title.value, title.selectionStart, title.selectionEnd];
      })()`;
      await run('test.publishHistoryNote()');
      await wait('another session’s history note is shown during editing', has('Note from another session'));
      assert.deepEqual(await run(titleState), [true, 'AlXpha', 3, 3]);

      const completionButton = `Array.from(document.querySelectorAll('${recordPane} button'))
        .find(button => button.textContent === 'Mark complete')`;
      assert.equal(await run(`${completionButton}.disabled`), true);
      await run(`test.direct(${JSON.stringify(record)}, { kind: 'input', field: 'title', value: 'Alpha' })`);
      await wait('the updated Grip clears the dirty task state', `${completionButton}.disabled === false`);
      assert.deepEqual(await run(titleState), [true, 'AlXpha', 3, 3]);
      await run(`${titleInput}.blur()`);
      await wait('title shows the current Grip on blur', `${titleInput}.value === 'Alpha'`);

      await field('Title', 'Unsent Alpha edit', recordPane);
      await run(`test.direct(${JSON.stringify(record)}, { kind: 'status', value: 'obsolete' })`);
      await wait('direct status intent blocked for dirty details', has('Save task details first'));
      const handles = await wait('Handles tab', 'test.tabs(test.tool.handles)[0]');
      await run(`test.remember(${JSON.stringify(record)}); test.move(${JSON.stringify(record)}, ${JSON.stringify(handles)})`);
      await wait('title survives moving a Tasks pane', `${val('Title')} === 'Unsent Alpha edit'`);
      assert.equal(await run(`test.same(${JSON.stringify(record)})`), true);
      await run(`test.retarget(${JSON.stringify(record)}, test.id.b)`);
      await wait('retarget within existing context', `test.record(${JSON.stringify(record)}) === test.id.b && ${has('Beta instructions.')}`);
      await run(`test.retarget(${JSON.stringify(record)}, test.id.a)`);
      await wait('switch back restores Alpha draft', `${val('Title')} === 'Unsent Alpha edit'`);
      await run('test.durable()');
      await page.send('Page.reload');
      await wait('browser reload restores actual task draft', `${val('Title')} === 'Unsent Alpha edit'`);
      await click('Done', recordPane);
      await click('Back to tasks', recordPane);

      await click('New Task', taskPane);
      const attempt = await wait('new-task tab', 'test.tabs(test.tool.taskRecord).find(id => id !== ' + JSON.stringify(record) + ')');
      const attemptPane = `[data-gryth-tab="${attempt}"]`;
      await field('Title', 'Recover this task', attemptPane);
      await field('Instructions', 'Confirm exact request.', attemptPane);
      await run('test.failStorage(true)');
      await click('Create task', attemptPane);
      await wait('failed IndexedDB commit blocks send', has('Test simulated IndexedDB commit failure'));
      assert.equal(await run(`test.log.some(cmd => cmd.op === 'task.create')`), false);
      await run('test.failStorage(false); test.unknown()');
      await click('Create task', attemptPane);
      await wait('unknown save shown separately from pane', has('The save may have landed'));
      const request = await run(`test.log.find(cmd => cmd.op === 'task.create')`);
      if (process.argv.includes('--same-turn-tab-reuse')) {
        await run(`test.close(${JSON.stringify(attempt)}); test.open(test.tool.taskRecord, undefined, true)`);
      } else {
        await run(`test.close(${JSON.stringify(attempt)})`);
        await wait('closed tab context reclaimed by Gryth', `!test.tabs(test.tool.taskRecord).includes(${JSON.stringify(attempt)})`);
        await run('test.open(test.tool.taskRecord, undefined, true)');
      }
      const fresh = await wait('recycled tab id', 'test.tabs(test.tool.taskRecord).find(id => id !== ' + JSON.stringify(record) + ')');
      assert.equal(fresh, attempt, 'Gryth fixture should reproduce numeric tab ID reuse');
      const freshValue = await run(`document.querySelector('[data-gryth-tab="${fresh}"] label input')?.value`);
      assert.equal(freshValue, '', 'different pane must start with an empty draft');
      await run('test.durable()');
      await page.send('Page.reload');
      await wait('recoverable journal survives close and reload', `!!document.querySelector('[aria-label="Pending saves"]')?.textContent.includes('task.create')`);
      await click('Retry same save', '[aria-label="Pending saves"]');
      await wait('retry confirmed', has('Save confirmed.'));
      const replay = await run(`test.log.find(cmd => cmd.op === 'task.create')`);
      assert.deepEqual(replay, request, 'retry must preserve UUID and payload');
      assert.equal(await run('Object.keys(test.writes).length'), 1);

      await run('test.open(test.tool.documentRecord, test.id.document)');
      await wait('section diagram rendered', `!!document.querySelector('img[alt="Graphviz diagram"]')?.complete`);
      await click('Edit Document');
      await field('Section title', 'Changed Overview');
      await click('Save document');
      assert.equal(await wait('document section write', `test.log.find(cmd => cmd.op === 'document.update')?.args.section_edit?.items[0]?.title`), 'Changed Overview');
      await run('test.open(test.tool.folders)');
      const folderPane = '[data-gryth-tool="gyld.folders"]';
      await click('New Folder', folderPane);
      await field('Folder name', 'Fixture folder', folderPane);
      await click('Create folder', folderPane);
      await wait('folder create reaches supplier', `test.log.some(cmd => cmd.op === 'folder.create' && cmd.args.name === 'Fixture folder')`);
      await wait('folder creation confirmed', `document.querySelector('${folderPane}')?.textContent.includes('Saved to Gyldan.')`);
      await click('Board', folderPane);
      await click('Add record to folder', folderPane);
      await field('Record ID', 'aaaa0000-0000-4000-9000-000000000000', folderPane);
      await click('File record', folderPane);
      await wait('folder filing uses add semantics', `test.log.some(cmd => cmd.op === 'folder.move' && cmd.args.entry_id === test.id.a && !cmd.args.from_folder_id)`);
      await run('test.open(test.tool.folderExplorer)');
      const folderGraph = '[aria-label="Project folder graph"]';
      const graphNode = name => `document.querySelector('${folderGraph} [data-folder-id="' + test.id.${name} + '"]')`;
      await wait('folder graph renders every distinct parent connection', `(() => {
        const child = ${graphNode('folderChild')};
        const parents = [${graphNode('folder')}, ${graphNode('folderParent')}];
        const edges = [...document.querySelectorAll('${folderGraph} svg [data-child-id]')];
        return child && parents.every(Boolean) && edges.length === 2 &&
          parents.every(parent => parent.getBoundingClientRect().bottom < child.getBoundingClientRect().top &&
            edges.some(edge => edge.dataset.parentId === parent.dataset.folderId &&
              edge.dataset.childId === child.dataset.folderId && edge.getTotalLength() > 0));
      })()`);
      await run(`${graphNode('folder')}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))`);
      await wait('right click opens the folder actions', `!!document.querySelector('[role="menu"][aria-label="Actions for Board"]:popover-open')`);
      await click('Create subfolder', folderGraph);
      const explorerPane = '[data-gryth-tool="gyld.folder-explorer"]';
      await wait('graph action opens the subfolder form', `!!document.querySelector('${explorerPane} label input')`);
      await click('Cancel', explorerPane);
      await run(`(() => {
        const child = ${graphNode('folderChild')};
        child.focus();
        child.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
      })()`);
      await wait('Shift+F10 opens the folder menu with keyboard focus', `document.activeElement?.textContent === 'Open folder' &&
        !!document.querySelector('[role="menu"][aria-label="Actions for Shared review"]:popover-open')`);
      await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await wait('Escape returns focus to the folder node', `document.activeElement === ${graphNode('folderChild')} &&
        !document.querySelector('${folderGraph} [role="menu"]:popover-open')`);
      await click('Shared review', folderGraph);
      await wait('graph node opens its folder', `test.tabs(test.tool.folders).some(tab => test.record(tab) === test.id.folderChild)`);
      await click('2 Tasks', folderGraph);
      const resultPane = '[data-gryth-tool="gyld.folder-results"]';
      await wait('second Folder Results page', has('Beta filed'));
      const resultTitles = section => [...document.querySelectorAll(section + ' li .gyld-row-main button')].map(button => button.textContent.trim());
      const titles = () => run(`(${resultTitles})(${JSON.stringify(resultPane)})`);
      assert.deepEqual(await titles(), ['Alpha filed', 'Beta filed']);
      await run('test.holdFolderPage()');
      const before = await run(`test.log.filter(call => call.args.after === 'board-next').length`);
      await click('Refresh', resultPane);
      await wait('old Folder Results cursor in flight', `test.log.filter(call => call.args.after === 'board-next').length > ${before}`);
      await run('test.scope(test.id.handle)');
      await wait('Folder Results for the new handle', has('Child Beta filed'));
      await run('test.releaseFolderPage()');
      await wait('late old page cannot replace the new results', `document.querySelector('${resultPane}')?.textContent.includes('Child Beta filed')`);
      assert.deepEqual(await titles(), ['Child Alpha filed', 'Child Beta filed']);
      await run('test.scope()');
      await run('test.open(test.tool.handleExplorer)');
      await wait('real Handle Explorer hierarchy', `!!document.querySelector('[aria-label="Handle hierarchy"]')`);
      await click('Create child', '[data-gryth-tool="gyld.handle-explorer"]');
      await field('Handle name', 'Child proof', '[data-gryth-tool="gyld.handle-explorer"]');
      await click('Create handle', '[data-gryth-tool="gyld.handle-explorer"]');
      await wait('create handle reaches supplier', `test.log.some(cmd => cmd.op === 'handle.create' && cmd.args.label === 'Child proof')`);
      await run('test.open(test.tool.tasks)');
      const reading = await wait('new Tasks list tab', `test.tabs(test.tool.tasks).at(-1)`);
      const listPane = `[data-gryth-tab="${reading}"]`;
      const taskTitles = section => [...document.querySelectorAll(section + ' [aria-label="Project tasks"] li .gyld-row-main button')].map(button => button.textContent.trim());
      const titlesInTaskPane = () => run(`(${taskTitles})(${JSON.stringify(listPane)})`);
      await waitFor('last Tasks results visible', async () => (await titlesInTaskPane()).includes('Beta'));
      await run('test.flushSnapshots()');
      await run("test.listMode('hold')");
      await page.send('Page.reload');
      await wait('refresh started after reload', `${listReads}.length > 0`);
      await waitFor('cached Tasks results displayed before live response', async () => (await titlesInTaskPane()).includes('Beta'));
      await run("test.listMode('fail')");
      await wait('refresh failure is visible', has('Fixture task refresh failed'));
      assert.ok((await titlesInTaskPane()).includes('Beta'), 'a failed refresh should keep the last authorized list');
      await run("test.listMode('hold'); test.scope(test.id.handle, 'fixture-alternate')");
      await wait('different scope requests its own data', `${listReads}.some(call => call.handle === test.id.handle)`);
      assert.deepEqual(await titlesInTaskPane(), [], 'another authority or handle must never display the old list');
      await run("test.scope(null, 'fixture-alternate')");
      await wait('returning to base on another authority requests its own data', `${listReads}.filter(call => call.handle === null).length >= 2`);
      assert.deepEqual(await titlesInTaskPane(), [], 'the original handle must not display another authority’s cache');
      await run("test.listMode('updated'); test.scope()");
      await waitFor('live result replaces the restored snapshot', async () => (await titlesInTaskPane()).includes('Updated Alpha'));
      assert.ok(!(await titlesInTaskPane()).includes('Alpha'));
      assert.deepEqual(errors, []);
      console.log('Gryth write plugin tests passed, including task title caret preservation during live updates, retargeting, and save recovery.');
    } catch (error) {
      const body = await run('document.body.innerText.slice(-4500)').catch(() => '');
      throw new Error(error.message + '\n' + body + '\n' + errors.join('\n'), { cause: error });
    }
  });
} finally {
  await app.close();
}
