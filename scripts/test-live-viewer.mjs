import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export async function withChrome(chrome, scratch, exercise) {
  const profile = await mkdtemp(scratch);
  const browser = spawn(chrome, [
    '--headless=new', '--no-first-run', '--disable-default-apps',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1', 'about:blank',
  ], { stdio: 'ignore' });
  const stopped = new Promise((resolve) => {
    browser.once('close', resolve);
  });
  let launchError;
  browser.on('error', (error) => { launchError = error; });
  let page;
  try {
    page = await attach(profile, () => launchError);
    return await exercise(page);
  } finally {
    page?.close();
    browser.kill();
    const exited = await Promise.race([stopped.then(() => true), pause(5_000, false, { ref: false })]);
    if (!exited) {
      browser.kill('SIGKILL');
      await stopped;
    }
  }
}

export async function waitFor(description, observe, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await observe();
    if (result) {
      return result;
    }
    await pause(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function attach(profile, getLaunchError) {
  const port = await waitFor('Chrome DevTools', async () => {
    const launchError = getLaunchError();
    if (launchError) {
      throw launchError;
    }
    const name = join(profile, 'DevToolsActivePort');
    const discovery = await readFile(name, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }
      return '';
    });
    return discovery.split('\n')[0];
  });
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(5_000),
  }).then((response) => response.json());
  const target = targets.find(({ type }) => type === 'page');
  if (!target) {
    throw new Error('Chrome started without a page');
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const calls = new Map();
  const observers = new Map();
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const reply = JSON.parse(data);
    const call = calls.get(reply.id);
    if (call) {
      calls.delete(reply.id);
      clearTimeout(call.timeout);
      if (reply.error) {
        call.reject(new Error(reply.error.message));
      } else {
        call.resolve(reply.result);
      }
    } else {
      observers.get(reply.method)?.(reply.params);
    }
  });
  return {
    close: () => socket.close(),
    observe(method, listener) {
      observers.set(method, listener);
    },
    send(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          calls.delete(id);
          reject(new Error(`Chrome did not answer ${method}`));
        }, 10_000);
        calls.set(id, { timeout, resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

function watchTransport(page) {
  const pending = new Map();
  const accepted = [];
  const streams = [];
  const credentials = [];
  page.observe('Network.requestWillBeSent', ({ requestId, request }) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && path === '/api/gyld/command' && request.postData) {
      pending.set(requestId, { frame: JSON.parse(request.postData) });
    } else if (request.method === 'GET' && path === '/api/gyld/stream') {
      pending.set(requestId, { stream: true });
    }
    if (path.startsWith('/api/gyld/')) {
      credentials.push(Object.keys(request.headers).some(name => name.toLowerCase() === 'authorization'));
    }
  });
  page.observe('Network.responseReceived', ({ requestId, response }) => {
    const request = pending.get(requestId);
    pending.delete(requestId);
    if (request?.frame && response.status === 202) {
      accepted.push(request.frame);
    } else if (request?.stream && response.status === 200) {
      streams.push(requestId);
    }
  });
  return {
    accepted,
    streams,
    credentials,
    async verify(offset, operations) {
      const commands = await waitFor('streamed command acceptances', () => {
        const frames = accepted.slice(offset);
        return operations.every((op) => frames.some((frame) => frame.command?.op === op)) && frames;
      });
      const streamIds = new Set(commands.map(({ streamId }) => streamId));
      assert.equal(streamIds.size, 1, 'Expected one browser stream for all accepted commands');
      const [streamId] = streamIds;
      assert.ok(streamId, 'Accepted commands did not name a stream');
      return { commands, streamId };
    },
  };
}

