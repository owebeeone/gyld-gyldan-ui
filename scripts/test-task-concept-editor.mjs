import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePage, waitFor, withChrome } from './chrome-test.mjs';

const [website, glade, chrome, mode] = process.argv.slice(2);
const fixture = mode === '--fixture';
const origin = new URL(website).origin;
const edit = '[aria-label="Edit task"]';
const details = '[aria-label="Task details"]';
const taskList = '[aria-label="Project tasks"]';
const follows = `${edit} fieldset[aria-label="Follows up"]`;
const evidence = `${edit} fieldset[aria-label="Evidence"]`;

await withChrome(chrome, join(tmpdir(), 'gyld-task-fields-'), async page => {
  const connections = [];
  const sent = [];
  const unexpected = [];
  page.observe('Network.requestWillBeSent', ({ request, type }) => {
    const url = new URL(request.url);
    if (/^https?:$/.test(url.protocol) && (url.origin !== origin || request.method !== 'GET'
        || ['XHR', 'Fetch'].includes(type) || !/^\/(?:$|assets\/|wallpapers\/|favicon\.)/.test(url.pathname))) {
      unexpected.push(url.pathname);
    }
  });
  page.observe('Network.webSocketCreated', event => connections.push(event.url));
  page.observe('Network.webSocketFrameSent', ({ response }) => {
    if (response.opcode === 2) sent.push(Buffer.from(response.payloadData, 'base64'));
  });
  await page.send('Network.enable');
  await page.send('Page.navigate', { url: website });

  const wait = (label, expression) => waitFor(label, () => evaluatePage(page, expression).catch(() => false));
  const click = (area, label) => wait(label, `(() => {
    const button = [...(document.querySelector(${JSON.stringify(area)})?.querySelectorAll('button') ?? [])]
      .find(node => !node.disabled && node.textContent.trim() === ${JSON.stringify(label)});
    button?.click();
    return Boolean(button);
  })()`);
  if (fixture) await click(taskList, 'Editor fixture');
  else await wait('a pending task', `(() => {
    const row = [...document.querySelectorAll('${taskList} .gyld-row')].find(node => node.querySelector('.gyld-badge')?.textContent === 'pending');
    row?.querySelector('button')?.click();
    return Boolean(row);
  })()`);
  await click(details, 'Edit task');
  await click(follows, 'Add task');
  await wait('task choices', `!document.querySelector('${follows} [role="status"]') && Boolean(document.querySelector('${follows} ul button'))`);
  if (fixture) {
    await click(follows, 'Referenced A');
    await click(follows, 'Referenced B');
    await wait('move second reference first', `(() => {
      const button = document.querySelector('${follows} [aria-label="Move Referenced B up"]');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
  }
  await click(evidence, 'Add history entry');
  await wait('evidence choices', `Boolean(document.querySelector('${evidence} .gyld-task-reference-picker'))
    && !document.querySelector('${evidence} [role="status"], ${evidence} [role="alert"]')`);
  if (fixture) {
    await click(evidence, 'Referenced A · Verified history note');
    await click(edit, 'Save task');
    await wait('saved evidence and ordered tasks', `(() => {
      const panel = document.querySelector('${details}');
      const tasks = [...(panel?.querySelectorAll('[data-record-field="follows_up"] li') ?? [])];
      return tasks.map(node => node.textContent.trim()).join(',') === 'Referenced B,Referenced A'
        && panel.querySelector('[data-record-field="evidence"] li')?.textContent.includes('Verified history note');
    })()`);
    await click(details, 'Edit task');
    for (const [selector, reference] of [[follows, 'Referenced B'], [evidence, 'Referenced A · Verified history note']]) {
      await wait(`remove ${reference}`, `(() => {
        const button = document.querySelector(${JSON.stringify(`${selector} [aria-label="Remove ${reference}"]`)});
        button?.click();
        return Boolean(button);
      })()`);
    }
    await click(edit, 'Save task');
    await wait('saved removals', `(() => {
      const panel = document.querySelector('${details}');
      const tasks = [...(panel?.querySelectorAll('[data-record-field="follows_up"] li') ?? [])];
      return tasks.map(node => node.textContent.trim()).join(',') === 'Referenced A'
        && !panel.querySelector('[data-record-field="evidence"]');
    })()`);
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual(connections, [new URL(glade).href]);
  assert.ok(sent.some(frame => frame.includes('"op":"task.references"')));
  assert.equal(sent.filter(frame => frame.includes('"op":"task.update"')).length, fixture ? 2 : 0);
  console.log(fixture ? 'Chrome saved ordered task references and evidence, then saved removals.' : 'Chrome loaded both pickers without writing to the mounted catalog.');
});
