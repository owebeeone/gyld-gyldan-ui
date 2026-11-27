import { Desktop, DESKTOP_WINDOWS_TAP, moveTab, registerDesktopTaps, tabContextsOn } from '@grythjs/desktop';
import { grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { createAtomValueTap, GripProvider } from '@owebeeone/grip-react';
import { createRoot } from 'react-dom/client';
import { CATALOG, CONNECTION_STATUS, type Catalog } from '../src/catalog-connection';
import { catalogReadTaps } from '../src/catalog-reads';
import { catalogWriteTaps, type Receipt } from '../src/catalog-writes';
import { openIndexedViewer } from '../src/indexed-viewer';
import { GyldCommandError, type GyldRequest } from '../src/live-stream';
import { registerCleanTasks } from '../src/plugins/clean-tasks';
import { TASK_INTENT } from '../src/plugins/clean-tasks-taps';
import { recordNavigationTaps } from '../src/record-navigation-taps';
import { TOOL } from '../src/tool-links';
import { ViewerToolbar } from '../src/viewer-toolbar';
import '../src/viewer.css';

const role = '10000000-0000-4000-8000-000000000000';
const anchor = '20000000-0000-4000-8000-000000000000';
const child = '30000000-0000-4000-8000-000000000000';
const second = '70000000-0000-4000-8000-000000000000';
const earlier = {
  task: '40000000-0000-4000-8000-000000000000', document: '50000000-0000-4000-8000-000000000000',
  unresolved: '60000000-0000-4000-8000-000000000000',
};
const mount = { mountId: 'save-recovery-proof', label: 'Receipt test', roles: [{ id: role, label: 'Engineer' }] };
const earlierKey = (kind: string) => `gyld.pending.${mount.mountId}.${kind}`;
const commands: Array<GyldRequest & { handle: string | null }> = [];
const receipts: Record<string, Receipt> = JSON.parse(sessionStorage.getItem('receipt-fixture.receipts') ?? '{}');
const histories: Record<string, Array<Record<string, string>>> = JSON.parse(sessionStorage.getItem('receipt-fixture.history') ?? '{}');
type Task = { id: string; title: string; instructions: string; revision: string; role_id: string; editable: true;
  history_available: true; can_add_note: true; status: string; status_actions: string[] };
function task(id: string, title: string): Task {
  return { id, title, instructions: 'Task instructions.', revision: '1', role_id: role, editable: true,
    status: 'pending', history_available: true, can_add_note: true, status_actions: ['obsolete', 'completed'] };
}
const tasks: Record<string, Task> = JSON.parse(sessionStorage.getItem('receipt-fixture.tasks') ?? JSON.stringify({
  [anchor]: task(anchor, 'Existing task'), [second]: task(second, 'Second task'),
}));
let mode: 'normal' | 'lost-before' | 'lost-after' | 'forbidden' = 'normal';
let pause = false;
let paused = false;
let generation = 0;

function scope(handle: string | null, credential: string): Catalog {
  return {
    key: String(++generation), snapshotScope: JSON.stringify([credential, mount.mountId, 1, handle]), mount, handle,
    async invoke<T>(command, signal) {
      signal?.throwIfAborted();
      commands.push({ ...command, handle });
      if (command.op === 'workspace.get') return { handle: { label: handle ? 'Child' : 'Base' }, read_only: false } as T;
      if (command.op === 'task.list') {
        const rows = command.args.after ? [tasks[second]] : Object.values(tasks).filter(row => row.id !== second);
        const visible = command.args.hide_obsolete ? rows.filter(row => row.status !== 'obsolete') : rows;
        return { tasks: visible, next_after: command.args.after ? null : 'second page' } as T;
      }
      if (command.op === 'task.get') return tasks[String(command.args.record_id)] as T;
      if (command.op === 'task.history') return { events: structuredClone(histories[String(command.args.record_id)] ?? []) } as T;
      if (command.op === 'command.status') {
        const requestId = String(command.args.request_id);
        return ((handle === null && receipts[requestId]) || { request_id: requestId, status: 'unresolved' }) as T;
      }
      if (!command.request_id) throw new Error('Unexpected request ' + command.op);
      if (mode === 'forbidden') throw new GyldCommandError('forbidden', 'Write access unavailable.');
      if (receipts[command.request_id]) return receipts[command.request_id] as T;
      if (mode === 'lost-before') {
        mode = 'normal';
        throw new GyldCommandError('outcome_unknown', 'Disconnected before committing.');
      }
      const recordId = command.op === 'task.create' ? crypto.randomUUID() : String(command.args.record_id);
      if (command.op === 'task.note' || command.op === 'task.transition') {
        const event = crypto.randomUUID();
        const row = tasks[recordId];
        const events = histories[recordId] ??= [];
        const status = typeof command.args.status === 'string' ? command.args.status : row.status;
        events.unshift({ id: event, author: 'Fixture writer', recorded_at: '2026-11-28', note: String(command.args.note ?? ''),
          ...(command.op === 'task.transition' ? { previous_status: row.status, status } : {}) });
        tasks[recordId] = { ...row, status, revision: String(Number(row.revision) + 1) };
        const receipt = receipts[command.request_id] = { request_id: command.request_id, records: { task: recordId, event } };
        flushSupplier();
        return receipt as T;
      }
      if (command.op === 'task.update' && tasks[recordId]?.revision !== command.args.expected_revision) {
        throw new GyldCommandError('conflict', 'The record has changed since it was opened');
      }
      if (command.op !== 'task.create' && command.op !== 'task.update') throw new Error('Unexpected write ' + command.op);
      const next = { ...task(recordId, String(command.args.title)), instructions: String(command.args.instructions),
        revision: String(Number(tasks[recordId]?.revision ?? 0) + 1) };
      tasks[recordId] = next;
      const receipt = receipts[command.request_id] = { request_id: command.request_id, records: { task: recordId } };
      flushSupplier();
      if (mode === 'lost-after') {
        mode = 'normal';
        throw new GyldCommandError('outcome_unknown', 'Disconnected after committing.');
      }
      return receipt as T;
    },
    async *watch() {},
  };
}

function flushSupplier() {
  sessionStorage.setItem('receipt-fixture.tasks', JSON.stringify(tasks));
  sessionStorage.setItem('receipt-fixture.receipts', JSON.stringify(receipts));
  sessionStorage.setItem('receipt-fixture.history', JSON.stringify(histories));
}

const storage = await openIndexedViewer('task-save-recovery');
const durable = storage.durable;
storage.durable = async () => {
  await durable();
  if (pause) {
    pause = false;
    paused = true;
    await new Promise(() => {});
  }
};
const active = createAtomValueTap(CATALOG, { initial: scope(null, 'first credential') });
grok.registerTap(PluginRegistryTap);
registerSettingsTaps(grok);
grok.registerTap(active);
grok.registerTap(createAtomValueTap(CONNECTION_STATUS, { initial: { status: 'ready', mount } }));
await catalogReadTaps(storage.pageId);
catalogWriteTaps(storage);
registerCleanTasks(storage);
registerDesktopTaps(grok, { entry: 'task-save-recovery', tools: [{ toolId: TOOL.tasks }], persistence: storage.desktop });
recordNavigationTaps();
const windows = grok.query(DESKTOP_WINDOWS_TAP, main);
windows.subscribe(() => {});
const tabContext = (id: string) => tabContextsOn(1).find(tab => tab.tabId === id)?.context;
const remembered = new Map<string, ReturnType<typeof tabContext>>();

Object.assign(window, { receiptTest: {
  commands, receipts, earlier, earlierKey, child, anchor, second, durable,
  recordTabs() {
    return tabContextsOn(1).filter(tab => tab.toolId === TOOL.taskRecord).map(tab => ({ id: tab.tabId, link: tab.params }));
  },
  remember(id: string) { remembered.set(id, tabContext(id)); },
  sameContext(id: string) { return tabContext(id) === remembered.get(id); },
  frameOf(id: string) { return windows.get()?.get().find(frame => frame.tabs.some(tab => tab.id === id))?.id; },
  move(from: string, to: string) {
    windows.get()?.update(list => {
      const source = list.find(frame => frame.tabs.some(tab => tab.id === from));
      const target = list.find(frame => frame.tabs.some(tab => tab.id === to));
      return source && target ? moveTab(list, source.id, from, target.id) : list;
    });
  },
  setMode(value: typeof mode) { mode = value; },
  pauseNextFlush() { pause = true; },
  paused() { return paused; },
  choose(handle: string | null, credential = 'first credential') { active.set(scope(handle, credential)); },
  externalUpdate() {
    tasks[anchor] = { ...tasks[anchor], title: 'Authoritative task', revision: '50' };
    flushSupplier();
  },
  seedEarlier() {
    sessionStorage.setItem(earlierKey('task'), JSON.stringify([earlier.task, earlier.unresolved]));
    sessionStorage.setItem(earlierKey('document'), JSON.stringify([earlier.document]));
    sessionStorage.setItem('gyld.pending.foreign-mount.task', JSON.stringify([crypto.randomUUID()]));
    receipts[earlier.task] = { request_id: earlier.task, records: { task: anchor } };
    receipts[earlier.document] = { request_id: earlier.document, records: { document: crypto.randomUUID() } };
    flushSupplier();
  },
  saveFromCurrentTab() {
    const pane = tabContextsOn(1).find(tab => tab.toolId === TOOL.taskRecord && tab.params?.create);
    pane?.context.getGripConsumerContext().getOrCreateConsumer(TASK_INTENT).get()?.({ kind: 'save' });
  },
} });
createRoot(document.getElementById('root')!).render(<GripProvider grok={grok} context={main}>
  <div className="gyld-workspace"><ViewerToolbar /><div className="gyld-desktop"><Desktop /></div></div>
</GripProvider>);