// These helpers execute inside the browser. Use the controls' accessible labels
// so the test exercises the forms and navigation the operator sees.
export function pageHelpers() {
  const normalize = (text) => text.replace(/\s+/g, ' ').trim();
  const visible = (element) => element.getClientRects().length > 0;
  const dockArea = element => element?.closest('section[data-gryth-window]')
    ?.querySelector('.gwin-titlebar .gwin-id')?.textContent;
  const folderEntry = id => [...document.querySelectorAll('[data-folder-entry]')].find(element =>
    visible(element) && element.getAttribute('data-folder-entry') === id);
  const getButton = (name, scope = document) => [...scope.querySelectorAll('button')].find((button) => (
    visible(button) && !button.disabled &&
      normalize(button.getAttribute('aria-label') ?? button.innerText) === name
  ));
  const getField = (name, scope = document) => [...scope.querySelectorAll('label')].find((label) => {
    if (!label.control || !visible(label.control)) {
      return false;
    }
    const labelText = label.cloneNode(true);
    labelText.querySelectorAll('input, textarea, select').forEach((control) => control.remove());
    return normalize(labelText.textContent) === name;
  })?.control;
  const fillField = (field, value) => {
    if (!field) {
      return false;
    }
    const valueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set;
    valueSetter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field.value === value;
  };
  const removalDialog = () => document.querySelector('dialog[open]');
  const menuItems = () => [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].filter(visible);
  const menuItemName = element => normalize(element.getAttribute('aria-label') ?? element.innerText);
  const recordSection = (section, title) =>
    [...document.querySelectorAll('[aria-label]')].find(element =>
      visible(element) && element.getAttribute('aria-label') === section &&
      element.querySelector('h2')?.innerText === title);
  const conceptsTab = () => document.querySelector('[data-gryth-tool="gyld.concepts"]');
  const conceptViewport = () => conceptsTab()?.querySelector('[aria-label="Concept relationship graph"]');
  const conceptName = node => normalize(node.querySelector('strong')?.textContent ?? node.innerText);
  const dragRecord = (title, target) => {
    const source = getButton(title)?.closest('[draggable="true"]');
    if (!source || !target) {
      return false;
    }
    const dataTransfer = new DataTransfer();
    const drag = type => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
    source.dispatchEvent(drag('dragstart'));
    target.dispatchEvent(drag('dragenter'));
    if (target.dispatchEvent(drag('dragover'))) {
      source.dispatchEvent(drag('dragend'));
      return false;
    }
    target.dispatchEvent(drag('drop'));
    source.dispatchEvent(drag('dragend'));
    return true;
  };
  return {
    button: (name) => Boolean(getButton(name)),
    field: (name) => Boolean(getField(name)),
    value: (name) => getField(name)?.value,
    click(name) {
      const button = getButton(name);
      if (!button) {
        return false;
      }
      button.click();
      return true;
    },
    optionValue(name, title) {
      const field = getField(name);
      if (!(field instanceof HTMLSelectElement)) {
        return null;
      }
      return [...field.options].find(option => option.value && normalize(option.textContent).includes(title))?.value;
    },
    dragIntoFolder(title, folder) {
      const target = getButton(folder)?.closest('[data-folder-drop-target]');
      return dragRecord(title, target);
    },
    dragIntoFolderGraph(title, folderId) {
      const graph = document.querySelector('[aria-label="Project folder graph"]');
      const target = graph?.querySelector(`button[data-folder-id="${CSS.escape(folderId)}"]`);
      return dragRecord(title, target);
    },
    folderIsEmpty(name) {
      return [...document.querySelectorAll('.gyld-view')].some(view =>
        view.querySelector('h1')?.textContent === name &&
        view.innerText.includes('This folder has no visible entries.'));
    },
    folderContains: id => Boolean(folderEntry(id)),
    conceptList() {
      const pane = conceptsTab();
      if (!pane) {
        return null;
      }
      const rows = [...pane.querySelectorAll('button[data-concept-list-id]')].filter(visible);
      const document = rows.find(node => conceptName(node) === 'Document');
      return {
        tab: pane.getAttribute('data-gryth-tab'),
        count: rows.length,
        parent: normalize(document?.closest('li')?.innerText ?? ''),
      };
    },
    conceptGraph() {
      const pane = conceptsTab();
      const graph = conceptViewport();
      if (!graph || !visible(graph)) {
        return null;
      }
      const nodes = [...graph.querySelectorAll('button[data-concept-id]')];
      return {
        tab: pane.getAttribute('data-gryth-tab'),
        nodes: Object.fromEntries(nodes.map(node =>
          [conceptName(node), node.getAttribute('data-concept-id')])),
        positions: Object.fromEntries(nodes.map(node => {
          const card = node.closest('li');
          return [conceptName(node), [parseFloat(card.style.left), parseFloat(card.style.top)]];
        })),
        active: nodes.find(node => node.getAttribute('aria-pressed') === 'true')?.getAttribute('data-concept-id'),
        edges: [...graph.querySelectorAll('path[data-edge-kind][data-source-id][data-target-id]')].map(edge => ({
          kind: edge.getAttribute('data-edge-kind'),
          source: edge.getAttribute('data-source-id'),
          target: edge.getAttribute('data-target-id'),
          property: edge.getAttribute('data-reference-property'),
        })),
      };
    },
    selectGraphConcept(id) {
      const node = conceptViewport()?.querySelector(`button[data-concept-id="${CSS.escape(id)}"]`);
      if (!node) {
        return false;
      }
      node.click();
      return true;
    },
    graphCamera() {
      const viewport = conceptViewport();
      const canvas = viewport?.querySelector('.gyld-concept-canvas');
      if (!canvas) {
        return null;
      }
      const bounds = canvas.getBoundingClientRect();
      const frame = viewport.getBoundingClientRect();
      return {
        width: bounds.width, x: bounds.x - frame.x, y: bounds.y - frame.y,
        left: viewport.scrollLeft, top: viewport.scrollTop,
        panning: viewport.getAttribute('data-graph-panning') === 'true',
      };
    },
    graphPanGesture() {
      const viewport = conceptViewport();
      if (!viewport) {
        return null;
      }
      const bounds = viewport.getBoundingClientRect();
      const left = Math.max(0, bounds.left);
      const top = Math.max(0, bounds.top);
      const width = Math.min(window.innerWidth, bounds.right) - left;
      const height = Math.min(window.innerHeight, bounds.bottom) - top;
      const dx = viewport.scrollLeft < (viewport.scrollWidth - viewport.clientWidth) / 2 ? -48 : 48;
      const dy = viewport.scrollTop < (viewport.scrollHeight - viewport.clientHeight) / 2 ? -40 : 40;
      for (const row of [0.5, 0.33, 0.67, 0.2, 0.8]) {
        for (const column of [0.5, 0.33, 0.67, 0.2, 0.8]) {
          const x = Math.round(left + width * column);
          const y = Math.round(top + height * row);
          const target = document.elementFromPoint(x, y);
          if (x + dx > left + 4 && x + dx < left + width - 4 && y + dy > top + 4 && y + dy < top + height - 4 &&
              viewport.contains(target) && !target?.closest('button, select, input, a')) {
            return { x, y, dx, dy };
          }
        }
      }
      return null;
    },
    folderTab(title) {
      const pane = [...document.querySelectorAll('.gyld-view')].find(view =>
        visible(view) && view.querySelector('h1')?.textContent === title);
      return pane?.closest('[data-gryth-tool="gyld.folders"]')?.getAttribute('data-gryth-tab');
    },
    folderGraph() {
      const graph = document.querySelector('[aria-label="Project folder graph"]');
      if (!graph || !visible(graph) || graph.getAttribute('aria-busy') === 'true') {
        return null;
      }
      const nodes = [...graph.querySelectorAll('button[data-folder-id]')];
      return {
        area: dockArea(graph),
        nodes: Object.fromEntries(nodes.map(node =>
          [node.getAttribute('aria-label'), node.getAttribute('data-folder-id')])),
        counts: Object.fromEntries(nodes.map(node =>
          [node.getAttribute('aria-label'), [...node.closest('li').querySelectorAll('[data-folder-content-count]')].map(badge =>
            normalize(badge.innerText))])),
        links: [...graph.querySelectorAll('path[data-parent-id][data-child-id]')].map(link =>
          [link.getAttribute('data-parent-id'), link.getAttribute('data-child-id')]),
      };
    },
    openGraphMenu(kind, id, keyboard) {
      const graph = document.querySelector(`[aria-label="Project ${kind} graph"]`);
      const button = graph?.querySelector(`button[data-${kind}-id="${CSS.escape(id)}"]`);
      if (!button || !visible(button)) {
        return false;
      }
      if (keyboard) {
        button.focus();
        button.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F10', shiftKey: true }));
      } else {
        const rect = button.getBoundingClientRect();
        button.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, button: 2, clientX: rect.left, clientY: rect.bottom,
        }));
      }
      return true;
    },
    graphMenuOptions: () => menuItems().map(menuItemName),
    graphMenuAction(name) {
      const item = menuItems().find(element =>
        !element.disabled && element.getAttribute('aria-disabled') !== 'true' && menuItemName(element) === name);
      if (!item) {
        return false;
      }
      item.click();
      return true;
    },
    handleFormParent(label) {
      return [...document.querySelectorAll('form p')].some(element =>
        visible(element) && normalize(element.textContent) === `Parent handle ${label}`);
    },
    handleGraphNode(label) {
      const graph = document.querySelector('[aria-label="Project handle graph"]');
      if (!graph || graph.getAttribute('aria-busy') === 'true') {
        return null;
      }
      const node = [...graph.querySelectorAll('button[data-handle-id]')].find(button => button.title === label);
      if (!node) {
        return null;
      }
      const id = node.getAttribute('data-handle-id');
      const edge = graph.querySelector(`path[data-child-id="${CSS.escape(id)}"]`);
      return {
        id,
        parent: edge?.getAttribute('data-parent-id'),
        mode: node.querySelector('.gyld-handle-graph-mode')?.textContent,
        active: node.getAttribute('aria-current') === 'true',
      };
    },
    removalNamesFolder(title) {
      const dialog = removalDialog();
      return Boolean(dialog && visible(dialog) && normalize(dialog.innerText).includes(title));
    },
    clickRemovalDialog(name) {
      const dialog = removalDialog();
      const button = dialog && getButton(name, dialog);
      if (!button) {
        return false;
      }
      button.click();
      return true;
    },
    pressTab(area, title) {
      const button = [...document.querySelectorAll('.gwin-titlebar .tk-seg')].find(tab =>
        visible(tab) && dockArea(tab) === area && tab.title === title);
      if (!button) {
        return false;
      }
      button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, cancelable: true }));
      return true;
    },
    releaseTab() {
      const overlay = document.querySelector('.drag-overlay.drag-tab');
      if (!overlay) {
        return false;
      }
      overlay.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      return true;
    },
    folderEntryAction(id, name) {
      const row = folderEntry(id)?.closest('li');
      const button = row && [...row.querySelectorAll('button')].find(action => visible(action) && !action.disabled &&
        normalize(action.getAttribute('aria-label') ?? action.innerText) === name);
      if (!button) {
        return false;
      }
      button.click();
      return true;
    },
    fill: (name, value) => fillField(getField(name), value),
    fillRequirement(index, name, value) {
      const group = [...document.querySelectorAll('fieldset')].find(fieldset =>
        visible(fieldset) && normalize(fieldset.querySelector(':scope > legend')?.textContent ?? '') ===
          `Requirement ${index}`);
      if (!group) {
        return false;
      }
      return fillField(getField(name, group), value);
    },
    taskAncestorTags(title) {
      const row = getButton(title)?.closest('li.gyld-row');
      return row ? [...row.querySelectorAll('button.gyld-task-ancestor')].map(button => ({
        text: normalize(button.textContent),
        name: button.getAttribute('aria-label'),
      })) : null;
    },
    documentPresentation(title) {
      const details = recordSection('Document details', title);
      if (!details) {
        return null;
      }
      const requirements = details.querySelector('[aria-label="Linked requirements"]');
      return {
        body: details.querySelector('.gyld-document-body')?.textContent,
        hasRequirements: Boolean(requirements),
        requirements: requirements?.getAttribute('aria-busy') === 'false'
          ? [...requirements.querySelectorAll('li')].map(row => ({
            statement: row.querySelector('h4')?.textContent,
            acceptance_criteria: row.querySelector('dd')?.textContent,
            priority: row.querySelector('.gyld-meta')?.textContent?.replace(/^Priority /, ''),
            status: row.querySelector('[data-status]')?.getAttribute('data-status'),
          }))
          : undefined,
      };
    },
    record(section, title, body) {
      const found = recordSection(section, title);
      if (!found || !normalize(found.innerText).includes(normalize(body))) {
        return false;
      }
      const fields = [...found.querySelectorAll('dt')];
      const id = fields.find((field) => normalize(field.innerText) === 'Record ID')?.nextElementSibling?.innerText;
      const revision = fields.find((field) => normalize(field.innerText) === 'Revision')?.nextElementSibling?.innerText;
      return id && revision ? id.trim() : false;
    },
  };
}

