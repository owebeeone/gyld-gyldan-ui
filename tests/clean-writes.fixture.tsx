import { Desktop, DESKTOP_WINDOWS_TAP, closeTab, moveTab, registerDesktopTaps, tabContextsOn } from '@grythjs/desktop';
import { DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { createAtomValueTap, GripProvider } from '@owebeeone/grip-react';
import { createRoot } from 'react-dom/client';
import { CATALOG, CATALOG_HANDLE_SCOPE, CONNECTION_STATUS, SELECT_HANDLE, type Catalog } from '../src/catalog-connection';
import { catalogReadTaps } from '../src/catalog-reads';
import { catalogWriteTaps } from '../src/catalog-writes';
import { folderNavigationTaps } from '../src/folder-navigation-taps';
import { openIndexedViewer } from '../src/indexed-viewer';
import { GyldCommandError } from '../src/live-stream';
import { registerCleanDocuments } from '../src/plugins/clean-documents';
import { registerCleanFolders } from '../src/plugins/clean-folders';
import { registerCleanHandles } from '../src/plugins/clean-handles';
import { registerCleanTasks } from '../src/plugins/clean-tasks';
import { TASK_INTENT } from '../src/plugins/clean-tasks-taps';
import { recordNavigationTaps } from '../src/record-navigation-taps';
import { TOOL } from '../src/tool-links';
import { viewerToolbarTaps } from '../src/viewer-toolbar-taps';
import { ViewerToolbar } from '../src/viewer-toolbar';
import '../src/viewer.css';

const id = {
  a: 'aaaa0000-0000-4000-9000-000000000000', b: 'bbbb0000-0000-4000-9000-000000000000',
  folder: 'fe000000-0000-4000-9000-000000000000', role: '1a000000-0000-4000-9000-000000000000',
  folderParent: 'fe100000-0000-4000-9000-000000000000', folderChild: 'fe200000-0000-4000-9000-000000000000',
  handle: 'f0000000-0000-4000-9000-000000000000', document: 'd0000000-0000-4000-9000-000000000000',
};
const mount = { mountId: 'test-mount', label: 'Fixture mount', roles: [{ id: id.role, label: 'Engineer' }], requiresToken: false, workspaceWatch: true };
const make = (recordId: string, title: string, status: string) => ({
  id: recordId, title, status, instructions: title + ' instructions.', revision: 'task.1', editable: true, role_id: id.role,
  status_actions: ['completed', 'obsolete'], history_available: true, can_add_note: true,
});
const activeTasks = new Map([[id.a, make(id.a, 'Alpha', 'pending')], [id.b, make(id.b, 'Beta', 'obsolete')]]);
let taskHistory: Array<Record<string, unknown>> = [];
const writes = JSON.parse(sessionStorage.getItem('fixture-writes') ?? '{}') as Record<string, { request: unknown; receipt: unknown }>;
const log: Array<{ handle: string | null; op: string; args: unknown; request_id?: string }> = [];
let listRead = sessionStorage.getItem('fixture-list-mode') ?? 'normal';
let heldFolderPage: Promise<void> | undefined;
let releaseFolderPage: (() => void) | undefined;
let failFlush = false;
let breakReply = false;
let version = 0;
let generation = 0;
const signals = new EventTarget();
const handleSignal = createAtomValueTap(CATALOG_HANDLE_SCOPE, { initial: JSON.stringify([mount.mountId, null]) });
class Wake extends Event {}
function changed() { version++; signals.dispatchEvent(new Wake('commit')); }

function forHandle(handle: string | null, credential = 'fixture-primary'): Catalog {
  return {
    key: String(++generation), snapshotScope: JSON.stringify([credential, mount.mountId, 1, handle]), mount, handle,
    async invoke<T>(request, signal) {
      signal?.throwIfAborted();
      log.push({ handle, op: request.op, args: request.args, request_id: request.request_id });
      if (request.op === 'workspace.get') return { handle: { label: handle ? 'Child' : 'Base' },
        project: { title: 'Proof project', purpose: 'Project purpose' }, read_only: false } as T;
      if (request.op === 'handle.list') return { handles: [
        { id: id.a, label: 'Base', mode: 'mounted' },
        { id: id.handle, label: 'Child', mode: 'cow', parent_id: id.a },
      ] } as T;
      if (request.op === 'task.list') {
        if (listRead === 'hold') await new Promise<void>((resolve, reject) => {
          const stop = () => { signals.removeEventListener('list', resume); reject(signal?.reason); };
          const resume = () => { signal?.removeEventListener('abort', stop); resolve(); };
          signals.addEventListener('list', resume, { once: true });
          signal?.addEventListener('abort', stop, { once: true });
        });
        if (listRead === 'fail') throw new Error('Fixture task refresh failed');
        const prefix = (credential === 'fixture-primary' ? '' : 'Other account ') + (handle ? 'Child ' : '')
          + (listRead === 'updated' ? 'Updated ' : '');
        return { tasks: [...activeTasks.values()].filter(row => !request.args.hide_obsolete || row.status !== 'obsolete')
          .map(row => ({ ...row, title: prefix + row.title })), next_after: null } as T;
      }
      if (request.op === 'task.get') return activeTasks.get(request.args.record_id as string) as T;
      if (request.op === 'task.history') return { events: taskHistory } as T;
      if (request.op === 'workspace.list' && request.args.view === 'documents') {
        return { items: [{ id: id.document, kind: 'document', title: 'Design details' }] } as T;
      }
      if (request.op === 'workspace.list' && request.args.view === 'folders') {
        if (!request.args.folder_id) return { items: [{ id: id.folder, title: 'Board', kind: 'folder', parent_ids: [],
          folder_counts: [{ count: 2, label: 'Tasks' }] },
          { id: id.folderParent, title: 'Archive', kind: 'folder', parent_ids: [] },
          { id: id.folderChild, title: 'Shared review', kind: 'folder', parent_ids: [id.folderParent, id.folder, id.folder] },
        ] } as T;
        if (request.args.folder_id === id.folderChild) return { folder_title: 'Shared review', items: [] } as T;
        const prefix = handle ? 'Child ' : '';
        const alpha = { id: id.a, title: prefix + 'Alpha filed', kind: 'task' };
        if (request.args.after) {
          if (!handle && heldFolderPage) await heldFolderPage;
          return { items: [alpha, { id: id.b, title: prefix + 'Beta filed', kind: 'task' }], next_after: null } as T;
        }
        return { folder_title: 'Board', items: [alpha,
          { id: id.document, title: 'Design details', kind: 'document', concept: 'Design' },
        ], next_after: 'board-next' } as T;
      }
      if (request.op === 'document.get') return { id: id.document, title: 'Design details', revision: 'doc.1', editable: true,
        sectioned: true, concept: 'Design', body: 'Design notes' } as T;
      if (request.op === 'document.sections') return { revision: 'sections.1', items: [{ section_number: '1', title: 'Overview', body: 'First section',
        diagrams: [{ format: 'graphviz-dot', source: 'digraph G { a -> b }' }] }] } as T;
      if (request.op === 'command.status') {
        return (writes[String(request.args.request_id)]?.receipt ?? { request_id: request.args.request_id, status: 'unresolved' }) as T;
      }
      if (!request.request_id) throw new Error('Unexpected request ' + request.op);
      const already = writes[request.request_id];
      if (already) {
        if (JSON.stringify(already.request) !== JSON.stringify(request)) throw Error('Changed retry payload');
        return already.receipt as T;
      }
      const args = request.args;
      const ref = typeof args.record_id === 'string' ? args.record_id : crypto.randomUUID();
      let records: Record<string, unknown>;
      switch (request.op) {
        case 'task.create':
          activeTasks.set(ref, make(ref, String(args.title), 'pending'));
          records = { task: ref }; break;
        case 'task.update':
          activeTasks.set(ref, { ...activeTasks.get(ref)!, title: String(args.title), instructions: String(args.instructions) });
          records = { task: ref }; break;
        case 'task.note':
        case 'task.transition':
          taskHistory.unshift({ id: ref + taskHistory.length, note: args.note, author: 'Reviewer', status: args.status, recorded_at: '2026-11-15' });
          if (args.status) activeTasks.set(ref, { ...activeTasks.get(ref)!, status: String(args.status) });
          records = { task: ref, event: crypto.randomUUID() }; break;
        case 'document.create': case 'document.update':
          records = { document: ref }; break;
        case 'handle.create':
          records = { handle: id.handle }; break;
        case 'folder.create':
          records = { folder: id.folder }; break;
        case 'folder.remove':
          records = { folder: args.folder_id, removed: true }; break;
        case 'folder.move':
          records = { folder: args.folder_id, entry: args.entry_id }; break;
        default: throw new Error('Unexpected write ' + request.op);
      }
      const receipt = { request_id: request.request_id, records };
      writes[request.request_id] = { request, receipt };
      sessionStorage.setItem('fixture-writes', JSON.stringify(writes));
      changed();
      if (breakReply) {
        breakReply = false;
        throw new GyldCommandError('outcome_unknown', 'Reply lost after commit');
      }
      return receipt as T;
    },
    async *watch(kind, signal) {
      if (kind !== 'workspace') throw new Error('Unexpected watch');
      let seen = -1;
      while (!signal.aborted) {
        if (seen !== version) { seen = version; yield { type: 'change', data: true, handles: true }; }
        else await new Promise<void>(resolve => {
          const wake = () => { signal.removeEventListener('abort', wake); signals.removeEventListener('commit', wake); resolve(); };
          signal.addEventListener('abort', wake, { once: true });
          signals.addEventListener('commit', wake, { once: true });
        });
      }
    },
  };
}

const storage = await openIndexedViewer('clean-write-plugins-test');
const durability = storage.durable;
storage.durable = async () => {
  if (failFlush) throw Error('Test simulated IndexedDB commit failure.');
  await durability();
};
const catalog = createAtomValueTap(CATALOG, { initial: forHandle(null) });
grok.registerTap(PluginRegistryTap);
registerSettingsTaps(grok);
grok.registerTap(catalog);
grok.registerTap(handleSignal);
grok.registerTap(createAtomValueTap(CONNECTION_STATUS, { initial: { status: 'ready', mount } }));
grok.registerTap(createAtomValueTap(SELECT_HANDLE, { initial: async (handle: string | null) => {
  handleSignal.set(JSON.stringify([mount.mountId, handle]));
  catalog.set(forHandle(handle));
} }));
const flushSnapshots = await catalogReadTaps(storage.pageId);
catalogWriteTaps(storage);
registerCleanDocuments(storage);
registerCleanFolders(storage);
registerCleanHandles(storage);
registerCleanTasks(storage);
registerDesktopTaps(grok, {
  entry: 'clean-write-plugins',
  tools: [{ toolId: TOOL.tasks }, { toolId: TOOL.handles }],
  persistence: storage.desktop,
});
folderNavigationTaps();
recordNavigationTaps();
viewerToolbarTaps();
const open = grok.query(DESKTOP_OPEN_TOOL, main);
const retarget = grok.query(DESKTOP_RETARGET_TAB, main);
const windows = grok.query(DESKTOP_WINDOWS_TAP, main);
const savedContexts = new Map<string, unknown>();
const tab = (id: string) => tabContextsOn(1).find(pane => pane.tabId === id);
const handle = grok.query(SELECT_HANDLE, main);
for (const drip of [open, retarget, windows, handle]) drip.subscribe(() => {});
Object.assign(window, { test: {
  id, tool: TOOL, log, writes,
  open(toolId: string, recordId?: string, create = false) { open.get()?.({ toolId, params: { mountId: mount.mountId, recordId, create } }); },
  retarget(tabId: string, recordId?: string) { retarget.get()?.(tabId, { mountId: mount.mountId, recordId }); },
  tabs(toolId: string) { return tabContextsOn(1).filter(pane => pane.toolId === toolId).map(pane => pane.tabId); },
  record(tabId: string) { return tab(tabId)?.params?.recordId; },
  remember(tabId: string) { savedContexts.set(tabId, tab(tabId)?.context); },
  same(tabId: string) { return tab(tabId)?.context === savedContexts.get(tabId); },
  move(tabId: string, destinationId: string) {
    windows.get()?.update(list => {
      const from = list.find(frame => frame.tabs.some(item => item.id === tabId));
      const to = list.find(frame => frame.tabs.some(item => item.id === destinationId));
      return from && to ? moveTab(list, from.id, tabId, to.id) : list;
    });
  },
  close(tabId: string) {
    windows.get()?.update(list => {
      const frame = list.find(item => item.tabs.some(value => value.id === tabId));
      return frame ? closeTab(list, frame.id, tabId) : list;
    });
  },
  direct: async (tabId: string, intent: Parameters<NonNullable<ReturnType<typeof actGetter>>>[0]) => {
    actGetter(tabId)?.(intent);
  },
  publishHistoryNote() {
    taskHistory = [{ id: 'external-note', note: 'Note from another session', author: 'Reviewer', recorded_at: '2026-11-15' }, ...taskHistory];
    changed();
  },
  failStorage(value: boolean) { failFlush = value; },
  unknown() { breakReply = true; },
  durable: durability,
  flushSnapshots,
  listMode(mode: string) { listRead = mode; sessionStorage.setItem('fixture-list-mode', mode); signals.dispatchEvent(new Event('list')); },
  scope(handle: string | null = null, credential?: string) {
    handleSignal.set(JSON.stringify([mount.mountId, handle]));
    catalog.set(forHandle(handle, credential));
  },
  holdFolderPage() { heldFolderPage = new Promise(resolve => { releaseFolderPage = resolve; }); },
  releaseFolderPage() { releaseFolderPage?.(); heldFolderPage = undefined; },
} });

function actGetter(tabId: string) {
  return tab(tabId)?.context.getGripConsumerContext().getOrCreateConsumer(TASK_INTENT).get();
}
createRoot(document.getElementById('root')!).render(<GripProvider grok={grok} context={main}>
  <div className="gyld-workspace"><ViewerToolbar /><div className="gyld-desktop"><Desktop /></div></div>
</GripProvider>);
