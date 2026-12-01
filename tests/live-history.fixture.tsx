import { Desktop, registerDesktopTaps, tabContextsOn } from '@grythjs/desktop';
import { DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { createAtomValueTap, GripProvider } from '@owebeeone/grip-react';
import { createRoot } from 'react-dom/client';
import { CatalogChannelUnavailable, GyldCommandError } from '../src/catalog-command-error';
import { CATALOG, CATALOG_HANDLE_SCOPE, CONNECTION_STATUS, type Catalog } from '../src/catalog-connection';
import { catalogReadTaps } from '../src/catalog-reads';
import { openIndexedViewer } from '../src/indexed-viewer';
import { registerCleanTasks } from '../src/plugins/clean-tasks';
import { registerGeneratedViews } from '../src/plugins/generated-views';
import { recordNavigationTaps } from '../src/record-navigation-taps';
import { TOOL } from '../src/tool-links';
import '../src/viewer.css';

const a = 'aaaaaaaa-0000-4000-9000-000000000000';
const b = 'bbbbbbbb-0000-4000-9000-000000000000';
const mount = { mountId: 'live-history', label: 'Fixture', roles: [], historySubscriptions: true, workspaceWatch: true };
const historyQuery = 'work-item-history';
const view = {
  revision: 'v1',
  concepts: {
    WorkItem: [{ name: 'instructions', type: 'string', shape: 'scalar' }],
    WorkItemEvent: [{ name: 'note', type: 'string', shape: 'scalar' }],
  },
  views: [{
    id: 'work-item', label: 'Work item', concept: 'WorkItem',
    read: { operation: 'task.get', rows: null, arguments: [] },
    collection: { label: 'Task history', concept: 'WorkItemEvent',
      read: { operation: 'query.run', rows: 'items', arguments: [],
        query_id: historyQuery, bindings: [['record_id', 'record_id']] } },
  }],
};
type Event = Record<string, unknown> | Error;
type Subscription = { record: string; stopped: boolean; send: (event: Event) => void };
type Query = { record: string; resolve: (note?: string) => void };
const subscriptions: Subscription[] = [];
const queries: Query[] = [];
let ordinaryHistoryCalls = 0;
let wakeWorkspace: (() => void) | undefined;
const catalog: Catalog = {
  key: 'fixture', desktopId: 1, mount, handle: null,
  async invoke<T>(request) {
    switch (request.op) {
      case 'workspace.views': return view as T;
      case 'workspace.get': return { project: { title: 'Example project' }, read_only: false } as T;
      case 'task.get': return {
        id: request.args.record_id, title: request.args.record_id === a ? 'Task A' : 'Task B',
        instructions: 'Work instructions', revision: '1', status: 'pending',
        editable: true, history_available: true,
      } as T;
      case 'query.run': {
        const { query_id, package_revision, inputs } = request.args;
        const record = (inputs as { record_id?: string } | undefined)?.record_id;
        if (query_id !== historyQuery || package_revision !== view.revision || !record) {
          throw new Error('Expected a registered, scoped history query');
        }
        return new Promise<T>(resolve => {
          queries.push({ record, resolve: note => resolve({ items: note ? [{
            id: String(queries.length), concept: 'WorkItemEvent', revision: '1', fields: { note },
          }] : [], next_after: null } as T) });
        });
      }
      case 'task.history': ordinaryHistoryCalls++; throw new Error('Expected a subscription');
      default: throw new Error('Unexpected request: ' + request.op);
    }
  },
  async *watch(_kind, signal) {
    const abort = () => wakeWorkspace?.();
    signal.addEventListener('abort', abort, { once: true });
    try {
      while (!signal.aborted) {
        await new Promise<void>(resolve => { wakeWorkspace = resolve; });
        if (!signal.aborted) yield { type: 'change', data: true };
      }
    } finally {
      signal.removeEventListener('abort', abort);
      wakeWorkspace = undefined;
    }
  },
  async *watchHistory(record, signal) {
    const queue: Event[] = [];
    let wake = () => {};
    const subscription = { record, stopped: false, send: (event: Event) => { queue.push(event); wake(); } };
    subscriptions.push(subscription);
    const abort = () => wake();
    signal.addEventListener('abort', abort, { once: true });
    try {
      while (!signal.aborted) {
        const event = queue.shift();
        if (!event) { await new Promise<void>(resolve => { wake = resolve; }); continue; }
        if (event instanceof Error) throw event;
        yield event;
      }
    } finally {
      signal.removeEventListener('abort', abort);
      subscription.stopped = true;
    }
  },
};

const storage = await openIndexedViewer('live-history-status');
grok.registerTap(PluginRegistryTap);
registerSettingsTaps(grok);
grok.registerTap(createAtomValueTap(CATALOG, { initial: catalog }));
grok.registerTap(createAtomValueTap(CATALOG_HANDLE_SCOPE, { initial: JSON.stringify([mount.mountId, null]) }));
grok.registerTap(createAtomValueTap(CONNECTION_STATUS, { initial: { status: 'ready', mount } }));
await catalogReadTaps(storage.pageId);
registerGeneratedViews(storage);
registerCleanTasks(storage);
registerDesktopTaps(grok, {
  entry: 'live-history-status', tools: [], persistence: storage.desktop,
});
recordNavigationTaps();

const open = grok.query(DESKTOP_OPEN_TOOL, main);
const retarget = grok.query(DESKTOP_RETARGET_TAB, main);
open.subscribe(() => {});
retarget.subscribe(() => {});
Object.assign(window, { test: {
  openGenerated: () => open.get()?.({ toolId: TOOL.generatedView, params: { viewId: 'work-item', recordId: a } }),
  openClean: () => open.get()?.({ toolId: TOOL.taskRecord, params: { mountId: mount.mountId, recordId: a } }),
  retargetGenerated(recordId = b) {
    const tab = tabContextsOn(1).find(item => item.toolId === TOOL.generatedView);
    if (tab) retarget.get()?.(tab.tabId, { viewId: 'work-item', recordId });
  },
  retargetClean(recordId = b) {
    const tab = tabContextsOn(1).find(item => item.toolId === TOOL.taskRecord);
    if (tab) retarget.get()?.(tab.tabId, { mountId: mount.mountId, recordId });
  },
  a, b, subscriptions, ordinaryHistoryCalls: () => ordinaryHistoryCalls,
  queries, workspaceWatching: () => Boolean(wakeWorkspace), changed: () => wakeWorkspace?.(),
  queryPage(index: number, note?: string) {
    queries[index].resolve(note);
  },
  page(index: number, note?: string) {
    subscriptions[index].send({ events: note ? [{ id: String(index), note, author: 'Fixture' }] : [], next_after: null });
  },
  refuse(index: number) {
    subscriptions[index].send(new GyldCommandError('unavailable', 'Task history access was revoked.'));
  },
  disconnect(index: number) {
    subscriptions[index].send(new CatalogChannelUnavailable());
  },
} });
createRoot(document.getElementById('root')!).render(<GripProvider grok={grok} context={main}><Desktop /></GripProvider>);