export async function evaluatePage(page, expression) {
  const { result, exceptionDetails } = await page.send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}

function viewerControls(page, settings) {
  const evaluate = (expression) => evaluatePage(page, expression);
  const perform = (action, ...args) => evaluate(
    `(${pageHelpers.toString()})().${action}(...${JSON.stringify(args)})`,
  );
  const click = (name) => waitFor(name, () => perform('click', name));
  const fill = (name, value) => waitFor(name, () => perform('fill', name, value));
  const record = (...args) => waitFor(args[0], () => perform('record', ...args));

  async function connect() {
    if (settings.localAccess) {
      await waitFor('automatic local connection', () => perform('button', 'Open live Tasks'));
      assert.equal(await perform('field', 'Access token'), false);
      assert.equal(await perform('button', 'Disconnect'), false);
      assert.equal(await evaluate("sessionStorage.getItem('gyld.viewer.access-token')"), null);
      return;
    }
    const state = await waitFor('viewer connection form or connected toolbar', async () => {
      if (await perform('button', 'Open live Tasks')) {
        return 'connected';
      }
      if (await perform('field', 'Access token')) {
        return 'form';
      }
      if (await perform('button', 'Connect to Gyldan')) {
        return 'closed';
      }
      return false;
    });
    if (state === 'connected') {
      return;
    }
    if (state === 'closed') {
      await click('Connect to Gyldan');
    }
    await fill('Access token', settings.token);
    await click('Connect');
    await waitFor('connected toolbar', () => perform('button', 'Open live Tasks'));
  }

  const active = (desktop, label) => waitFor(`Desktop ${desktop} handle ${label}`, () => evaluate(
    `document.querySelector('button[data-gyld-active-handle]')?.innerText.replace(/\\s+/g, ' ').trim() ===
      ${JSON.stringify(`Desktop ${desktop} · Handle ${label}`)}`,
  ));

  async function showDesktop(desktop) {
    await click(`Desktop ${desktop}`);
    await waitFor(`Desktop ${desktop} to open`, () => evaluate(
      `document.querySelector('[data-desktop-target="${desktop}"]')?.getAttribute('aria-current') === 'page'`,
    ));
  }

  const openHandles = () => waitFor('the desktop handle picker', () => evaluate(`(() => {
    const button = document.querySelector('button[data-gyld-active-handle]');
    if (!button || button.disabled) {
      return false;
    }
    button.click();
    return true;
  })()`));
  return { evaluate, perform, click, fill, record, connect, active, showDesktop, openHandles };
}

async function openFolderRoot({ click, perform }) {
  await click('+ Folders');
  if (await perform('button', 'All folders')) {
    await click('All folders');
  }
}

async function fileRecords(controls, settings, transport, taskId, documentId) {
  const { perform, click, fill } = controls;
  const names = settings.filing;
  const start = transport.accepted.length;
  const contains = id => perform('folderContains', id);
  const select = async (field, title) => {
    const value = await waitFor(title, () => perform('optionValue', field, title));
    await fill(field, value);
    return value;
  };

  await click('Back to documents');
  await openFolderRoot(controls);
  for (const name of [names.source, names.destination]) {
    await click('New folder');
    await fill('Folder name', name);
    await click('Create folder');
    await click(name);
    await waitFor(`committed empty folder ${name}`, () => perform('folderIsEmpty', name));
    await click('All folders');
  }

  await waitFor('drag from Documents to a project folder', () =>
    perform('dragIntoFolder', settings.editedDocumentTitle, names.source));
  await click(names.source);
  await waitFor('dropped document is visible in the source folder', () => contains(documentId));
  await waitFor('move button on the filed document', () =>
    perform('folderEntryAction', documentId, 'Move to folder'));
  const destinationId = await select('Destination folder', names.destination);
  await click('Move entry');
  await waitFor('document left its original folder', () => perform('folderIsEmpty', names.source));

  await click('All folders');
  await click(names.destination);
  await waitFor('moved document is in the destination folder', () => contains(documentId));
  await click('All folders');
  await click('Add to folder');
  assert.equal(await select('Item', settings.editedTaskTitle), taskId);
  assert.equal(await select('Destination folder', names.destination), destinationId);
  await click('Add entry');
  await click(names.destination);
  await waitFor('task filed using the Add entry form', () => contains(taskId));

  const writes = transport.accepted.slice(start).filter(({ command }) =>
    command.op === 'folder.create' || command.op === 'folder.move');
  assert.ok(writes.every(({ desktopId, command }) => desktopId === 1 && command.handle_id === undefined));
  const create = name => {
    const write = writes.find(({ command }) => command.op === 'folder.create' && command.args.name === name);
    assert.ok(write, `Missing folder creation command for ${name}`);
    return write.command.request_id;
  };
  const mutations = writes.filter(({ command }) => command.op === 'folder.move').map(({ command }) => command);
  const drop = mutations.find(command => command.args.entry_id === documentId && command.args.from_folder_id === undefined);
  const move = mutations.find(command => command.args.entry_id === documentId && command.args.from_folder_id !== undefined);
  const file = mutations.find(command => command.args.entry_id === taskId);
  assert.ok(drop && move && file, 'Missing a folder entry command');
  const sourceId = drop.args.folder_id;
  assert.deepEqual(move.args, { entry_id: documentId, folder_id: destinationId, from_folder_id: sourceId });
  assert.deepEqual(file.args, { entry_id: taskId, folder_id: destinationId });
  return {
    sourceId, destinationId, createSource: create(names.source), createDestination: create(names.destination),
    drop: drop.request_id, move: move.request_id, file: file.request_id,
  };
}

