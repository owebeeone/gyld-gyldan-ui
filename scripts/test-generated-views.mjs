import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePage, waitFor, withChrome } from './chrome-test.mjs';

const [site, node, supplier, keyFile, taskId, chrome] = process.argv.slice(2);
const initial = 'Show saved task notes';
const edited = 'Show saved task notes after another session saves';
const editedInstructions = 'Update instructions from the generated work item';
const editedTitle = 'Updated generated work item';
const title = 'Check the generated view';
const panel = '[data-generated-panel="record"]';
const shared = new URL(site);
shared.searchParams.set('session', randomUUID());

function holdOneTaskReply() {
  const descriptor = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage');
  Object.defineProperty(WebSocket.prototype, 'onmessage', {
    ...descriptor,
    set(listener) {
      descriptor.set.call(this, listener && (event => {
        const body = globalThis.holdTaskReply && event.data instanceof ArrayBuffer
          ? new TextDecoder().decode(event.data) : '';
        if (globalThis.holdTaskReply && body.includes(globalThis.holdTaskReply)) {
          globalThis.holdTaskReply = false;
          globalThis.releaseTaskReply = () => listener(event);
          return;
        }
        listener(event);
      }));
    },
  });
  globalThis.generatedViewDelayInstalled = true;
}

async function browser(name, run, url = site) {
  await withChrome(chrome, join(tmpdir(), 'gyld-generated-views-'), async page => {
    const forbidden = [];
    const sockets = [];
    const received = [];
    const sent = [];
    page.observe('Network.webSocketCreated', ({ url }) => sockets.push(url));
    page.observe('Network.requestWillBeSent', ({ request, type }) => {
      if (type === 'Fetch' || type === 'XHR' || new URL(request.url).pathname.startsWith('/api/')) forbidden.push(request.url);
    });
    page.observe('Network.webSocketFrameReceived', ({ response }) => {
      if (response.opcode === 2) received.push(Buffer.from(response.payloadData, 'base64').toString('utf8'));
    });
    page.observe('Network.webSocketFrameSent', ({ response }) => {
      if (response.opcode === 2) sent.push(Buffer.from(response.payloadData, 'base64').toString('utf8'));
    });
    await page.send('Network.enable');
    await page.send('Page.enable');
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${holdOneTaskReply})()` });
    await page.send('Page.navigate', { url });
    const evaluate = source => evaluatePage(page, source);
    const visible = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter(el => el.getClientRects().length)`;
    const click = (selector, label) => waitFor(label ?? selector, () => evaluate(`(() => {
      const el = ${visible(selector)}.find(el => !el.disabled ${label ? `&& el.textContent.trim() === ${JSON.stringify(label)}` : ''});
      if (!el) return false;
      el.click();
      return true;
    })()`));
    const has = value => evaluate(`${visible(panel)}.some(el => el.innerText.includes(${JSON.stringify(value)}))`);
    const show = value => waitFor(`${name}: ${value}`, () => has(value));
    const collection = label => evaluate(`${visible(`${panel} section[aria-label=${JSON.stringify(label)}]`)}[0]?.innerText`);
    const queryRequest = (id, { recordId, after = 0 } = {}) => waitFor(`${name} registered query`, () => sent.slice(after)
      .find(frame => frame.includes('"op":"query.run"') && frame.includes(`"query_id":"${id}`)
        && (!recordId || frame.includes(`"record_id":"${recordId}"`))));
    const chromeTitle = value => waitFor(`tab title ${value}`, () => evaluate(`(() => {
      const title = ${JSON.stringify(value)};
      return ${visible('[data-generated-panel]')}.some(panel =>
        panel.closest('section[data-gryth-window]')?.getAttribute('aria-label') === title) ||
        Array.from(document.querySelectorAll('.tk-seg, [role="tab"]'))
          .some(tab => tab.getClientRects().length && (tab.title === title || tab.textContent.trim() === title));
    })()`));
    const selectHandle = async label => {
      await click('[data-gyld-active-handle]');
      await click('.gyld-row-main button', label);
      await waitFor(`active handle ${label}`, () => evaluate(
        `document.querySelector('[data-gyld-active-handle]')?.textContent.includes(${JSON.stringify(label)})`));
    };
    const openRecord = async (list, record) => {
      await click('.gyld-connection button', 'Views');
      await click('[data-generated-library] button', list);
      await click('[data-generated-panel="list"] button', record);
    };
    const openConceptRecord = async (concept, record) => {
      await click('.gyld-connection button', 'Views');
      await click('[data-generated-library] button', 'Browse concepts');
      await click(`button[aria-label="Browse records for ${concept}"]`, 'Browse records');
      await click('[data-generated-panel="list"] button', record);
    };
    const input = async (value, field = 'input') => {
      const fields = visible(`${panel} fieldset ${field}`);
      await waitFor('editor field', () => evaluate(`${fields}.length > 0`));
      await evaluate(`(() => {
        const input = ${fields}[0];
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    };
    try {
      await waitFor(`${name} Glade connection`, () => evaluate(`(() => {
        if (document.querySelector('[data-gyld-active-handle]')?.textContent.includes(' · Handle ')) return true;
        const retry = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Retry connection');
        if (retry) retry.click();
        return false;
      })()`));
      const startupSockets = sockets.length;
      await run({ evaluate, click, has, show, chromeTitle, openRecord, openConceptRecord, selectHandle, input,
        collection, queryRequest, sent, received });
      assert.ok(startupSockets > 0 && sockets.every(url => url === new URL(node).href));
      assert.equal(sockets.length, startupSockets, 'Opening views created another WebSocket');
      assert.deepEqual(forbidden, []);
    } catch (error) {
      console.error(`${name} page:\n${await evaluate('document.body.innerText').catch(() => '')}`);
      throw error;
    }
  });
}

async function chooseReference(client, reference, search, label) {
  await client.click(`${reference} button`, 'Choose feature');
  await client.evaluate(`(() => {
    const input = [...document.querySelectorAll(${JSON.stringify(`${reference} input[type="search"]`)})].find(el => el.getClientRects().length);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(search)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await client.click(`${reference} [role="dialog"] button`, label);
}

await browser('Reader', async reader => {
  await reader.openRecord('Work items', title);
  await waitFor('initial registered history result', async () =>
    (await reader.collection('History'))?.includes('Initial history entry'));
  await reader.chromeTitle(title);
  const baseHistory = await reader.queryRequest('work-item-history', { recordId: taskId });
  const baseRevision = /"package_revision":"([\da-f]+)"/.exec(baseHistory)?.[1];
  assert.ok(baseRevision, 'The History request must name its package revision');
  assert.equal(await reader.has('Only on the overlay'), false);
  const note = 'An independently committed history note';
  assert.equal(await reader.evaluate('globalThis.generatedViewDelayInstalled'), true);
  await reader.evaluate(`globalThis.holdTaskReply = ${JSON.stringify(note)}`);
  const command = { v: 1, op: 'task.note', request_id: randomUUID(), args: { record_id: taskId, note } };
  const reply = await waitFor('independent Glade note', () => {
    const value = JSON.parse(execFileSync(supplier, ['call', '--node', node, '--key-file', keyFile], {
      input: JSON.stringify(command), encoding: 'utf8', timeout: 10_000,
    }));
    return value.error?.code === 'busy' ? undefined : value;
  });
  assert.ok(reply.ok, JSON.stringify(reply));
  const receipt = await waitFor('committed note receipt', () => {
    const value = JSON.parse(execFileSync(supplier, ['call', '--node', node, '--key-file', keyFile], {
      input: JSON.stringify({ v: 1, op: 'command.status', args: { request_id: command.request_id } }),
      encoding: 'utf8', timeout: 10_000,
    }));
    return value.error?.code === 'busy' ? undefined : value;
  });
  assert.deepEqual(receipt.result, reply.result);
  await waitFor('in-flight base handle reply', () => reader.evaluate('Boolean(globalThis.releaseTaskReply)'));
  const overlayHistoryOffset = reader.sent.length;
  await browser('Linked desktop', async other => {
    await other.selectHandle('Probe overlay');
  }, shared.href);
  await reader.show('Only on the overlay');
  await reader.evaluate('globalThis.releaseTaskReply()');
  await waitFor('registered overlay history includes the live note', async () =>
    (await reader.collection('History'))?.includes(note));
  const overlayHistory = await reader.queryRequest('work-item-history', { recordId: taskId, after: overlayHistoryOffset });
  const overlayRevision = /"package_revision":"([\da-f]+)"/.exec(overlayHistory)?.[1];
  assert.ok(overlayRevision && overlayRevision !== baseRevision, 'History must use the selected overlay’s package revision');
  assert.equal(await reader.has('Only on the overlay'), true);

  await reader.click('button[data-desktop-target="2"]');
  await reader.openRecord('Work items', title);
  await reader.show(note);
  assert.equal(await reader.has('Only on the overlay'), false);
  await reader.openRecord('Requirements documents', 'Viewer requirements');
  await reader.show(initial);
  await reader.click(`${panel} button`, 'Edit document');
  await reader.input('Draft on Desktop 2 only', 'input[name="statement"]');
  await reader.click('button[data-desktop-target="1"]');
  await reader.show('Only on the overlay');
  await reader.openRecord('Requirements documents', 'Viewer requirements');
  await reader.show(initial);
  assert.equal(await reader.evaluate(`Boolean(document.querySelector('${panel} fieldset input'))`), false);
  await reader.click('button[data-desktop-target="2"]');
  await waitFor('Desktop 2 draft restored', () => reader.evaluate(
    `document.querySelector('${panel} input[name="statement"]')?.value === 'Draft on Desktop 2 only'`));
  await reader.click(`${panel} button`, 'Cancel');
  console.log('Handle scopes and the pending draft stayed on their own desktops. A delayed base reply could not replace the overlay result.');

  const replyOffset = reader.received.length;
  await browser('Editor', async editor => {
    await editor.openRecord('Requirements documents', 'Viewer requirements');
    await editor.show(initial);
    await editor.click(`${panel} button`, 'Edit document');
    await editor.input(edited, 'input[name="statement"]');
    await editor.input('Updated viewer requirements', 'input[name="title"]');
    await editor.click(`${panel} button`, 'Save document');
    await editor.show(edited);
    await editor.chromeTitle('Updated viewer requirements');
  });
  await reader.show(edited);
  assert.ok(reader.received.slice(replyOffset).some(frame => /"type":\s*"change",\s*"data":\s*true/.test(frame)));
  console.log('The requirements editor saved through Glade and the independent reader refreshed through its workspace watch.');

  await browser('Task editor', async editor => {
    await editor.openRecord('Work items', title);
    await editor.click(`${panel} button`, 'Edit task');
    await editor.input(editedTitle);
    await editor.input(editedInstructions, 'textarea');
    await editor.show(note);
    await editor.click(`${panel} button`, 'Save task');
    await editor.show(editedTitle);
    await editor.chromeTitle(editedTitle);
    await editor.show(editedInstructions);
    await editor.show(note);
  });
  console.log('The generated task editor saved instructions and kept live history visible.');
}, shared.href);

await browser('Feature collections', async reader => {
  const feature = 'Live Feature';
  const incoming = 'Referenced by OverlayFinding (feature)';
  await reader.openConceptRecord('Feature', feature);
  await waitFor('empty Feature requirements', async () => (await reader.collection('Requirements'))?.includes('No entries.'));
  await reader.queryRequest('feature-requirements');
  assert.equal(await reader.collection(incoming), undefined);

  const saveOffset = reader.sent.length;
  await browser('Requirement editor', async editor => {
    await editor.openConceptRecord('Requirement', edited);
    await editor.click(`${panel} button`, 'Edit Requirement');
    const form = `${panel} form[aria-label="Edit Requirement"]`;
    await chooseReference(editor, `${form} [data-reference-field="feature"]`, 'live', feature);
    await editor.click(`${form} button`, 'Save Requirement');
    await waitFor('saved Requirement reference', async () =>
      (await editor.has(feature)) && !(await editor.evaluate(`Boolean(document.querySelector(${JSON.stringify(form)}))`)));
  });
  await waitFor('Feature requirements refreshed after another browser saved', async () =>
    (await reader.collection('Requirements'))?.includes(edited));
  await reader.queryRequest('feature-requirements', { after: saveOffset });

  const overlayOffset = reader.sent.length;
  await reader.selectHandle('Probe overlay');
  await waitFor('incoming collection from the effective overlay schema', async () =>
    (await reader.collection(incoming))?.includes('Generated from the overlay schema'));
  await reader.queryRequest('incoming:', { after: overlayOffset });
  assert.ok(!(await reader.collection(incoming)).includes('Foreign overlay reference'));
  console.log('The Feature requirements refreshed after another browser saved. An overlay-only reference produced a collection scoped to the project.');
});

await browser('Concepts browser', async viewer => {
  const browseButton = name => `button[aria-label="Browse records for ${name}"]`;
  const overlayButton = browseButton('OverlayFinding');
  const openConcepts = async () => {
    await viewer.click('.gyld-connection button', 'Views');
    await viewer.click('[data-generated-library] button', 'Browse concepts');
  };
  const waitForConcepts = () => waitFor('Concepts list', () =>
    viewer.evaluate(`Boolean(document.querySelector('${browseButton('WorkItem')}'))`));

  await openConcepts();
  await waitForConcepts();
  assert.equal(await viewer.evaluate(`Boolean(document.querySelector('${overlayButton}'))`), false);
  await viewer.selectHandle('Probe overlay');
  await viewer.click(overlayButton, 'Browse records');
  await viewer.click('[data-generated-panel="list"] button', 'Overlay browser record');
  await viewer.show('Generated from the overlay schema');
  assert.equal(await viewer.evaluate(`[...document.querySelectorAll('[data-generated-panel="list"] button')]
    .some(button => button.textContent.includes('Foreign browser record'))`), false);

  await viewer.click('button[data-desktop-target="2"]');
  await openConcepts();
  await waitForConcepts();
  assert.equal(await viewer.evaluate(`[...document.querySelectorAll('${overlayButton}')].some(el => el.getClientRects().length)`), false);
  assert.equal(await viewer.has('Generated from the overlay schema'), false);
  await viewer.click(browseButton('WorkItem'), 'Browse records');
  await viewer.chromeTitle('Work Item');
  await viewer.click('[data-generated-panel="list"] button', editedTitle);
  await viewer.click(`${panel} button`, 'Open task editor');
  await viewer.click('button', 'Edit task');
  await waitFor('Task editor from the Concepts browser', () => viewer.evaluate(
    "Array.from(document.querySelectorAll('section[aria-label=\"Edit task\"]')).some(section => section.getClientRects().length)"));
  await openConcepts();
  await viewer.click(browseButton('RequirementsDocument'), 'Browse records');
  await viewer.click('[data-generated-panel="list"] button', 'Updated viewer requirements');
  await viewer.click(`${panel} button`, 'Open document editor');
  await viewer.click('button', 'Edit Document');
  await waitFor('Document editor from the Concepts browser', () => viewer.evaluate(
    "Array.from(document.querySelectorAll('form[aria-label=\"Edit requirements document\"]')).some(form => form.getClientRects().length)"));
  console.log('The generated Concepts browser discovered an overlay-only concept, opened its record, and kept it scoped to the overlay desktop.');
});

await browser('Feature editor', async viewer => {
  async function openFeature(client, name) {
    await client.selectHandle('Probe overlay');
    await client.click('.gyld-connection button', 'Views');
    await client.click('[data-generated-library] button', 'Browse concepts');
    await client.click('button[aria-label="Browse records for Feature"]', 'Browse records');
    await client.click('[data-generated-panel="list"] button', name);
    await client.click(`${panel} button`, 'Edit Feature');
  }
  const form = `${panel} form[aria-label="Edit Feature"]`;
  const editField = (client, name, value) => client.evaluate(`(() => {
    const label = [...document.querySelectorAll(${JSON.stringify(`${form} label`)})].find(
      label => label.firstChild?.textContent === ${JSON.stringify(name)});
    const el = label?.querySelector('input, textarea');
    if (!el) throw new Error('Missing Feature field');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const fieldState = name => viewer.evaluate(`(() => {
    const label = [...document.querySelectorAll(${JSON.stringify(`${form} label`)})].find(
      label => label.firstChild?.textContent === ${JSON.stringify(name)});
    const input = label?.querySelector('input, textarea');
    return input && { value: input.value, conflict: input.getAttribute('aria-invalid') === 'true' };
  })()`);
  const waitField = (name, value, conflict = false) => waitFor(`Feature ${name} with value ${value}`, async () => {
    const state = await fieldState(name);
    return state?.value === value && state.conflict === conflict;
  });
  const save = client => client.click(`${form} button`, 'Save Feature');

  await openFeature(viewer, 'Live Feature');
  await waitField('Title', 'Live Feature');
  await editField(viewer, 'Outcome', 'Outcome from first browser');
  await editField(viewer, 'Description', 'Shared description');
  await viewer.evaluate(`document.querySelector(${JSON.stringify(`${form} input`)})?.focus()`);
  await waitField('Outcome', 'Outcome from first browser');
  await browser('Feature collaborator', async other => {
    await openFeature(other, 'Live Feature');
    await editField(other, 'Title', 'Title saved by second browser');
    await editField(other, 'Description', 'Shared description');
    await save(other);
    await waitField('Title', 'Title saved by second browser');
    await waitField('Outcome', 'Outcome from first browser');
    await waitField('Description', 'Shared description');
    await other.click(`${panel} button`, 'Edit Feature');
    await editField(other, 'Description', 'Description saved after convergence');
    await editField(other, 'Outcome', 'Conflicting outcome from second browser');
    await save(other);
    await waitField('Description', 'Description saved after convergence');
    await waitField('Outcome', 'Outcome from first browser', true);
    await viewer.show('Conflicting outcome from second browser');
    assert.equal(await viewer.evaluate(`document.querySelectorAll(${JSON.stringify(`${form} [aria-invalid="true"]`)}).length`), 1);
    assert.equal(await viewer.evaluate(`document.querySelector(${JSON.stringify(`${form} button[type="submit"]`)}).disabled`), true);
    await viewer.click('[aria-label="Outcome conflict"] button', 'Use latest');
    await waitField('Outcome', 'Conflicting outcome from second browser');
    await editField(viewer, 'Outcome', 'Outcome from first browser');
    await other.click(`${panel} button`, 'Edit Feature');
    await editField(other, 'Outcome', 'Second conflicting outcome');
    await save(other);
    await waitField('Outcome', 'Outcome from first browser', true);
  });
  await viewer.click('[aria-label="Outcome conflict"] button', 'Keep mine');
  await save(viewer);
  await viewer.show('Outcome from first browser');
  await viewer.show('Title saved by second browser');
  console.log('Feature drafts merged live, convergence cleared a draft field, and only the conflicting field required a choice.');
});

await browser('Record editor', async viewer => {
  const form = `${panel} form[aria-label="Edit Issue"]`;
  const control = name => `[...document.querySelectorAll(${JSON.stringify(`${form} label`)})].filter(
    label => label.getClientRects().length && label.firstChild?.textContent === ${JSON.stringify(name)})
    .map(label => label.querySelector('input, textarea, select'))[0]`;
  async function openIssue(client, handle) {
    if (handle) await client.selectHandle(handle);
    await client.click('.gyld-connection button', 'Views');
    await client.click('[data-generated-library] button', 'Browse concepts');
    await client.click('button[aria-label="Browse records for Issue"]', 'Browse records');
    await client.click('[data-generated-panel="list"] button', 'Slow reload');
    await client.click(`${panel} button`, 'Edit Issue');
  }
  const set = (client, name, value) => client.evaluate(`(() => {
    const el = ${control(name)};
    if (!el) throw new Error('Missing Issue field ' + ${JSON.stringify(name)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  })()`);
  const state = (client, name) => client.evaluate(`(() => {
    const el = ${control(name)};
    return el && { tag: el.tagName, value: el.value, conflict: el.getAttribute('aria-invalid') === 'true',
      options: el.tagName === 'SELECT' ? [...el.options].map(option => option.textContent) : undefined };
  })()`);
  const expect = (client, name, check, label) => waitFor(`Issue ${name}: ${label}`, async () => {
    const value = await state(client, name);
    return value && check(value);
  });
  const save = client => client.click(`${form} button`, 'Save Issue');

  await openIssue(viewer, 'Probe overlay');
  await expect(viewer, 'Title', field => field.tag === 'INPUT' && field.value === 'Slow reload', 'single-line title');
  await expect(viewer, 'Description', field => field.tag === 'TEXTAREA', 'multiline description');
  await expect(viewer, 'Severity', field => field.tag === 'SELECT' && field.value === 'urgent' &&
    ['low', 'medium', 'high', 'urgent (invalid)'].every(option => field.options.includes(option)), 'overlay choices');
  await expect(viewer, 'Status', field => field.tag === 'SELECT' && field.options.includes('current'), 'status choices');
  assert.deepEqual(await viewer.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${form} label`)})]
    .filter(label => label.getClientRects().length).map(label => label.firstChild.textContent)`),
  ['Title', 'Severity', 'Status', 'Description'], 'The authored form must order the fields');
  await set(viewer, 'Title', 'Slow reload on the overlay');
  await set(viewer, 'Description', 'Description kept by the first browser');

  await viewer.click('button[data-desktop-target="2"]');
  await openIssue(viewer);
  await expect(viewer, 'Severity', field => field.tag === 'INPUT' && field.value === 'urgent', 'free text on main');
  await expect(viewer, 'Title', field => field.value === 'Slow reload', 'no overlay draft on main');
  await viewer.click(`${form} button`, 'Cancel Issue edit');
  await viewer.click('button[data-desktop-target="1"]');
  await expect(viewer, 'Title', field => field.value === 'Slow reload on the overlay', 'overlay draft restored');
  console.log('The Issue editor followed each handle\'s effective schema and kept its draft on the overlay desktop.');

  await browser('Issue collaborator', async other => {
    await openIssue(other, 'Probe overlay');
    await set(other, 'Status', 'current');
    await save(other);
    await expect(viewer, 'Status', field => field.value === 'current' && !field.conflict, 'live status');
    await expect(viewer, 'Title', field => field.value === 'Slow reload on the overlay', 'draft title kept');
    await other.click(`${panel} button`, 'Edit Issue');
    await set(other, 'Description', 'Description from the second browser');
    await save(other);
    await expect(viewer, 'Description', field => field.value === 'Description kept by the first browser' && field.conflict,
      'conflict marked');
  });
  await viewer.show('Description from the second browser');
  assert.equal(await viewer.evaluate(`document.querySelectorAll(${JSON.stringify(`${form} [aria-invalid="true"]`)}).length`), 1);
  assert.equal(await viewer.evaluate(`document.querySelector(${JSON.stringify(`${form} button[type="submit"]`)}).disabled`), true);
  await viewer.click('[aria-label="Description conflict"] button', 'Keep mine');
  await set(viewer, 'Severity', 'high');
  await save(viewer);
  await viewer.show('Slow reload on the overlay');
  await viewer.show('Description kept by the first browser');
  assert.equal(await viewer.evaluate(`Boolean(document.querySelector(${JSON.stringify(form)}))`), false);
  console.log('Two Issue editors merged a live status change, resolved one conflicting field, and saved an overlay choice.');
});

await browser('Reference editor', async viewer => {
  const form = `${panel} form[aria-label="Edit Requirement"]`;
  const reference = `${form} [data-reference-field="feature"]`;
  async function openRequirement(client) {
    await client.selectHandle('Probe overlay');
    await client.click('.gyld-connection button', 'Views');
    await client.click('[data-generated-library] button', 'Browse concepts');
    await client.click('button[aria-label="Browse records for Requirement"]', 'Browse records');
    await client.click('[data-generated-panel="list"] button', 'Link me to a feature');
    await client.click(`${panel} button`, 'Edit Requirement');
  }
  const shown = client => client.evaluate(`(() => {
    const field = [...document.querySelectorAll(${JSON.stringify(reference)})].find(el => el.getClientRects().length);
    const output = field?.querySelector('output');
    return output && { label: output.textContent, conflict: output.getAttribute('aria-invalid') === 'true' };
  })()`);
  const expectFeature = (client, label, conflict = false) => waitFor(`Feature reference ${label}`, async () => {
    const value = await shown(client);
    return value?.label === label && value.conflict === conflict;
  });
  const choose = (client, search, label) => chooseReference(client, reference, search, label);
  const setStatus = (client, value) => client.evaluate(`(() => {
    const select = [...document.querySelectorAll(${JSON.stringify(`${form} select[name="status"]`)})].find(el => el.getClientRects().length);
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(value)});
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const save = client => client.click(`${form} button`, 'Save Requirement');

  await openRequirement(viewer);
  await expectFeature(viewer, 'None');
  await choose(viewer, 'offline', 'Offline Feature');
  await expectFeature(viewer, 'Offline Feature');
  await browser('Reference collaborator', async other => {
    await openRequirement(other);
    await choose(other, 'second', 'Title saved by second browser');
    await setStatus(other, 'current');
    await save(other);
    await other.show('Title saved by second browser');
    await expectFeature(viewer, 'Offline Feature', true);
    await waitFor('live status merged', () => viewer.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${form} select[name="status"]`)})]
      .some(select => select.getClientRects().length && select.value === 'current' && select.getAttribute('aria-invalid') !== 'true')`));
  });
  await viewer.show('Title saved by second browser');
  await viewer.click('[aria-label="Feature conflict"] button', 'Keep mine');
  await expectFeature(viewer, 'Offline Feature');
  await save(viewer);
  await waitFor('saved reference editor closed', async () =>
    !(await viewer.evaluate(`Boolean(document.querySelector(${JSON.stringify(form)}))`)));
  await viewer.show('Offline Feature');
  console.log('Two editors chose different Feature references; the live status merged and the kept reference saved.');
});

await browser('Concept counts and graph', async viewer => {
  const count = name => viewer.evaluate(`(() => {
    const row = [...document.querySelectorAll('.gyld-row')].find(row => row.getClientRects().length &&
      row.querySelector('button[aria-label="Browse records for ${name}"]'));
    const value = row?.querySelector('[data-record-count]');
    return value && { count: Number(value.dataset.recordCount), text: value.textContent };
  })()`);
  const expectCount = (name, check, label) => waitFor(`${name} count ${label}`, async () => {
    const value = await count(name);
    return value && check(value);
  });
  await viewer.click('.gyld-connection button', 'Views');
  await viewer.click('[data-generated-library] button', 'Browse concepts');
  await expectCount('Feature', value => value.count === 2 && !value.text.includes('('), 'on main');
  const documents = (await expectCount('SectionedDocument', () => true, 'present'), await count('SectionedDocument')).count;
  const command = { v: 1, op: 'document.create', request_id: randomUUID(), args: { title: 'Counted live', body: 'Created by the harness' } };
  const reply = await waitFor('independent document', () => {
    const value = JSON.parse(execFileSync(supplier, ['call', '--node', node, '--key-file', keyFile], {
      input: JSON.stringify(command), encoding: 'utf8', timeout: 10_000,
    }));
    return value.error?.code === 'busy' ? undefined : value;
  });
  assert.ok(reply.ok, JSON.stringify(reply));
  await expectCount('SectionedDocument', value => value.count === documents + 1, 'after an independent commit');
  await viewer.selectHandle('Probe overlay');
  await expectCount('OverlayFinding', value => value.count === 1 && !value.text.includes('('), 'overlay only');
  await expectCount('Feature', value => value.count === 2 && /\(.+: 2 · Probe overlay: 2\)/.test(value.text), 'per handle');
  console.log('Concept record counts followed record access, split by handle, and refreshed after an independent commit.');

  await viewer.click('.gyld-view-controls button', 'Graph view');
  await waitFor('graph count badge', () => viewer.evaluate(
    `document.querySelector('[data-concept-id] .gyld-concept-count')?.textContent.trim().length > 0`));
  await viewer.evaluate(`(() => {
    const select = [...document.querySelectorAll('.gyld-concept-controls select')].find(el => el.getClientRects().length);
    const option = [...select.options].find(option => option.textContent === 'Feature');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await viewer.click('[aria-label="Concept relationships"] button[aria-label="Browse records for Requirement"]', 'Browse records');
  await viewer.click('[data-generated-panel="list"] button', 'Link me to a feature');
  console.log('The graph showed record counts and opened a related concept\'s records from its peer list.');
});
