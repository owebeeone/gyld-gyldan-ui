import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { withChrome, waitFor } from './test-live-viewer.mjs';

const chrome = process.argv[2] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const directory = await mkdtemp(join(tmpdir(), 'gyld-folder-results-'));
const connection = `
export const LIVE_HANDLE_ID = 'test-handle';
export class GyldCommandError extends Error {}
const mount = { mountId: 'test-mount' };
const context = { mount, selectHandle: async id => { window.__selectedHandle = id; }, activeHandleId: LIVE_HANDLE_ID, cacheRevision: 1, cacheAuthority: 'test', selectingHandle: false,
  invoke: async request => {
    if (request.op === 'workspace.get') {
      return { project: { id: 'project', title: 'Test project' }, handle: { id: LIVE_HANDLE_ID, label: 'Test handle' }, read_only: true };
    }
    if (request.op === 'handle.list') {
      return { handles: [
        { id: 'main', label: 'main', mode: 'ancestor' },
        { id: 'test-handle', label: 'Mounted project', mode: 'mounted', parent_id: 'main' },
        ...Array.from({ length: 4 }, (_, i) => ({ id: 'child-' + i, label: 'Child handle ' + i, mode: 'overlay', parent_id: 'test-handle' }))
      ] };
    }
    if (request.op !== 'workspace.list') { throw new Error('Unexpected request: ' + request.op); }
    if (!request.args.folder_id) {
      return { items: [{ id: 'folder', title: 'Project folder', parent_ids: [], folder_counts: [
        { label: 'Designs', count: 1 }, { label: 'Plans', count: 1 }, { label: 'Requirements', count: 1 }
      ] }], next_after: null };
    }
    if (!request.args.after) {
      return { items: [{ id: 'plan', title: 'Project plan', kind: 'document', concept: 'PlanDocument' }],
        folder_title: 'Project folder', next_after: 'second' };
    }
    return { items: [
      { id: 'design', title: 'Project design', kind: 'document', concept: 'Design',
        present_in: [{ id: 'main', label: 'Main project', mounted: true }, { id: 'test-handle', label: 'Test handle', mounted: false }],
        differs_from_parent: false },
      { id: 'requirements', title: 'Project requirements', kind: 'document', concept: 'RequirementsDocument' }
    ], folder_title: 'Project folder', next_after: null };
  }
};
export function useGyldConnection() { return context; }
`;
const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { GripProvider } from '@owebeeone/grip-react';
import { Desktop, DESKTOP_WINDOWS, registerDesktopTaps } from '@grythjs/desktop';
import { grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { WorkspaceMetadataProvider } from '/src/workspace-views';
import '/src/plugins/folder-explorer';
import '/src/plugins/folder-results';
import '/src/plugins/folders';
import '/src/plugins/handle-explorer';
import '/src/plugins/handles';
import '/src/viewer.css';
grok.registerTap(PluginRegistryTap);
registerSettingsTaps(grok);
registerDesktopTaps(grok, { entry: 'folder-results-test', locked: true,
  foundation: { layout: { id: 'root', size: 100, direction: 'row', children: [
    { id: 'navigation', size: 45 }, { id: 'detail', size: 55 }
  ] }, designate: {}, fallback: 'detail' }, tools: [{ toolId: new URL(location.href).searchParams.get('handles') === 'list' ? 'gyld.handles'
    : new URL(location.href).searchParams.has('handles') ? 'gyld.handle-explorer' : 'gyld.folder-explorer' }] });
window.__folderResultsWindows = () => grok.mainPresentationContext.getOrCreateConsumer(DESKTOP_WINDOWS).get();
createRoot(document.getElementById('root')).render(<GripProvider grok={grok} context={main}>
  <WorkspaceMetadataProvider><Desktop /></WorkspaceMetadataProvider>
</GripProvider>);
`;

const server = await createServer({
  configLoader: 'native', cacheDir: join(directory, 'vite'),
  optimizeDeps: { entries: [], noDiscovery: true,
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'folder-results-fixture', enforce: 'pre',
    resolveId(id) {
      if (id === './live-connection' || id === '../live-connection') {
        return '\0folder-results-connection';
      }
      if (id === '/__folder-results-test.tsx') {
        return id;
      }
    },
    load(id) {
      if (id === '\0folder-results-connection') {
        return connection;
      }
      if (id === '/__folder-results-test.tsx') {
        return fixture;
      }
    },
    configureServer(app) {
      app.middlewares.use(async (request, response, next) => {
        if (request.url?.split('?')[0] !== '/__folder-results-test') {
          next();
          return;
        }
        response.setHeader('Content-Type', 'text/html');
        response.end(await app.transformIndexHtml('/__folder-results-test',
          '<!doctype html><html><head><link rel="icon" href="data:,"></head><body style="margin:0"><div id="root" style="height:100vh"></div>'
          + '<script type="module" src="/__folder-results-test.tsx"></script></body></html>'));
      });
    },
  }],
});

try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__folder-results-test`;
  await withChrome(chrome, join(directory, 'chrome-'), async page => {
    const errors = [];
    page.observe('Runtime.exceptionThrown', event => errors.push(
      event.exceptionDetails.exception?.description ?? event.exceptionDetails.text));
    page.observe('Log.entryAdded', event => {
      if (event.entry.level === 'error') {
        errors.push(event.entry.text);
      }
    });
    await page.send('Runtime.enable');
    await page.send('Log.enable');
    const evaluate = async expression => {
      const reply = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (reply.exceptionDetails) {
        throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      }
      return reply.result.value;
    };
    const click = label => evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(b => !b.disabled && b.getAttribute('aria-label') === ${JSON.stringify(label)});
      button?.click(); return !!button;
    })()`);
    const results = () => evaluate(`(() => {
      const frames = [...document.querySelectorAll('.gwin[aria-label="Folder Results"]')];
      return { frames: frames.length, titles: frames.flatMap(f => [...f.querySelectorAll('.gyld-list .gyld-link')].map(n => n.textContent)),
        tabs: window.__folderResultsWindows().flatMap(w => w.tabs).filter(t => t.facet === 'gyld.folder-results').length };
    })()`);
    const load = async height => {
      await evaluate('(() => { try { localStorage.clear(); sessionStorage.clear(); } catch {} })()');
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1400, height, deviceScaleFactor: 1, mobile: false });
      await page.send('Page.navigate', { url });
      try {
        await waitFor('folder counts', () => evaluate('!!document.querySelector("[data-folder-content-count]")'), 12_000);
      } catch (error) {
        console.error(errors, await evaluate('document.body.innerText'));
        throw error;
      }
    };

    await load(1000);
    await click('Open Designs in Project folder');
    const split = await waitFor('later-page design result', async () => {
      const state = await results();
      return state.titles.includes('Project design') && state;
    });
    assert.deepEqual(split.titles, ['Project design']);
    assert.equal(await evaluate(`(() => {
      const row = document.querySelector('.gwin[aria-label="Folder Results"] .gyld-row');
      return row?.textContent.includes('From Main project') && !row.textContent.includes('Visible in:');
    })()`), true, 'Inherited record names show concise source labels');
    assert.equal(await evaluate(`document.querySelectorAll('.gwin[aria-label="Folders"]').length`), 0,
      'A type click must not trigger folder navigation');
    assert.equal(await evaluate(`(() => {
      const explorer = document.querySelector('.gwin[aria-label="Folder Explorer"]').getBoundingClientRect();
      const result = document.querySelector('.gwin[aria-label="Folder Results"]').getBoundingClientRect();
      return result.top >= explorer.bottom - 2 && Math.abs(result.left - explorer.left) < 2;
    })()`), true, 'Tall unused pane must split below the explorer');
    await click('Open Plans in Project folder');
    await waitFor('plan result in existing split', async () => (await results()).titles.includes('Project plan'));
    assert.equal((await results()).frames, 1, 'An already split explorer adds a result tab');
    assert.equal((await results()).tabs, 2);
    await click('Open Plans in Project folder');
    assert.equal((await results()).tabs, 2, 'Repeated type clicks reveal the same result');
    await click('Project folder');
    await waitFor('ordinary folder navigation', () => evaluate(`!!document.querySelector('.gwin[aria-label="Folders"]')`));

    await load(500);
    await click('Open Requirements in Project folder');
    await waitFor('small-pane requirements', async () => (await results()).titles.includes('Project requirements'));
    assert.equal(await evaluate('document.querySelectorAll(".gwin:not(.foundation)").length'), 1,
      'A small pane should tab results with the explorer');

    await load(1000);
    await evaluate(`(() => {
      const r = document.querySelector('.gyld-folder-explorer-host').getBoundingClientRect();
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;z-index:99999;background:gray;pointer-events:auto;'
        + 'left:' + (r.left + 2) + 'px;top:' + (r.bottom - 50) + 'px;width:' + (r.width - 4) + 'px;height:48px';
      document.body.append(overlay);
    })()`);
    await click('Open Designs in Project folder');
    await waitFor('occluded-pane design', async () => (await results()).titles.includes('Project design'));
    assert.equal(await evaluate('document.querySelectorAll(".gwin:not(.foundation)").length'), 1,
      'An occluded pane should tab, not split');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1000, deviceScaleFactor: 1, mobile: false });
    await evaluate('localStorage.clear(); sessionStorage.clear()');
    await page.send('Page.navigate', { url: url + '?handles' });
    const graphState = () => evaluate(`(() => {
      const graph = document.querySelector('[aria-label="Project handle graph"]');
      if (!graph) { return null; }
      const r = graph.getBoundingClientRect();
      const cards = [...graph.querySelectorAll('[data-handle-id]')].map(n => {
        const c = n.getBoundingClientRect();
        return { x: c.left, y: c.top, right: c.right, bottom: c.bottom };
      });
      return { width: r.width, height: r.height, left: r.left, right: r.right,
        overflow: graph.scrollWidth > graph.clientWidth + 1, cards };
    })()`);
    const narrow = await waitFor('responsive narrow handle graph', async () => {
      const state = await graphState();
      return state?.cards.length === 6 && !state.overflow && state.cards.every(c => c.x >= state.left && c.right <= state.right) && state;
    });
    assert.equal(await evaluate(`(() => {
      const main = document.querySelector('[data-handle-id="main"]');
      return main && !main.disabled && main.getAttribute('aria-haspopup') === 'menu'
        && main.textContent.includes('Ontology handle')
        && !!document.querySelector('path[data-parent-id="main"][data-child-id="test-handle"]');
    })()`), true, 'Main is a selectable ontology handle linked to its project');
    assert.equal(await evaluate(`(() => {
      const graph=document.querySelector('[aria-label="Project handle graph"]');
      const pairs=[...graph.querySelectorAll('path[data-parent-id]')]
        .map(path=>[path.dataset.parentId,path.dataset.childId]);
      const expected=[['main','test-handle'],...[0,1,2,3].map(i=>['test-handle','child-'+i])];
      const main=graph.querySelector('[data-handle-id="main"]').getBoundingClientRect();
      const project=graph.querySelector('[data-handle-id="test-handle"]').getBoundingClientRect();
      const children=[...graph.querySelectorAll('[data-handle-id^="child-"]')];
      return pairs.length===expected.length && expected.every(([p,c])=>pairs.some(([a,b])=>a===p&&b===c))
        && main.bottom<=project.top
        && children.every(child=>project.bottom<=child.getBoundingClientRect().top
          && child.textContent.includes('Parent: Mounted project'));
    })()`), true, 'Main has only the project child; every work handle is visibly under that project');
    await evaluate(`document.querySelector('[data-handle-id="main"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:300}))`);
    await waitFor('main context menu',()=>evaluate(`!!document.querySelector('[role="menu"]')`));
    assert.equal(await evaluate(`(() => {
      const button=[...document.querySelectorAll('[role="menuitem"]')].find(n=>n.textContent==='Open');
      if (!button) { return false; } button.click(); return true;
    })()`),true);
    await waitFor('open main handle',()=>evaluate(`window.__selectedHandle==='main'`));
    assert.ok(narrow.height > narrow.width, 'Tall pane uses vertical space');
    assert.equal(new Set(narrow.cards.map(c => Math.round(c.x))).size, 1);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 2400, height: 650, deviceScaleFactor: 1, mobile: false });
    const wide = await waitFor('responsive wide handle graph', async () => {
      const state = await graphState();
      return state && state.width > narrow.width * 1.5 && !state.overflow
        && new Set(state.cards.map(c => Math.round(c.x))).size > 1
        && state.cards.every((a, i) => state.cards.slice(i + 1).every(b =>
          a.right <= b.x + 1 || b.right <= a.x + 1 || a.bottom <= b.y + 1 || b.bottom <= a.y + 1)) && state;
    });
    for (const card of wide.cards) {
      for (const other of wide.cards) {
        if (card !== other) {
          assert.ok(card.right <= other.x + 1 || other.right <= card.x + 1
            || card.bottom <= other.y + 1 || other.bottom <= card.y + 1, 'Handle cards remain separate');
        }
      }
    }
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 1000, deviceScaleFactor: 1, mobile: false });
    await waitFor('narrow graph after resize', async () => {
      const state = await graphState();
      return state && state.width < wide.width / 1.5 && !state.overflow
        && new Set(state.cards.map(c => Math.round(c.x))).size === 1;
    });
    const screenshot = await page.send('Page.captureScreenshot', { format: 'png' });
    await writeFile('/tmp/gyld-handle-layout-after.png', Buffer.from(screenshot.data, 'base64'));
    await evaluate('localStorage.clear(); sessionStorage.clear()');
    await page.send('Page.navigate', { url: url + '?handles=list' });
    await waitFor('main in handle list', () => evaluate(`(() => {
      const rows = [...document.querySelectorAll('[aria-label="Project handles"] li')];
      return rows.some(row => row.querySelector('button')?.textContent === 'main'
        && row.textContent.includes('Ontology handle') && !row.querySelector('button').disabled);
    })()`));
    assert.deepEqual(errors, []);
    console.log('Folder results browser checks passed: filtering, split, tabs, reuse, ordinary folder clicks, occlusion, record handle labels and responsive force-based handles.');
  });
} finally {
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