async function exploreFolders(controls, settings, filing, transport, requirements) {
  const { perform, click, fill } = controls;
  const { destination, child, removable } = settings.filing;
  const start = transport.accepted.length;
  const folderTab = await waitFor('Folder pane tab', () => perform('folderTab', destination));
  await click('New folder');
  await fill('Folder name', child);
  await click('Create folder');
  await waitFor('nested folder in the Folder pane', () => perform('button', child));

  const graphWithParent = async (parent, previousParent) => {
    const graph = await perform('folderGraph');
    const childId = graph?.nodes[child];
    const parentId = graph?.nodes[parent];
    return graph?.area === 'navigation' && childId && parentId &&
      graph.links.some(([from, to]) => from === parentId && to === childId) &&
      !graph.links.some(([from, to]) => from === graph.nodes[previousParent] && to === childId) && graph;
  };
  const clickGraphTab = async () => {
    await waitFor('existing Folder Explorer tab', () => perform('pressTab', 'navigation', 'Folder Explorer'));
    await waitFor('Gryth tab selection overlay', () => perform('releaseTab'));
  };
  const chooseFolderAction = async (folderId, action, keyboard = false) => {
    await waitFor(`folder node for ${action}`, () => perform('openGraphMenu', 'folder', folderId, keyboard));
    await waitFor(action, () => perform('graphMenuAction', action));
  };

  await click('+ Folder Explorer');
  const initial = await waitFor('nested folder edge in the navigation graph', () => graphWithParent(destination));
  assert.equal(initial.nodes[destination], filing.destinationId);
  const childId = initial.nodes[child];
  await chooseFolderAction(childId, 'Open folder');
  assert.equal(
    await waitFor('graph node opened its folder', () => perform('folderTab', child)),
    folderTab, 'The graph should open the child in the existing Folders tab',
  );

  await clickGraphTab();
  await waitFor('return to the graph', () => perform('folderGraph'));
  await click(destination);
  assert.equal(await waitFor('graph node reopened the parent', () => perform('folderTab', destination)), folderTab);
  await waitFor('move button on the subfolder', () => perform('folderEntryAction', childId, 'Move to folder'));
  const parentTitle = settings.folderTitle;
  const parentId = await waitFor(parentTitle, () => perform('optionValue', 'Destination folder', parentTitle));
  assert.equal(parentId, initial.nodes[parentTitle]);
  await fill('Destination folder', parentId);
  await click('Move entry');
  await waitFor('original parent no longer contains the subfolder', async () => !(await perform('folderContains', childId)));

  await clickGraphTab();
  await waitFor('navigation graph refreshed its parent edge', () => graphWithParent(parentTitle, destination));
  await chooseFolderAction(childId, 'Create subfolder', true);
  await fill('Folder name', removable);
  await click('Create folder');
  const removedId = await waitFor('subfolder created from the graph menu', async () => {
    const graph = await perform('folderGraph');
    const id = graph?.nodes[removable];
    return id && graph.links.some(([from, to]) => from === childId && to === id) && id;
  });

  const confirmRemoval = async button => {
    await chooseFolderAction(removedId, 'Remove folder');
    await waitFor('confirmation naming the chosen folder', () => perform('removalNamesFolder', removable));
    await waitFor(button, () => perform('clickRemovalDialog', button));
  };
  await confirmRemoval('Cancel');
  await waitFor('cancelled confirmation to close', async () => !(await perform('removalNamesFolder', removable)));
  assert.equal((await perform('folderGraph'))?.nodes[removable], removedId);
  assert.ok(!transport.accepted.slice(start).some(({ command }) => command.op === 'folder.remove'));
  await confirmRemoval('Remove folder');
  await waitFor('removed folder and its edge to disappear', async () => {
    const graph = await perform('folderGraph');
    return graph?.nodes[child] === childId && !graph.nodes[removable] &&
      !graph.links.some(([from, to]) => from === removedId || to === removedId);
  });
  await waitFor('Folder Explorer accepts a drag from Documents', () =>
    perform('dragIntoFolderGraph', requirements.title, filing.destinationId));
  await click(destination);
  assert.equal(await waitFor('target graph node reopened the folder', () => perform('folderTab', destination)), folderTab);
  await waitFor('requirements document filed in the graph node folder', () => perform('folderContains', requirements.id));

  const writes = transport.accepted.slice(start).map(({ command }) => command);
  const create = writes.find(command => command.op === 'folder.create' && command.args.name === child);
  const move = writes.find(command => command.op === 'folder.move' && command.args.entry_id === childId);
  const createRemovable = writes.find(command => command.op === 'folder.create' && command.args.name === removable);
  const remove = writes.find(command => command.op === 'folder.remove');
  const fileRequirements = writes.find(command => command.op === 'folder.move' && command.args.entry_id === requirements.id);
  assert.deepEqual(create?.args, { name: child, parent_id: filing.destinationId });
  assert.deepEqual(move?.args, { entry_id: childId, folder_id: parentId, from_folder_id: filing.destinationId });
  assert.deepEqual(createRemovable?.args, { name: removable, parent_id: childId });
  assert.deepEqual(remove?.args, { folder_id: removedId });
  assert.deepEqual(fileRequirements?.args, { entry_id: requirements.id, folder_id: filing.destinationId });
  return {
    childId, parentId, createChild: create.request_id, moveChild: move.request_id,
    removedId, createRemovable: createRemovable.request_id, remove: remove.request_id,
    fileRequirements: fileRequirements.request_id,
  };
}

async function verifyReopenedFolders(controls, settings, taskId, documentId, requirementsId) {
  const { click, perform } = controls;
  await openFolderRoot(controls);
  await click(settings.filing.source);
  await waitFor('original folder is still empty after reload', () =>
    perform('folderIsEmpty', settings.filing.source));
  await click('All folders');
  await click(settings.filing.destination);
  await waitFor('destination entries survived reload', async () =>
    await perform('folderContains', documentId) && await perform('folderContains', taskId) &&
    await perform('folderContains', requirementsId));
  await click('+ Folder Explorer');
  const graph = await waitFor('folder graph shows live contents after reload', async () => {
    const graph = await perform('folderGraph');
    return graph?.nodes[settings.filing.child] && !graph.nodes[settings.filing.removable] &&
      graph.counts[settings.filing.destination]?.includes('Requirements 1') && graph;
  });
  assert.deepEqual(graph.counts[settings.filing.destination].sort(), ['Documents 1', 'Requirements 1', 'Tasks 1']);
  assert.deepEqual(graph.counts[settings.folderTitle].sort(), ['Folders 1', 'Sessions 1']);
  assert.deepEqual(graph.counts[settings.filing.source], []);
  await click('Close Folder Explorer');
}

async function reloadViewer(page, controls) {
  const pageStart = await controls.evaluate('performance.timeOrigin');
  const session = await controls.evaluate("sessionStorage.getItem('gyld.viewer.session')");
  await page.send('Page.reload');
  await waitFor('page reload', () => controls.evaluate(`performance.timeOrigin !== ${pageStart}`));
  await controls.connect();
  assert.equal(await controls.evaluate("sessionStorage.getItem('gyld.viewer.session')"), session);
}

async function withPausedDesktopReads(page, viewer, desktop, check) {
  const held = [];
  let releasing = false;
  const resume = requestId => page.send('Fetch.continueRequest', { requestId });
  page.observe('Fetch.requestPaused', ({ requestId, request }) => {
    const url = new URL(request.url);
    const selection = url.pathname === '/api/gyld/selection' &&
      url.searchParams.get('desktopId') === String(desktop);
    if (!releasing && (selection || url.pathname === '/api/gyld/command')) {
      held.push({ requestId, selection });
    } else {
      void resume(requestId).catch(() => {});
    }
  });
  await page.send('Fetch.enable', { patterns: [
    { urlPattern: `${new URL('/api/gyld/selection', viewer).href}*` },
    { urlPattern: new URL('/api/gyld/command', viewer).href },
  ] });
  try {
    await check();
    await waitFor(`Desktop ${desktop} background selection read`, () => held.some(entry => entry.selection));
  } finally {
    releasing = true;
    // Chrome may have already canceled a held request from the previous desktop.
    await Promise.allSettled(held.map(({ requestId }) => resume(requestId)));
    await page.send('Fetch.disable');
    page.observe('Fetch.requestPaused', undefined);
  }
}

