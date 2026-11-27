import { defineGrip } from '@grythjs/plugin-api';
import { createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG, type Catalog } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, type CatalogData, type ReadPlan } from '../catalog-reads';
import { WRITE } from '../catalog-writes';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { LOCATION, LOCATION_MODIFIER, recordAt } from '../tool-links';
import type { GyldRequest } from '../live-stream';
import type { RecordPresence } from '../record-handles';

type Status = 'completed' | 'obsolete';
export type Task = RecordPresence & {
  id: string; title?: string; instructions?: string; revision: string; editable?: boolean;
  role_id?: string; status?: string; review_required?: boolean; history_available?: boolean;
  can_add_note?: boolean; status_actions?: Status[];
};
export type History = {
  id: string; recorded_at: string; author: string; note?: string; previous_status?: string; status?: string;
};
export type Draft = {
  id: string; title: string; instructions: string; role: string; review: boolean;
  note: string; reason: string; transition?: Status; baseline?: Readonly<{ title: string; instructions: string; revision: string }>;
};
type Saved = { hide?: boolean; openId?: string; drafts?: Readonly<Record<string, Draft | undefined>> };
type Report = { busy?: boolean; message?: string; error?: string };
export type Intent =
  | { kind: 'open'; id: string }
  | { kind: 'open-id' | 'new' | 'back' | 'edit' | 'done' | 'save' | 'save-status' | 'add-note' | 'reload' }
  | { kind: 'filter'; value: boolean }
  | { kind: 'uuid'; value: string }
  | { kind: 'input'; field: 'title' | 'instructions' | 'role' | 'note' | 'reason'; value: string }
  | { kind: 'review'; value: boolean }
  | { kind: 'status'; value?: Status };

const SAVED_TASKS = defineGrip<Saved>('Gyld.Tasks.Stored');
const TASK_READ_PAGES = defineGrip<number>('Gyld.Tasks.Pages', 1);
export const TASK_MORE = defineGrip<() => void>('Gyld.Tasks.More');
export const TASK_REPORT = defineGrip<Report>('Gyld.Tasks.Report', {});
export const TASK = defineGrip<Readonly<{
  selected?: string; creating: boolean; writable: boolean; draft?: Readonly<Draft>;
  hide: boolean; openId: string; task?: Task; project?: string; handleLabel?: string; mountId: string; detailsDirty: boolean;
}>>('Gyld.Tasks.View');
export const TASK_INTENT = defineGrip<(intent: Intent) => void>('Gyld.Tasks.Intent');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const statuses: Record<Status, string> = { completed: 'Mark complete', obsolete: 'No longer needed' };

function taskFrom(data: CatalogData | undefined, id: string | undefined) {
  const row = data?.task as Task | undefined;
  return row?.id === id ? row : undefined;
}
function newDraft(role: string, task?: Task): Draft {
  const title = task?.title ?? '';
  const instructions = task?.instructions ?? '';
  const baseline = task ? { revision: task.revision, title, instructions } : undefined;
  return { id: crypto.randomUUID(), title, instructions, role, review: task?.review_required ?? false,
    note: '', reason: '', baseline };
}
function dirty(draft: Draft) {
  return draft.baseline && (draft.title !== draft.baseline.title || draft.instructions !== draft.baseline.instructions);
}
const summary = { op: 'workspace.get', args: {} } as const;

