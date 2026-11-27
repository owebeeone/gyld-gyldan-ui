import { Desktop, DESKTOP_WINDOWS_TAP, moveTab, registerDesktopTaps, tabContextsOn } from '@grythjs/desktop';
import { DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, DESKTOP_TAB_LINKS, grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { createAtomValueTap, GripProvider } from '@owebeeone/grip-react';
import { createRoot } from 'react-dom/client';
import { CATALOG, CATALOG_HANDLE_SCOPE, CONNECTION_STATUS, type Catalog } from '../src/catalog-connection';
import { catalogReadTaps } from '../src/catalog-reads';
import { openIndexedViewer } from '../src/indexed-viewer';
import { registerCleanActivity } from '../src/plugins/clean-activity';
import { registerCleanConcepts } from '../src/plugins/clean-concepts';
import { registerCleanRelease } from '../src/plugins/clean-release';
import { registerCleanSessions } from '../src/plugins/clean-sessions';
import { TOOL } from '../src/tool-links';
import '../src/viewer.css';

const storage = await openIndexedViewer('read-plugins-browser-test');
const calls: unknown[] = [];
const mount = { mountId: 'fixture-catalog', label: 'Fixture catalog', roles: [], conceptsWatch: true };
const conceptRows = [
  { id: 'design', title: 'Design', parent_ids: ['document'], references: [{ property: 'traces', target_id: 'requirement' }] },
  { id: 'document', title: 'Document' },
  { id: 'requirement', title: 'Requirement' },
];
let streamNumber = 0;
function testCatalog(key: string, label: string, conceptsWatch = true): Catalog {
  return {
    key, mount: { ...mount, conceptsWatch }, handle: key,
    async invoke<T>(request) {
      calls.push([key, request]);
      if (request.op === 'workspace.get') return { project: { title: 'Proof project' }, handle: { label }, read_only: false } as T;
      switch (request.args.view) {
        case 'sessions': return (request.args.after
          ? { items: [{ id: 'second', title: 'Second session', task_id: 'task-b' }], next_after: null }
          : { items: [{ id: 'first', title: 'First session', description: 'Started locally', status: 'open' }], next_after: 'cursor' }) as T;
        case 'activity': return { items: [{ id: 'output', title: 'Build results', task_id: 'task-a', document_id: 'doc-a' }] } as T;
        case 'release': return { items: [{ id: 'check', title: 'Validate results', status: 'verified' }] } as T;
        case 'concepts': return { items: [{ id: 'fallback', title: 'Fallback concept' }] } as T;
        default: throw new Error(`Unexpected test catalog request ${JSON.stringify(request)}`);
      }
    },
    async *watch(view, signal) {
      if (view !== 'concepts') throw new Error('Expected the separate native Concepts stream');
      const version = String(++streamNumber);
      calls.push([key, 'concepts opened']);
      try {
        yield { type: 'snapshot', version, items: key === 'two' ? [{ id: 'other', title: 'Other concept' }] : conceptRows };
        if (key === 'one') {
          const next = `${version}-next`;
          yield { type: 'delta', fromVersion: version, version: next, items: [{ id: 'model', title: 'Model' }], removed: [] };
          yield { type: 'provenance', version: next, items: [{ id: 'design', present_in: [
            { id: 'parent', label: 'Reference handle', mounted: false }, { id: 'current', label: 'Development', mounted: true },
          ] }] };
        }
        await new Promise<void>(resolve => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
      } finally {
        calls.push([key, 'concepts closed']);
      }
    },
  };
}

grok.registerTap(PluginRegistryTap);
registerSettingsTaps(grok);
const initialScope = sessionStorage.getItem('test-handle') ?? 'one';
const initialCatalog = initialScope === 'fallback' ? testCatalog('fallback', 'Fallback', false) : testCatalog('one', 'Development');
const catalog = createAtomValueTap(CATALOG, { initial: initialCatalog });
grok.registerTap(catalog);
const scope = createAtomValueTap(CATALOG_HANDLE_SCOPE, { initial: initialScope });
grok.registerTap(scope);
const connection = createAtomValueTap(CONNECTION_STATUS, { initial: { status: 'ready', mount: initialCatalog.mount } });
grok.registerTap(connection);
await catalogReadTaps(storage.pageId);
registerCleanActivity(storage);
registerCleanConcepts(storage);
registerCleanRelease(storage);
registerCleanSessions(storage);
registerDesktopTaps(grok, {
  entry: 'clean-read-plugins',
  tools: [{ toolId: TOOL.concepts }, { toolId: TOOL.release }],
  persistence: (ports, reset) => storage.desktop(ports, reset),
});

const open = grok.query(DESKTOP_OPEN_TOOL, main);
const retarget = grok.query(DESKTOP_RETARGET_TAB, main);
const links = grok.query(DESKTOP_TAB_LINKS, main);
const windows = grok.query(DESKTOP_WINDOWS_TAP, main);
const contexts = new Map<string, unknown>();
Object.assign(window, { featureProbe: {
  calls, tool: TOOL,
  open(toolId: string, recordId?: string) { open.get()?.({ toolId, params: { mountId: mount.mountId, recordId } }); },
  retarget(tabId: string, recordId: string) { retarget.get()?.(tabId, { mountId: mount.mountId, recordId }); },
  switchHandle() {
    const next = testCatalog('two', 'Other handle');
    scope.set(next.key);
    catalog.set(next);
    connection.set({ status: 'ready', mount: next.mount });
  },
  disableConceptStream() {
    const next = testCatalog('fallback', 'Fallback', false);
    sessionStorage.setItem('test-handle', next.key);
    scope.set(next.key);
    catalog.set(next);
    connection.set({ status: 'ready', mount: next.mount });
  },
  tab(toolId: string) { return tabContextsOn(1).find(tab => tab.toolId === toolId)?.tabId; },
  sameToolCount(toolId: string) { return tabContextsOn(1).filter(tab => tab.toolId === toolId).length; },
  hasLink(toolId: string, id: string) { return links.get()?.some(tab => tab.toolId === toolId && tab.params?.recordId === id); },
  remember(tabId: string) { contexts.set(tabId, tabContextsOn(1).find(tab => tab.tabId === tabId)?.context); },
  same(tabId: string) {
    return contexts.has(tabId) && tabContextsOn(1).find(tab => tab.tabId === tabId)?.context === contexts.get(tabId);
  },
  move(tabId: string, toTabId: string) {
    windows.get()?.update(list => {
      const from = list.find(frame => frame.tabs.some(tab => tab.id === tabId))!;
      const to = list.find(frame => frame.tabs.some(tab => tab.id === toTabId))!;
      return moveTab(list, from.id, tabId, to.id);
    });
  },
  durable: storage.durable,
} });
createRoot(document.getElementById('root')!).render(<GripProvider grok={grok} context={main}><Desktop /></GripProvider>);