async function sharedHandleScope(page, viewer, settings, transport, mainLabel, handleIds, openSecondBrowser) {
  const primary = viewerControls(page, settings);
  const overlay = settings.handles.find(({ mode }) => mode === 'overlay');
  const cow = settings.handles.find(({ mode }) => mode === 'cow');
  const branch = settings.branch;
  return openSecondBrowser(async (secondPage) => {
    const second = viewerControls(secondPage, settings);
    await secondPage.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await secondPage.send('Page.navigate', { url: viewer });
    await second.connect();
    await second.active(1, mainLabel);
    const session = await primary.evaluate("sessionStorage.getItem('gyld.viewer.session')");
    assert.ok(session);
    assert.notEqual(await second.evaluate("sessionStorage.getItem('gyld.viewer.session')"), session);
    await primary.openHandles();
    await primary.click(overlay.label);
    try {
      await primary.active(1, overlay.label);
      await second.active(1, mainLabel);
      await secondPage.send('Page.navigate', { url: new URL(`?session=${session}`, viewer).href });
      await second.connect();
      await second.active(1, overlay.label);
    } catch (error) {
      console.error('Second browser after handle switch', await second.evaluate(`({
        title: document.querySelector('[data-gyld-active-handle]')?.innerText,
        errors: Array.from(document.querySelectorAll('[role="alert"]'), element => element.innerText),
      })`));
      throw error;
    }

    const start = transport.accepted.length;
    await primary.click('New live task');
    await primary.fill('Title', branch.taskTitle);
    await primary.fill('Instructions', branch.instructions);
    await primary.fill('Role', settings.roleId);
    await primary.click('Create task');
    const taskId = await primary.record('Task details', branch.taskTitle, branch.instructions);

    await primary.click('Back to tasks');
    const ancestorTag = `Switch to ${mainLabel}`;
    const tagsFor = title => primary.perform('taskAncestorTags', title);
    assert.deepEqual(await waitFor('Overlay-only task row', () => tagsFor(branch.taskTitle)), []);
    assert.deepEqual(await waitFor('inherited task row', () => tagsFor(settings.editedTaskTitle)), [
      { text: mainLabel, name: ancestorTag },
    ]);
    await primary.click(settings.editedTaskTitle);
    const inheritedId = await primary.record('Task details', settings.editedTaskTitle, settings.editedInstructions);
    await primary.click('Edit task');
    await primary.fill('Instructions', branch.divergentInstructions);
    await primary.click('Save changes');
    assert.equal(await primary.record('Task details', settings.editedTaskTitle, branch.divergentInstructions), inheritedId);
    await primary.click('Back to tasks');
    const markedTag = await waitFor('asterisk on the changed inherited task', async () => {
      const tags = await tagsFor(settings.editedTaskTitle);
      return tags?.some(({ text }) => text === `${mainLabel}*`) && tags;
    });
    assert.deepEqual(markedTag, [{ text: `${mainLabel}*`, name: ancestorTag }]);
    await primary.click(ancestorTag);
    await Promise.all([primary.active(1, mainLabel), second.active(1, mainLabel)]);
    await primary.openHandles();
    await primary.click(overlay.label);
    await Promise.all([primary.active(1, overlay.label), second.active(1, overlay.label)]);

    await primary.click('New live document');
    await primary.fill('Title', branch.documentTitle);
    await primary.fill('Body', branch.body);
    await primary.click('Create document');
    const documentId = await primary.record('Document details', branch.documentTitle, branch.body);

    await second.click('Open live Tasks');
    await second.click('Refresh tasks');
    await second.click(branch.taskTitle);
    assert.equal(await second.record('Task details', branch.taskTitle, branch.instructions), taskId);

    await reloadViewer(page, primary);
    await primary.active(1, overlay.label);
    await primary.click('Open live Documents');
    await primary.click(branch.documentTitle);
    assert.equal(await primary.record('Document details', branch.documentTitle, branch.body), documentId);

    const overlayFrames = transport.accepted.slice(start);
    const taskCreate = overlayFrames.find(({ command }) => command.op === 'task.create' && command.args.title === branch.taskTitle);
    const taskOverride = overlayFrames.find(({ command }) => command.op === 'task.update' && command.args.record_id === inheritedId);
    const documentCreate = overlayFrames.find(({ command }) =>
      command.op === 'document.create' && command.args.title === branch.documentTitle);
    for (const frame of [taskCreate, taskOverride, documentCreate]) {
      assert.equal(frame?.desktopId, 1, 'An Overlay write targeted the wrong desktop');
      assert.equal(frame.command.handle_id, handleIds.overlay, 'An Overlay write targeted the wrong handle');
    }
    assert.ok(overlayFrames.some(({ desktopId, command }) => desktopId === 1 &&
      command.op === 'document.get' && command.handle_id === handleIds.overlay && command.args.record_id === documentId));

    await second.showDesktop(2);
    await second.active(2, mainLabel);
    await second.openHandles();
    await second.click(cow.label);
    await second.active(2, cow.label);
    await primary.active(1, overlay.label);
    await primary.showDesktop(2);
    await primary.active(2, cow.label);
    await primary.click('Open live Tasks');
    await waitFor('COW task list before Main and Overlay writes', () => primary.evaluate(
      "document.body.innerText.includes('This project has no tasks.')",
    ));
    await primary.click('New live document');
    await primary.fill('Title', branch.cowTitle);
    await primary.fill('Body', branch.cowBody);
    await primary.click('Create document');
    const cowDocumentId = await primary.record('Document details', branch.cowTitle, branch.cowBody);
    const cowCreate = transport.accepted.find(({ command }) =>
      command.op === 'document.create' && command.args.title === branch.cowTitle);
    assert.equal(cowCreate?.desktopId, 2);
    assert.equal(cowCreate.command.handle_id, handleIds.cow);

    await primary.click('Open live Tasks');
    const emptyTaskList = () => primary.evaluate("document.body.innerText.includes('This project has no tasks.')");
    await waitFor('warm COW task list', emptyTaskList);
    await withPausedDesktopReads(page, viewer, 1, async () => {
      await primary.showDesktop(1);
      await primary.active(1, overlay.label);
      assert.equal(await primary.record('Document details', branch.documentTitle, branch.body), documentId);
      assert.equal(await primary.perform('record', 'Document details', branch.cowTitle, branch.cowBody), false);
    });
    await primary.click('Open live Documents');
    await waitFor('Overlay document list', () => primary.perform('button', branch.documentTitle));
    assert.equal(await primary.perform('button', branch.cowTitle), false);

    await primary.click('Add desktop');
    await primary.active(5, mainLabel);
    await withPausedDesktopReads(page, viewer, 2, async () => {
      await primary.showDesktop(2);
      await primary.active(2, cow.label);
      await waitFor('warm COW task list while reads are held', emptyTaskList);
      assert.equal(await primary.perform('button', branch.documentTitle), false);
    });
    await primary.showDesktop(1);
    await primary.active(1, overlay.label);

    await second.showDesktop(1);
    await second.active(1, overlay.label);
    await second.openHandles();
    await second.click(mainLabel);
    await Promise.all([primary.active(1, mainLabel), second.active(1, mainLabel)]);
    await primary.click('Open live Tasks');
    await waitFor('Main task list', () => primary.perform('button', settings.editedTaskTitle));
    assert.equal(await primary.perform('button', branch.taskTitle), false);
    await primary.click('Open live Documents');
    await waitFor('Main document list', () => primary.perform('button', settings.editedDocumentTitle));
    assert.equal(await primary.perform('button', branch.documentTitle), false);
    assert.equal(await primary.perform('button', branch.cowTitle), false);

    await primary.showDesktop(2);
    await primary.active(2, cow.label);
    await primary.click('Open live Documents');
    await primary.click(branch.cowTitle);
    assert.equal(await primary.record('Document details', branch.cowTitle, branch.cowBody), cowDocumentId);

    return {
      taskId, documentId, cowDocumentId,
      taskRequestId: taskCreate.command.request_id,
      taskOverrideRequestId: taskOverride.command.request_id,
      documentRequestId: documentCreate.command.request_id,
      cowRequestId: cowCreate.command.request_id,
    };
  });
}