export function tasksTabTaps(storage: IndexedViewer, tabId: string) {
  const saved = glialTap({ binder: storage.binder, decl: editorDraft, grip: SAVED_TASKS,
  fill: { domain: storage.slot(tabId), key: 'tasks' } });
const pages = createAtomValueTap(TASK_READ_PAGES, { initial: 1 });
const report = createAtomValueTap(TASK_REPORT, { initial: {} });
return [
  saved as unknown as Tap, pages, report,
  createAtomValueTap(TASK_MORE, { initial: () => pages.update(count => count + 1) }),
  createFunctionTap<{ plan: typeof READ_PLAN }, {
    catalog: typeof CATALOG; location: typeof LOCATION; saved: typeof SAVED_TASKS; pages: typeof TASK_READ_PAGES;
  }>({
    provides: [READ_PLAN], homeParamGrips: [CATALOG, LOCATION, SAVED_TASKS, TASK_READ_PAGES],
    compute({ getHomeParam: get }) {
      const catalog = get<'catalog'>(CATALOG);
      if (!catalog) return new Map();
      const link = get<'location'>(LOCATION);
      const selected = recordAt(link, catalog.mount.mountId);
      const count = get<'pages'>(TASK_READ_PAGES);
      const plan: ReadPlan = { summary: { request: summary } };
      if (selected) {
        plan.task = { request: { op: 'task.get', args: { record_id: selected } } };
        plan.history = { request: { op: 'task.history', args: { record_id: selected } }, rows: 'events', pages: count };
      } else if (!link?.create) {
        const hide = get<'saved'>(SAVED_TASKS)?.hide;
        plan.list = { request: { op: 'task.list', args: { order: 'title', ...(hide ? { hide_obsolete: true } : {}) } },
          rows: 'tasks', pages: count };
      }
      return new Map([[READ_PLAN, plan]]);
    },
  }),
  createFunctionTap<{ view: typeof TASK; intent: typeof TASK_INTENT }, {
    catalog: typeof CATALOG; location: typeof LOCATION; saved: typeof SAVED_TASKS; report: typeof TASK_REPORT;
    result: typeof READ_RESULT; locationModifier: typeof LOCATION_MODIFIER; send: typeof WRITE; refresh: typeof READ_REFRESH;
  }>({
    provides: [TASK, TASK_INTENT],
    homeParamGrips: [CATALOG, LOCATION, LOCATION_MODIFIER, SAVED_TASKS, TASK_REPORT, READ_RESULT, WRITE, READ_REFRESH],
    compute({ getHomeParam: get }) {
      const catalog = get<'catalog'>(CATALOG);
      if (!catalog) return new Map();
      const loc = get<'location'>(LOCATION);
      const selected = recordAt(loc, catalog.mount.mountId);
      const creating = loc?.create === true && (loc.mountId === undefined || loc.mountId === catalog.mount.mountId);
      const scopeKey = JSON.stringify([catalog.mount.mountId, catalog.handle, creating ? 'new' : selected ?? null]);
      const current = get<'saved'>(SAVED_TASKS) ?? {};
      const data = get<'result'>(READ_RESULT);
      const row = taskFrom(data, selected);
      const writable = data?.summary?.read_only === false;
      const project = (data?.summary?.project as { title?: string } | undefined)?.title;
      const blankRole = catalog.mount.roles[0]?.id ?? '';
      const draft = current.drafts?.[scopeKey];
      const location = get<'locationModifier'>(LOCATION_MODIFIER);
      const modifier = get<'send'>(WRITE);
      const refresh = get<'refresh'>(READ_REFRESH);
      function update(next: Partial<Saved>) { saved.set({ ...saved.get(), ...next }); }
      function draftAt(next: Draft | undefined) {
        update({ drafts: { ...saved.get()?.drafts, [scopeKey]: next } });
      }
      function navigate(id?: string, create = false) {
        pages.set(1);
        location?.set(Object.freeze({ mountId: catalog!.mount.mountId, recordId: id, create }));
      }
      function dispatch(intent: Intent) {
        if (report.get()?.busy) return;
        report.set({});
        const latest = saved.get()?.drafts?.[scopeKey] ?? (creating ? newDraft(blankRole) : undefined);
        if (intent.kind === 'filter') { update({ hide: intent.value }); pages.set(1); return; }
        if (intent.kind === 'uuid') { update({ openId: intent.value }); return; }
        if (intent.kind === 'open' || intent.kind === 'open-id') {
          const id = intent.kind === 'open' ? intent.id : saved.get()?.openId?.trim();
          if (typeof id === 'string' && uuid.test(id)) navigate(id.toLowerCase());
          else report.set({ error: 'Enter a record UUID.' });
          return;
        }
        switch (intent.kind) {
          case 'back': navigate(); return;
          case 'new': if (writable) navigate(undefined, true); return;
          case 'edit': if (row) draftAt(newDraft(row.role_id ?? blankRole, row)); return;
        }
        if (!latest) return;
        switch (intent.kind) {
          case 'done':
            draftAt(undefined);
            if (creating) navigate();
            return;
          case 'reload':
            if (row) draftAt(newDraft(row.role_id ?? blankRole, row));
            refresh?.refresh(true);
            return;
          case 'input': draftAt({ ...latest, [intent.field]: intent.value }); return;
          case 'review': draftAt({ ...latest, review: intent.value }); return;
          case 'status':
            if (dirty(latest) || (intent.value && !row?.status_actions?.includes(intent.value))) {
              report.set({ error: 'Save task details first and choose an available status.' });
            } else draftAt({ ...latest, transition: intent.value, reason: '' });
            return;
        }
        const request = taskCommand(intent.kind, latest, row, creating, writable);
        if (typeof request === 'string') { report.set({ error: request }); return; }
        if (!request || !modifier || !catalog) return;
        report.set({ busy: true });
        void modifier(catalog, request, latest.id).then(receipt => {
          const stored = saved.get()?.drafts?.[scopeKey];
          if (stored && stored.id === latest.id) {
            if (intent.kind === 'add-note') draftAt({ ...stored, note: '' });
            else if (intent.kind === 'save-status') draftAt({ ...stored, transition: undefined, reason: '' });
            else draftAt(undefined);
          }
          if (creating && location?.get().create && typeof receipt.records?.task === 'string') navigate(receipt.records.task);
          refresh?.refresh(true);
          report.set({ message: 'Saved to Gyldan.' });
        }).catch(error => report.set({ error: error instanceof Error ? error.message : String(error) }));
      }
      const view = Object.freeze({
        selected, creating, writable, project, handleLabel: (data?.summary?.handle as { label?: string } | undefined)?.label,
        mountId: catalog.mount.mountId, detailsDirty: Boolean(draft && dirty(draft)), task: row, hide: current.hide ?? false, openId: current.openId ?? '',
        draft: draft ? Object.freeze({ ...draft, baseline: draft.baseline && Object.freeze({ ...draft.baseline }) })
          : creating ? newDraft(blankRole) : undefined,
      });
      return new Map<typeof TASK | typeof TASK_INTENT, typeof view | typeof dispatch>([[TASK, view], [TASK_INTENT, dispatch]]);
    },
  }),
];
}
function taskCommand(kind: 'save' | 'save-status' | 'add-note', draft: Draft, task: Task | undefined,
  creating: boolean, writable: boolean): (GyldRequest & { request_id: string }) | string | undefined {
  const request = { v: 1, request_id: crypto.randomUUID() } as const;
  if (kind === 'save') {
    if (!draft.title.trim() || !draft.instructions.trim()) return 'Enter a title and instructions.';
    const fields = { title: draft.title.trim(), instructions: draft.instructions };
    if (creating) {
      if (!writable || !uuid.test(draft.role)) return 'Choose a role for the new task.';
      return { ...request, op: 'task.create', args: { ...fields, role_id: draft.role, review_required: draft.review } };
    }
    if (!task?.editable || !draft.baseline) return undefined;
    return { ...request, op: 'task.update', args: { ...fields, record_id: task.id, expected_revision: draft.baseline.revision } };
  }
  if (!task) return undefined;
  if (kind === 'add-note') {
    if (!task.can_add_note || !draft.note.trim()) return 'Enter a history note.';
    return { ...request, op: 'task.note', args: { record_id: task.id, note: draft.note.trim() } };
  }
  if (dirty(draft)) return 'Save task details before changing its status.';
  if (!draft.transition || !task.status_actions?.includes(draft.transition)) return 'Choose an available status.';
  const note = draft.reason.trim();
  return { ...request, op: 'task.transition', args: {
    record_id: task.id, status: draft.transition, expected_revision: task.revision, ...(note ? { note } : {}),
  } };
}