async function createFromHandleMenu(controls, mainLabel, parent, parentId, child) {
  const { active, click, fill, perform } = controls;
  const choose = async (action, keyboard) => {
    await waitFor(`handle node for ${action}`, () => perform('openGraphMenu', 'handle', parentId, keyboard));
    const options = await waitFor('handle context menu', async () => {
      const items = await perform('graphMenuOptions');
      return items.length > 0 && items;
    });
    assert.deepEqual(options, ['Open', 'Create child handle']);
    await waitFor(action, () => perform('graphMenuAction', action));
  };

  await choose('Open', false);
  await active(1, parent.label);
  await click(`Switch to ${mainLabel}`);
  await active(1, mainLabel);

  await choose('Create child handle', true);
  await active(1, parent.label);
  await waitFor('creation form showing the selected parent', () => perform('handleFormParent', parent.label));
  assert.equal(await perform('optionValue', 'Handle type', 'Overlay'), 'overlay');
  assert.equal(await perform('optionValue', 'Handle type', child.modeLabel), child.mode);
  await fill('Handle name', child.label);
  await fill('Handle type', child.mode);
  await click('Create handle');

  const node = await waitFor('graph edge from the selected parent to its new child', async () => {
    const loaded = await perform('handleGraphNode', child.label);
    return loaded?.parent === parentId && loaded;
  });
  assert.equal(node.mode, child.modeLabel);
  assert.equal(node.active, false);
  assert.equal((await perform('handleGraphNode', parent.label))?.active, true);
  await active(1, parent.label);
  return { id: node.id, parentId };
}

async function verifyRequirementsDocument(controls, spec) {
  const { perform, record } = controls;
  const id = await record('Document details', spec.title, spec.description);
  const presentation = await waitFor('explicit requirements from Gyldan', async () => {
    const document = await perform('documentPresentation', spec.title);
    return document?.requirements?.length > 0 && document;
  });
  assert.equal(presentation.hasRequirements, true);
  assert.deepEqual(presentation.requirements, spec.rows);
  return id;
}

async function createRequirementsDocument(controls, settings) {
  const { click, fill, perform, record } = controls;
  const seeded = settings.requirementsDocument;
  const spec = settings.newRequirementsDocument;
  await click('Back to documents');
  await click(seeded.title);
  assert.equal(await verifyRequirementsDocument(controls, seeded), seeded.id);

  await click('New live document');
  await fill('Document type', 'RequirementsDocument');
  await fill('Title', spec.title);
  await fill('Description', spec.description);
  for (const [offset, row] of spec.rows.entries()) {
    const index = offset + 1;
    if (index > 1) {
      await click('Add requirement');
    }
    for (const [label, value] of [
      ['Statement', row.statement], ['Acceptance criteria', row.acceptance_criteria], ['Priority', row.priority],
    ]) {
      await waitFor(`requirement ${index} ${label}`, () => perform('fillRequirement', index, label, value));
    }
  }
  await click('Create document');
  const id = await verifyRequirementsDocument(controls, spec);

  await click('Back to documents');
  await click(settings.editedDocumentTitle);
  await record('Document details', settings.editedDocumentTitle, settings.editedBody);
  assert.deepEqual(await perform('documentPresentation', settings.editedDocumentTitle), {
    body: settings.editedBody,
    hasRequirements: false,
  });
  return { id, title: spec.title };
}

async function verifyConceptCamera(page, controls) {
  const { click, perform } = controls;
  const camera = () => perform('graphCamera');
  await click('Fit graph');
  const fitted = await waitFor('concept graph camera', camera);
  await click('Zoom in');
  const enlarged = await waitFor('graph zoom increases canvas width', async () => {
    const state = await camera();
    return state?.width > fitted.width + 1 && state;
  });
  await click('Zoom in');
  const larger = await waitFor('second graph zoom increases canvas width', async () => {
    const state = await camera();
    return state?.width > enlarged.width + 1 && state;
  });
  await click('Zoom out');
  const beforePan = await waitFor('graph zoom out shrinks canvas width', async () => {
    const state = await camera();
    return state?.width < larger.width - 1 && state;
  });
  const { x, y, dx, dy } = await waitFor('unobstructed graph background', () => perform('graphPanGesture'));
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y });
  await waitFor('graph captures the pan gesture', async () => (await camera())?.panning);
  for (const step of [0.4, 0.7, 1]) {
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', button: 'left', buttons: 1, x: x + step * dx, y: y + step * dy,
    });
  }
  await page.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: x + dx, y: y + dy,
  });
  await waitFor('pointer drag pans the concept graph', async () => {
    const state = await camera();
    return state && !state.panning && ['left', 'top', 'x', 'y'].some(key => Math.abs(state[key] - beforePan[key]) > 5);
  });
  await click('Fit graph');
  await waitFor('fit graph restores the overview scale', async () => {
    const state = await camera();
    return state && Math.abs(state.width - fitted.width) < 2;
  });
}

async function verifyConceptExplorer(page, controls, expectedCount, transport) {
  const { click, perform } = controls;
  const start = transport.accepted.length;
  await click('+ Concepts');
  const list = await waitFor('complete first Concepts page', async () => {
    const result = await perform('conceptList');
    return result?.count === expectedCount && result;
  });
  assert.match(list.parent, /\bInherits Artifact\b/);
  const pages = transport.accepted.slice(start).filter(({ command }) =>
    command.op === 'workspace.list' && command.args.view === 'concepts');
  assert.ok(pages.length > 0 && pages.every(({ command }) => command.args.after === undefined));
  await click('Graph view');
  const graph = await waitFor('concept inheritance and reference graph', async () => {
    const result = await perform('conceptGraph');
    return result?.nodes.Document && result.nodes.Artifact && result.nodes.Requirement && result;
  });
  assert.equal(graph.tab, list.tab);
  const documentParent = ({ kind, source, target }) =>
    kind === 'inheritance' && source === graph.nodes.Document && target === graph.nodes.Artifact;
  const requirementSource = ({ kind, source, target, property }) =>
    kind === 'reference' && source === graph.nodes.Requirement && target === graph.nodes.Artifact && property === 'source';
  assert.ok(graph.edges.some(documentParent));
  assert.ok(graph.edges.some(requirementSource));

  const center = graph.nodes.Artifact;
  const related = new Set([center]);
  for (const { source, target } of graph.edges) {
    if (source === center || target === center) {
      related.add(source);
      related.add(target);
    }
  }
  assert.ok(related.size < Object.keys(graph.nodes).length);
  await waitFor('select Artifact in the graph', () => perform('selectGraphConcept', center));
  const focused = await waitFor('Artifact and its direct relationships', async () => {
    const result = await perform('conceptGraph');
    return result?.active === center && Object.keys(result.nodes).length === related.size && result;
  });
  assert.deepEqual(new Set(Object.values(focused.nodes)), related);
  assert.ok(focused.edges.some(documentParent));
  assert.ok(focused.edges.some(requirementSource));
  const relativePositions = positions => ['Document', 'Requirement'].map(label =>
    positions[label].map((value, axis) => value - positions.Artifact[axis]));
  assert.notDeepEqual(relativePositions(focused.positions), relativePositions(graph.positions));

  await click('Show all concepts');
  const overview = await waitFor('full concept graph restored', async () => {
    const result = await perform('conceptGraph');
    return result && !result.active && Object.keys(result.nodes).length === expectedCount && result;
  });
  assert.equal(overview.tab, list.tab);
  assert.deepEqual(overview.nodes, graph.nodes);
  await verifyConceptCamera(page, controls);
  await click('List view');
  const restored = await waitFor('Concepts list restored', async () => {
    const result = await perform('conceptList');
    return result?.count === expectedCount && result;
  });
  assert.equal(restored.tab, list.tab);
  await click('Close Concepts');
}

async function smoke(page, viewer, settings, openSecondBrowser) {
  const controls = viewerControls(page, settings);
  const { evaluate, perform, click, fill, record, connect, active } = controls;

  try {
    const transport = watchTransport(page);
    await page.send('Network.enable', { maxPostDataSize: 16_384 });
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await page.send('Page.navigate', { url: viewer });
    if (settings.unconfigured) {
      await waitFor('unconfigured gateway', () => evaluate("document.body.innerText.includes('No Gyldan project is configured.')"));
      assert.equal(await evaluate('document.querySelector("[data-gryth-desktop]") === null'), true);
      console.log(JSON.stringify({ unconfigured: true }));
      return;
    }
    await connect();

    const textAppears = text => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`);
    const mountedHandle = () => evaluate(`document.querySelector('[aria-label="Mounted handle"] h2')?.textContent`);
    const childHandle = ({ label, modeLabel }) => evaluate(`(() => {
      const entries = document.querySelectorAll('[aria-label="Project handles"] li');
      const child = [...entries].find(entry => entry.querySelector('button, strong')?.textContent === ${JSON.stringify(label)});
      const hasMode = child && [...child.querySelectorAll('span')].some(span => span.textContent === ${JSON.stringify(modeLabel)});
      return hasMode ? child.querySelector('code')?.textContent : false;
    })()`);
    await waitFor('mounted project title', () => evaluate(
      `document.querySelector('.gyld-connection-source')?.innerText.includes(${JSON.stringify(settings.projectTitle)})`,
    ));
    assert.equal(await textAppears('Transport label'), false);
    assert.equal(await textAppears('Toy 747'), false);
    await waitFor('live release requirement', () => textAppears(settings.requirementTitle));
    const parentLabel = await waitFor('mounted handle', mountedHandle);
    await waitFor('Main in the handle list', () => evaluate(
      `document.querySelector('[aria-label="Project handles"] li strong')?.textContent === ${JSON.stringify(parentLabel)}`,
    ));
    const handleIds = {};
    for (const handle of settings.handles) {
      await click('New handle');
      await fill('Handle name', handle.label);
      await fill('Handle type', handle.mode);
      await click('Create handle');
      handleIds[handle.mode] = await waitFor(`saved ${handle.modeLabel} handle`, () => childHandle(handle));
    }
    assert.equal(await mountedHandle(), parentLabel, 'Creating a child handle changed the mounted handle');
    await click('+ Handle Explorer');
    await waitFor('handle graph with both parent links', () => evaluate(`(() => {
      const graph = document.querySelector('[aria-label="Project handle graph"]');
      if (!graph || graph.closest('section[data-gryth-window]')?.querySelector('.gwin-titlebar .gwin-id')?.textContent !== 'navigation' ||
          graph.querySelectorAll('.gyld-handle-graph-links path').length !== 2) {
        return false;
      }
      return graph.querySelector('button[aria-current="true"]')?.getAttribute('aria-label') === ${JSON.stringify(parentLabel)} &&
        ${JSON.stringify(settings.handles)}.every(({ label, modeLabel }) =>
          [...graph.querySelectorAll('button')].some(node => node.getAttribute('aria-label') === 'Switch to ' + label &&
            node.innerText.includes(modeLabel) && node.getAttribute('aria-description').includes('Parent ' + ${JSON.stringify(parentLabel)}))) &&
        !/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(graph.innerText);
    })()`));
    const explorerChild = settings.handles.find(({ mode }) => mode === 'overlay');
    const nested = await createFromHandleMenu(controls, parentLabel, explorerChild, handleIds.overlay, settings.nestedHandle);
    await click(`Switch to ${parentLabel}`);
    await active(1, parentLabel);
    await click('Close Handle Explorer');
    await click('+ Folders');
    await click(settings.folderTitle);
    await waitFor('filed live session', () => textAppears(settings.sessionTitle));
    await click('Close Folders');
    await click('+ Sessions');
    await waitFor('live session list', () => textAppears(settings.sessionTitle));
    await verifyConceptExplorer(page, controls, settings.conceptCount, transport);

    const paneAppearance = () => evaluate(`(() => {
        const pane = document.querySelector('.gyld-view');
        if (!pane) {
          return null;
        }
        const style = getComputedStyle(pane);
        return { scheme: style.colorScheme, foreground: style.color,
          background: style.backgroundColor, fontSize: parseFloat(style.fontSize) };
      })()`);
    const initialAppearance = await waitFor('live pane styling', paneAppearance);
    await click('+ Settings');
    await waitFor('the Graphite Dark theme control', () => evaluate(`(() => {
        const theme = [...document.querySelectorAll('.settings-facet .theme-card')]
          .find(button => button.textContent.includes('Graphite Dark'));
        if (!theme) {
          return false;
        }
        theme.click();
        return true;
      })()`));
    const darkAppearance = await waitFor('dark theme on the viewer pane', async () => {
      const appearance = await paneAppearance();
      return appearance?.scheme === 'dark' && appearance;
    });
    assert.notEqual(darkAppearance.foreground, initialAppearance.foreground);
    assert.notEqual(darkAppearance.background, initialAppearance.background);
    await evaluate(`[...document.querySelectorAll('.settings-facet .settings-row')]
        .find(row => row.firstElementChild?.textContent === 'Font scale')
        ?.querySelector('button:last-of-type')?.click()`);
    await waitFor('font scale on the viewer pane', async () =>
      (await paneAppearance())?.fontSize > darkAppearance.fontSize);

    await click('+ Tasks');
    await waitFor('empty project task list', () => evaluate("document.body.innerText.includes('This project has no tasks.')"));

    await click('New live task');
    await fill('Title', settings.taskTitle);
    await fill('Instructions', settings.instructions);
    await fill('Role', settings.roleId);
    await click('Create task');
    const taskId = await record('Task details', settings.taskTitle, settings.instructions);
    await click('Back to tasks');
    await click(settings.taskTitle);
    assert.equal(await record('Task details', settings.taskTitle, settings.instructions), taskId);
    await click('Edit task');
    assert.equal(await perform('value', 'Title'), settings.taskTitle);
    assert.equal(await perform('value', 'Instructions'), settings.instructions);
    await fill('Title', settings.editedTaskTitle);
    await fill('Instructions', settings.editedInstructions);
    await click('Save changes');
    assert.equal(await record('Task details', settings.editedTaskTitle, settings.editedInstructions), taskId);

    await click('New live document');
    assert.equal(await waitFor('default document type', () => perform('value', 'Document type')), 'Document');
    await fill('Title', settings.documentTitle);
    await fill('Body', settings.body);
    await fill('Description (optional)', settings.description);
    await click('Add section');
    await click('Add diagram');
    await fill('Diagram source', 'digraph Plan { Draft -> Review }');
    const diagramLoaded = (container) => evaluate(`(() => {
      const image = document.querySelector(${JSON.stringify(`${container} img.gyld-graphviz-preview`)});
      return image?.complete && image.naturalWidth > 0;
    })()`);
    await waitFor('Graphviz preview in the editor', () => diagramLoaded('.gyld-record-form'));
    await click('Create document');
    const documentId = await record('Document details', settings.documentTitle, settings.body);
    await waitFor('Graphviz diagram in the saved document', () => diagramLoaded('[aria-label="Document sections"]'));
    await click('Edit document');
    assert.equal(await perform('value', 'Title'), settings.documentTitle);
    assert.equal(await perform('value', 'Body'), settings.body);
    assert.equal(await perform('value', 'Description (optional)'), settings.description);
    await fill('Title', settings.editedDocumentTitle);
    await fill('Body', settings.editedBody);
    await fill('Description (optional)', '');
    await click('Save changes');
    assert.equal(await record('Document details', settings.editedDocumentTitle, settings.editedBody), documentId);
    const requirements = await createRequirementsDocument(controls, settings);
    if (settings.screenshot) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(settings.screenshot, Buffer.from(data, 'base64'), { flag: 'wx' });
    }
    const filing = await fileRecords(controls, settings, transport, taskId, documentId);
    const folderGraph = await exploreFolders(controls, settings, filing, transport, requirements);

    const { commands, streamId } = await transport.verify(0, [
      'workspace.get', 'workspace.list', 'handle.list', 'handle.create', 'task.list', 'task.create', 'task.get',
      'task.update', 'document.create', 'document.get', 'document.update', 'folder.create', 'folder.move', 'folder.remove',
      'document.requirements',
    ]);
    const requirementReads = commands.filter(({ command }) => command.op === 'document.requirements');
    assert.ok(requirementReads.every(({ command, desktopId }) => command.handle_id === undefined && desktopId === 1));
    assert.deepEqual(new Set(requirementReads.map(({ command }) => command.args.record_id)),
      new Set([settings.requirementsDocument.id, requirements.id]));
    assert.equal(transport.streams.length, 1, 'Expected one browser GET stream before reload');
    const createsByRequest = new Map();
    for (const { command, desktopId, selectionRevision } of commands.filter(({ command }) => command.op === 'handle.create')) {
      const attempt = { command, desktopId, selectionRevision };
      const previous = createsByRequest.get(command.request_id);
      if (previous) {
        assert.deepEqual(attempt, previous, 'A busy retry must keep the original command and scope');
      } else {
        createsByRequest.set(command.request_id, attempt);
      }
    }
    const handleCreates = [...createsByRequest.values()].map(({ command }) => command);
    const rootCreates = handleCreates.filter(command => command.handle_id === undefined);
    assert.deepEqual(rootCreates.map(({ args }) => args), settings.handles.map(({ label, mode }) => ({ label, mode })));
    assert.equal(handleCreates.length, rootCreates.length + 1);
    const nestedCreate = handleCreates.find(({ handle_id }) => handle_id !== undefined);
    assert.equal(nestedCreate.handle_id, nested.parentId);
    assert.deepEqual(nestedCreate.args, { label: settings.nestedHandle.label, mode: settings.nestedHandle.mode });
    const handleRequests = Object.fromEntries(rootCreates.map(command => [command.args.mode, command.request_id]));
    const taskRequestId = commands.find((frame) => frame.command.op === 'task.create').command.request_id;
    const createDocument = title => commands.find(({ command }) =>
      command.op === 'document.create' && command.args.title === title)?.command;
    const plainCreate = createDocument(settings.documentTitle);
    const requirementsCreate = createDocument(requirements.title);
    assert.ok(plainCreate);
    assert.equal(plainCreate.args.concept, undefined);
    assert.equal(requirementsCreate?.args.concept, 'RequirementsDocument');
    assert.equal(requirementsCreate.args.description, settings.newRequirementsDocument.description);
    assert.deepEqual(requirementsCreate.args.requirements, settings.newRequirementsDocument.rows.map(({ status, ...row }) => row));
    const documentRequestId = plainCreate.request_id;
    const taskUpdate = commands.find((frame) => frame.command.op === 'task.update').command;
    const documentUpdate = commands.find((frame) => frame.command.op === 'document.update').command;
    assert.equal(taskUpdate.args.record_id, taskId);
    assert.equal(documentUpdate.args.record_id, documentId);
    assert.match(taskUpdate.args.expected_revision, /^\d+:\d+$/);
    assert.match(documentUpdate.args.expected_revision, /^\d+$/);
    const headers = settings.localAccess ? {} : { Authorization: `Bearer ${settings.token}` };
    const mount = await evaluate(
      `fetch('/api/gyld/config', { headers: ${JSON.stringify(headers)} }).then(response => response.json())`,
    );
    assert.ok(mount.mountId, 'The gateway did not identify its mount');
    if (settings.localAccess) {
      assert.equal(mount.requiresToken, false);
    }
    const pending = JSON.stringify(`gyld.pending.${mount.mountId}.document`);
    const savedRequest = JSON.stringify(JSON.stringify([documentUpdate.request_id]));
    // Reproduce the stored retry state of a save whose completion was interrupted.
    await evaluate(`sessionStorage.setItem(${pending}, ${savedRequest})`);
    if (settings.localAccess) {
      // Simulate a tab that held a token before the server switched access modes.
      await evaluate("sessionStorage.setItem('gyld.viewer.access-token', 'old-test-token')");
    }
    const beforeReload = transport.accepted.length;
    await reloadViewer(page, { evaluate, connect });

    await click('+ Handles');
    for (const handle of settings.handles) {
      assert.equal(await waitFor(`reloaded ${handle.modeLabel} handle`, () => childHandle(handle)), handleIds[handle.mode]);
    }
    assert.equal(await waitFor('reloaded nested handle', () => childHandle(settings.nestedHandle)), nested.id);
    assert.equal(await mountedHandle(), parentLabel);
    await click('Open live Tasks');
    await click(settings.editedTaskTitle);
    if (await record('Task details', settings.editedTaskTitle, settings.editedInstructions) !== taskId) {
      throw new Error('Reloaded task has a different ID');
    }
    await click('Open live Documents');
    await click(settings.editedDocumentTitle);
    if (await record('Document details', settings.editedDocumentTitle, settings.editedBody) !== documentId) {
      throw new Error('Reloaded document has a different ID');
    }
    await click('Back to documents');
    await click('Check save status');
    if (await record('Document details', settings.editedDocumentTitle, settings.editedBody) !== documentId) {
      throw new Error('Save status did not reopen the original document');
    }
    const pendingSaves = await evaluate(`JSON.parse(sessionStorage.getItem(${pending}) ?? '[]')`);
    assert.ok(!pendingSaves.includes(documentUpdate.request_id), 'Recovered update remained pending');
    await click('Back to documents');
    await click(requirements.title);
    assert.equal(await verifyRequirementsDocument(controls, settings.newRequirementsDocument), requirements.id);
    await verifyReopenedFolders(controls, settings, taskId, documentId, requirements.id);

    const reopened = await transport.verify(beforeReload, ['handle.list', 'task.list', 'task.get', 'document.get', 'command.status']);
    assert.equal(transport.streams.length, 2, 'Expected one new browser GET stream after reload');
    assert.notEqual(reopened.streamId, streamId, 'Reload reused a closed stream');
    const branch = await sharedHandleScope(page, viewer, settings, transport, parentLabel, handleIds, openSecondBrowser);
    if (settings.localAccess) {
      assert.ok(transport.credentials.length > 0);
      assert.ok(transport.credentials.every(value => !value), 'Local access sent an Authorization header');
    }
    console.log(JSON.stringify({
      handleIds, handleRequests, nested: { ...nested, requestId: nestedCreate.request_id },
      taskId, documentId, taskRequestId, documentRequestId,
      requirements: { id: requirements.id, requestId: requirementsCreate.request_id },
      taskUpdateId: taskUpdate.request_id, documentUpdateId: documentUpdate.request_id,
      filing: { ...filing, graph: folderGraph }, branch,
    }));
  } catch (error) {
    console.error(await evaluate('document.body?.innerText').catch(() => ''));
    throw error;
  }
}

if (import.meta.main) {
  const [chrome, viewer, scratch] = process.argv.slice(2);
  const input = await Array.fromAsync(process.stdin);
  const settings = JSON.parse(Buffer.concat(input).toString('utf8'));
  const openSecondBrowser = (exercise) => withChrome(chrome, `${scratch}-second-`, exercise);
  await withChrome(chrome, scratch, (page) => smoke(page, viewer, settings, openSecondBrowser));
}
