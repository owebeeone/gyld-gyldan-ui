import { defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB } from '@grythjs/plugin-api';
import { DESKTOP_CURRENT, DESKTOP_WINDOWS } from '@grythjs/desktop';
import { createAsyncValueTap, createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG, type Catalog } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, type CatalogData, type ReadPlan } from '../catalog-reads';
import { ACKNOWLEDGE_SAVE, EDITOR_PENDING, EDITOR_RECEIPTS, EDITOR_REJECTIONS, WRITE } from '../catalog-writes';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { OPEN_RECORD_LINK } from '../record-navigation-taps';
import { catalogMatchesLocation, LOCATION, LOCATION_MODIFIER, recordAt, TOOL } from '../tool-links';
import type { GyldRequest } from '../live-stream';
import type { RecordPresence } from '../record-handles';
import type { Location } from '../tool-links';
import { presentRecord, type RecordPresentation } from '../record-presentation';
import { isChoice, readTaskFields, taskFieldChanges, type ReferenceChoice, type TaskEditField, type TaskFieldValues } from '../task-concept-fields';

type Status = 'completed' | 'obsolete';
export type Task = RecordPresence & {
  id: string; title?: string; instructions?: string; revision: string; editable?: boolean;
  role_id?: string; status?: string; review_required?: boolean; history_available?: boolean;
  can_add_note?: boolean; status_actions?: Status[];
  edit_fields?: unknown;
};
export type History = {
  id: string; recorded_at: string; author: string; note?: string; previous_status?: string; status?: string;
};
export type Draft = {
  id: string; title: string; instructions: string; role: string; review: boolean;
  note: string; reason: string; transition?: Status; fields?: TaskFieldValues;
  baseline?: Readonly<{ title: string; instructions: string; revision: string; fields?: TaskFieldValues }>;
};
type Picker = Readonly<{ scope: string; field: string; search: string; cursors: readonly string[] }>;
type Choices = Readonly<{ key: string; items: readonly ReferenceChoice[]; next?: string; error?: string }>;
type PickerView = Readonly<{ field: string; search: string; previous: boolean; choices?: Choices }>;
type Saved = { hide?: boolean; openId?: string; pages?: Readonly<Record<string, number>>;
  drafts?: Readonly<Record<string, Draft | undefined>> };
type Report = { busy?: boolean; message?: string; error?: string };
export type Intent =
  | { kind: 'open'; id: string }
  | { kind: 'open-id' | 'new' | 'back' | 'edit' | 'done' | 'cancel' | 'save' | 'save-status' | 'add-note' | 'reload' }
  | { kind: 'filter'; value: boolean }
  | { kind: 'uuid'; value: string }
  | { kind: 'input'; field: 'title' | 'instructions' | 'role' | 'note' | 'reason'; value: string }
  | { kind: 'review'; value: boolean }
  | { kind: 'status'; value?: Status }
  | { kind: 'field-text' | 'reference-search'; field: string; value: string }
  | { kind: 'reference-picker' | 'reference-next' | 'reference-previous'; field: string }
  | { kind: 'reference-add' | 'reference-remove'; field: string; id: string }
  | { kind: 'reference-move'; field: string; id: string; direction: -1 | 1 };

const SAVED_TASKS = defineGrip<Saved>('Gyld.Tasks.Stored');
const TASK_SAVE_WORK = defineGrip<{ key: string; reconcile: (signal: AbortSignal) => Promise<string | undefined> } | undefined>('Gyld.Tasks.RecoverSave');
const TASK_RECONCILED = defineGrip<string>('Gyld.Tasks.SaveReconciled');
const TASK_REPORTS = defineGrip<Readonly<Record<string, Report>>>('Gyld.Tasks.Reports', {});
const TASK_PICKER = defineGrip<Picker | undefined>('Gyld.Tasks.ReferencePicker');
const TASK_CHOICES = defineGrip<Choices | undefined>('Gyld.Tasks.ReferenceChoices');
export const TASK_MORE = defineGrip<() => void>('Gyld.Tasks.More');
export const TASK_REPORT = defineGrip<Report>('Gyld.Tasks.Report', {});
export const TASK = defineGrip<Readonly<{
  selected?: string; creating: boolean; writable: boolean; draft?: Readonly<Draft>;
  hide: boolean; openId: string; task?: Task; presentation?: RecordPresentation; project?: string; handleLabel?: string; mountId: string; detailsDirty: boolean;
  recordView: boolean; scopeMatches: boolean; originalHandle?: string | null; originalMount?: string;
  tasks?: readonly Task[]; moreTasks: boolean; history: readonly History[]; moreHistory: boolean;
  historyLoading: boolean; historyFailed: boolean;
  editFields: readonly TaskEditField[]; picker?: PickerView;
  loadError?: string; retry?: () => void; refresh?: () => void;
}>>('Gyld.Tasks.View');
export const TASK_INTENT = defineGrip<(intent: Intent) => void>('Gyld.Tasks.Intent');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const statuses: Record<Status, string> = { completed: 'Mark complete', obsolete: 'No longer needed' };

function taskFrom(data: CatalogData | undefined, id: string | undefined) {
  const row = data?.task as Task | undefined;
  return row?.id === id ? row : undefined;
}
function initialFields(task?: Task): TaskFieldValues {
  return Object.fromEntries(readTaskFields(task?.edit_fields).filter(field => !field.blocked)
    .map(({ name, value }) => [name, value]));
}
function newDraft(role: string, task?: Task): Draft {
  const title = task?.title ?? '';
  const instructions = task?.instructions ?? '';
  const fields = initialFields(task);
  const baseline = task ? { revision: task.revision, title, instructions, fields } : undefined;
  return { id: crypto.randomUUID(), title, instructions, role, review: task?.review_required ?? false,
    note: '', reason: '', baseline, fields };
}
function restoreTaskFields(draft: Draft | undefined, task: Task | undefined) {
  if (!draft?.baseline || draft.baseline.fields || !task?.editable || task.revision !== draft.baseline.revision) return draft;
  const fields = initialFields(task);
  return { ...draft, fields, baseline: { ...draft.baseline, fields } };
}
function dirty(draft: Draft) {
  return draft.baseline && (draft.title !== draft.baseline.title || draft.instructions !== draft.baseline.instructions
    || Object.keys(taskFieldChanges(draft.baseline.fields, draft.fields)).length > 0);
}
const summary = { op: 'workspace.get', args: {} } as const;

function taskLocation(catalog: Catalog, location?: Readonly<Location>) {
  const scopeMatches = catalogMatchesLocation(location, catalog);
  const creating = scopeMatches && location?.create === true;
  const selected = scopeMatches ? recordAt(location, catalog.mount.mountId) : undefined;
  const scopeKey = JSON.stringify([catalog.mount.mountId, catalog.handle, creating ? 'new' : selected ?? null]);
  return { scopeMatches, creating, selected, scopeKey };
}

function pickerKey(catalog: Catalog, picker: Picker) {
  return JSON.stringify([catalog.key, picker.scope, picker.field, picker.search, picker.cursors.at(-1) ?? null]);
}

export function tasksTabTaps(storage: IndexedViewer, tabId: string, recordTool = false) {
  const saved = glialTap({ binder: storage.binder, decl: editorDraft, grip: SAVED_TASKS,
    fill: { domain: storage.slot(tabId), key: 'tasks' } });
  const reports = createAtomValueTap(TASK_REPORTS, { initial: {} });
  const picker = createAtomValueTap(TASK_PICKER);
  function reportAt(scopeKey: string, report: Report) {
    reports.update(current => ({ ...current, [scopeKey]: report }));
  }
  function draftAt(scopeKey: string, draft?: Draft) {
    const current = saved.get();
    saved.set({ ...current, drafts: { ...current?.drafts, [scopeKey]: draft } });
  }
  return [
    saved as unknown as Tap, reports, picker,
    createAsyncValueTap({
      provides: TASK_CHOICES, destinationParamGrips: [CATALOG, LOCATION, TASK_PICKER],
      requestKeyOf(params) {
        const catalog = params.get(CATALOG);
        const active = params.get(TASK_PICKER);
        if (!catalog || !active) return undefined;
        const location = taskLocation(catalog, params.get(LOCATION));
        return location.selected && location.scopeKey === active.scope ? pickerKey(catalog, active) : undefined;
      },
      async fetcher(params, signal): Promise<Choices> {
        const catalog = params.get(CATALOG)!;
        const active = params.get(TASK_PICKER)!;
        const record = taskLocation(catalog, params.get(LOCATION)).selected!;
        const key = pickerKey(catalog, active);
        const after = active.cursors.at(-1);
        try {
          const result = await catalog.invoke<{ items: unknown; next_after?: unknown }>({ v: 1, op: 'task.references',
            args: { record_id: record, field: active.field, search: active.search, ...(after === undefined ? {} : { after }) },
          }, signal);
          signal.throwIfAborted();
          if (!Array.isArray(result.items) || !result.items.every(isChoice)) throw new Error('Gyldan did not return reference choices.');
          return { key, items: result.items, next: typeof result.next_after === 'string' ? result.next_after : undefined };
        } catch (error) {
          signal.throwIfAborted();
          return { key, items: [], error: error instanceof Error ? error.message : String(error) };
        }
      },
    }),
    createFunctionTap<{ work: typeof TASK_SAVE_WORK }, {
      catalog: typeof CATALOG; location: typeof LOCATION; modifier: typeof LOCATION_MODIFIER; drafts: typeof SAVED_TASKS;
      receipts: typeof EDITOR_RECEIPTS; rejections: typeof EDITOR_REJECTIONS; ack: typeof ACKNOWLEDGE_SAVE; refresh: typeof READ_REFRESH;
    }>({
      provides: [TASK_SAVE_WORK],
      homeParamGrips: [CATALOG, LOCATION, LOCATION_MODIFIER, SAVED_TASKS, EDITOR_RECEIPTS, EDITOR_REJECTIONS, ACKNOWLEDGE_SAVE, READ_REFRESH],
      compute({ getHomeParam: home }) {
        const catalog = home<'catalog'>(CATALOG);
        const location = home<'modifier'>(LOCATION_MODIFIER);
        const ack = home<'ack'>(ACKNOWLEDGE_SAVE);
        if (!catalog || !location || !ack) return new Map([[TASK_SAVE_WORK, undefined]]);
        const { scopeMatches, creating, scopeKey } = taskLocation(catalog, home<'location'>(LOCATION));
        if (!scopeMatches) return new Map([[TASK_SAVE_WORK, undefined]]);
        const draft = home<'drafts'>(SAVED_TASKS)?.drafts?.[scopeKey];
        const outcome = [...(home<'receipts'>(EDITOR_RECEIPTS) ?? []), ...(home<'rejections'>(EDITOR_REJECTIONS) ?? [])]
          .find(item => item.operation.startsWith('task.') && item.origin === draft?.id);
        if (!draft || !outcome) return new Map([[TASK_SAVE_WORK, undefined]]);
        const reconcile = async (signal: AbortSignal) => {
          const old = saved.get()?.drafts?.[scopeKey];
          if (old?.id !== draft.id || signal.aborted) return undefined;
          const receipt = 'receipt' in outcome ? outcome.receipt : undefined;
          const recordId = receipt?.records?.task;
          reportAt(scopeKey, { busy: true });
          if (receipt) {
            if (outcome.operation === 'task.note') draftAt(scopeKey, { ...old, note: '' });
            else if (outcome.operation === 'task.transition') draftAt(scopeKey, { ...old, transition: undefined, reason: '' });
            else draftAt(scopeKey, undefined);
          }
          try {
            await storage.durable();
          } catch {
            draftAt(scopeKey, old);
            reportAt(scopeKey, { error: 'The save outcome is in Pending saves. The editor could not update its local draft.' });
            return undefined;
          }
          try {
            await ack(catalog, outcome.requestId, draft.id);
          } catch {
            reportAt(scopeKey, { error: 'The editor updated its draft. Pending saves could not be cleared.' });
            return undefined;
          }
          if (home<'catalog'>(CATALOG)?.key === catalog.key && taskLocation(catalog, location.get()).scopeKey === scopeKey) {
            if (creating && typeof recordId === 'string') {
              const destination = { mountId: catalog.mount.mountId, handleId: catalog.handle,
                sourceTabId: location.get().sourceTabId, recordId };
              reportAt(taskLocation(catalog, destination).scopeKey, { message: 'Saved to Gyldan.' });
              location.set(destination);
            }
            home<'refresh'>(READ_REFRESH)?.refresh(true);
          }
          reportAt(scopeKey, 'message' in outcome ? { error: outcome.message } : { message: 'Saved to Gyldan.' });
          return outcome.requestId;
        };
        const key = JSON.stringify([catalog.key, scopeKey, outcome.requestId]);
        return new Map([[TASK_SAVE_WORK, { key, reconcile }]]);
      },
    }),
    createAsyncValueTap({
      provides: TASK_RECONCILED, destinationParamGrips: [TASK_SAVE_WORK],
      requestKeyOf: params => params.get(TASK_SAVE_WORK)?.key,
      fetcher: (params, signal) => params.get(TASK_SAVE_WORK)?.reconcile(signal) ?? Promise.resolve(undefined),
    }),
    createFunctionTap<{ plan: typeof READ_PLAN }, {
      catalog: typeof CATALOG; location: typeof LOCATION; saved: typeof SAVED_TASKS;
    }>({
      provides: [READ_PLAN], homeParamGrips: [CATALOG, LOCATION, SAVED_TASKS],
      compute({ getHomeParam: get }) {
        const catalog = get<'catalog'>(CATALOG);
        if (!catalog) return new Map();
        const link = get<'location'>(LOCATION);
        const { selected, scopeKey, scopeMatches } = taskLocation(catalog, link);
        const current = get<'saved'>(SAVED_TASKS);
        const count = current?.pages?.[scopeKey] ?? 1;
        const plan: ReadPlan = { summary: { request: summary } };
        if (selected) {
          plan.task = { request: { op: 'task.get', args: { record_id: selected } } };
          plan.history = { request: { op: 'task.history', args: { record_id: selected } }, rows: 'events', pages: count };
        } else if (scopeMatches && !recordTool && !link?.create) {
          const hide = current?.hide;
          plan.list = { request: { op: 'task.list', args: { order: 'title', ...(hide ? { hide_obsolete: true } : {}) } },
            rows: 'tasks', pages: count };
        }
        return new Map([[READ_PLAN, plan]]);
      },
    }),
    createFunctionTap<{ view: typeof TASK; intent: typeof TASK_INTENT; more: typeof TASK_MORE; report: typeof TASK_REPORT }, {
      catalog: typeof CATALOG; location: typeof LOCATION; saved: typeof SAVED_TASKS; reports: typeof TASK_REPORTS;
      result: typeof READ_RESULT; locationModifier: typeof LOCATION_MODIFIER; send: typeof WRITE; refresh: typeof READ_REFRESH;
      status: typeof READ_STATUS;
      reconciled: typeof TASK_RECONCILED; pending: typeof EDITOR_PENDING; receipts: typeof EDITOR_RECEIPTS; rejections: typeof EDITOR_REJECTIONS;
      openRecord: typeof OPEN_RECORD_LINK; open: typeof DESKTOP_OPEN_TOOL; reveal: typeof DESKTOP_RETARGET_TAB;
      windows: typeof DESKTOP_WINDOWS; desktop: typeof DESKTOP_CURRENT;
      picker: typeof TASK_PICKER; choices: typeof TASK_CHOICES;
    }>({
      provides: [TASK, TASK_INTENT, TASK_MORE, TASK_REPORT],
      homeParamGrips: [CATALOG, LOCATION, LOCATION_MODIFIER, SAVED_TASKS, TASK_REPORTS, READ_RESULT, WRITE, READ_REFRESH, READ_STATUS,
        TASK_RECONCILED, EDITOR_PENDING, EDITOR_RECEIPTS, EDITOR_REJECTIONS, OPEN_RECORD_LINK, DESKTOP_OPEN_TOOL,
        DESKTOP_RETARGET_TAB, DESKTOP_WINDOWS, DESKTOP_CURRENT, TASK_PICKER, TASK_CHOICES],
      compute({ getHomeParam: get }) {
        const catalog = get<'catalog'>(CATALOG);
        if (!catalog) return new Map();
        const loc = get<'location'>(LOCATION);
        const { selected, creating, scopeKey, scopeMatches } = taskLocation(catalog, loc);
        const recordView = recordTool || Boolean(loc?.create || loc?.recordId);
        const current = get<'saved'>(SAVED_TASKS) ?? {};
        const data = get<'result'>(READ_RESULT);
        const row = taskFrom(data, selected);
        const writable = data?.summary?.read_only === false;
        const project = (data?.summary?.project as { title?: string } | undefined)?.title;
        const blankRole = catalog.mount.roles[0]?.id ?? '';
        const draft = restoreTaskFields(current.drafts?.[scopeKey], row);
        const editFields = readTaskFields(row?.edit_fields);
        const active = get<'picker'>(TASK_PICKER);
        const activePicker = active?.scope === scopeKey && draft && row?.editable ? active : undefined;
        const resultChoices = get<'choices'>(TASK_CHOICES);
        const choices = activePicker && resultChoices?.key === pickerKey(catalog, activePicker) ? resultChoices : undefined;
        const location = get<'locationModifier'>(LOCATION_MODIFIER);
        const modifier = get<'send'>(WRITE);
        const refresh = get<'refresh'>(READ_REFRESH);
        const openRecord = get<'openRecord'>(OPEN_RECORD_LINK);
        const recovering = [...(get<'pending'>(EDITOR_PENDING) ?? []), ...(get<'receipts'>(EDITOR_RECEIPTS) ?? []),
          ...(get<'rejections'>(EDITOR_REJECTIONS) ?? [])].some(item => item.origin === draft?.id);
        function update(next: Partial<Saved>) { saved.set({ ...saved.get(), ...next }); }
        const say = (report: Report) => reportAt(scopeKey, report);
        function showList() {
          if (!recordTool) { location?.set({}); return; }
          const layout = get<'windows'>(DESKTOP_WINDOWS) ?? [];
          const desktop = get<'desktop'>(DESKTOP_CURRENT) ?? 1;
          const listTabs = layout.filter(frame => {
            const foundation = layout.find(item => item.id === frame.dock?.foundation) ?? frame;
            return foundation.desktop === desktop || foundation.sticky;
          }).flatMap(frame => frame.tabs).filter(tab => tab.facet === TOOL.tasks && !tab.params?.recordId && !tab.params?.create);
          const list = listTabs.find(tab => tab.id === loc?.sourceTabId) ?? listTabs.at(-1);
          if (list) get<'reveal'>(DESKTOP_RETARGET_TAB)?.(list.id, list.params ?? {});
          else get<'open'>(DESKTOP_OPEN_TOOL)?.({ toolId: TOOL.tasks });
        }
        function openTask(recordId?: string) {
          openRecord?.({ toolId: TOOL.taskRecord, recordId, sourceTabId: recordTool ? loc?.sourceTabId : tabId });
        }
        function more() {
          if (!scopeMatches || !openHere()) return;
          const pages = saved.get()?.pages ?? {};
          update({ pages: { ...pages, [scopeKey]: (pages[scopeKey] ?? 1) + 1 } });
        }
        function openHere() {
          return get<'catalog'>(CATALOG)?.key === catalog?.key && (!location || taskLocation(catalog!, location.get()).scopeKey === scopeKey);
        }
        function dispatch(intent: Intent) {
          if (!openHere() || reports.get()?.[scopeKey]?.busy) return;
          say({});
          const latest = restoreTaskFields(saved.get()?.drafts?.[scopeKey], row) ?? (creating ? newDraft(blankRole) : undefined);
          if (intent.kind === 'filter') {
            if (!recordView && scopeMatches) update({ hide: intent.value, pages: { ...saved.get()?.pages, [scopeKey]: 1 } });
            return;
          }
          if (intent.kind === 'uuid') { update({ openId: intent.value }); return; }
          if (intent.kind === 'open' || intent.kind === 'open-id') {
            const id = intent.kind === 'open' ? intent.id : saved.get()?.openId?.trim();
            if (typeof id === 'string' && uuid.test(id)) openTask(id.toLowerCase());
            else say({ error: 'Enter a record UUID.' });
            return;
          }
          switch (intent.kind) {
            case 'back': showList(); return;
            case 'new': if (writable && scopeMatches) openTask(); return;
            case 'edit':
              picker.set(undefined);
              if (row) draftAt(scopeKey, newDraft(row.role_id ?? blankRole, row));
              return;
          }
          if (!latest || !scopeMatches) return;
          if (intent.kind === 'cancel' || intent.kind === 'done') {
            picker.set(undefined);
            draftAt(scopeKey, undefined);
            if (creating) { location?.set({}); showList(); }
            void storage.durable().catch(() => say({ error: 'The local draft could not be cleared from IndexedDB.' }));
            return;
          }
          if (recovering) {
            say({ error: 'An earlier attempt is awaiting a receipt. Use Pending saves to recover it.' });
            return;
          }
          switch (intent.kind) {
            case 'reload':
              picker.set(undefined);
              if (row) draftAt(scopeKey, newDraft(row.role_id ?? blankRole, row));
              refresh?.refresh(true);
              return;
            case 'input': draftAt(scopeKey, { ...latest, [intent.field]: intent.value }); return;
            case 'review': draftAt(scopeKey, { ...latest, review: intent.value }); return;
            case 'status':
              if (dirty(latest) || (intent.value && !row?.status_actions?.includes(intent.value))) {
                say({ error: 'Save task details first and choose an available status.' });
              } else draftAt(scopeKey, { ...latest, transition: intent.value, reason: '' });
              return;
          }
          if ('field' in intent) {
            const definition = editFields.find(field => field.name === intent.field);
            const value = latest.fields?.[intent.field];
            if (!row?.editable || !definition || definition.blocked || value === undefined) return;
            const change = (next: typeof value) => draftAt(scopeKey, { ...latest, fields: { ...latest.fields, [intent.field]: next } });
            if (intent.kind === 'field-text') {
              if (typeof value === 'string') change(intent.value);
              return;
            }
            if (typeof value === 'string') return;
            const current = picker.get();
            const browsing = current?.scope === scopeKey && current.field === intent.field ? current : undefined;
            const options = browsing && choices?.key === pickerKey(catalog!, browsing) ? choices : undefined;
            switch (intent.kind) {
              case 'reference-picker':
                picker.set(browsing ? undefined : { scope: scopeKey, field: intent.field, search: '', cursors: [] });
                return;
              case 'reference-search': if (browsing) picker.set({ ...browsing, search: intent.value, cursors: [] }); return;
              case 'reference-next': if (browsing && options?.next) picker.set({ ...browsing, cursors: [...browsing.cursors, options.next] }); return;
              case 'reference-previous': if (browsing) picker.set({ ...browsing, cursors: browsing.cursors.slice(0, -1) }); return;
              case 'reference-add': {
                const chosen = options?.items.find(option => option.id === intent.id);
                if (chosen && !value.some(item => item.id === intent.id)) change([...value, chosen]);
                return;
              }
              case 'reference-remove': change(value.filter(item => item.id !== intent.id)); return;
              case 'reference-move': {
                const index = value.findIndex(item => item.id === intent.id);
                const target = index + intent.direction;
                if (index < 0 || target < 0 || target >= value.length) return;
                const next = [...value];
                [next[index], next[target]] = [next[target], next[index]];
                change(next);
                return;
              }
            }
          }
          const request = taskCommand(intent.kind, latest, row, creating, writable);
          if (typeof request === 'string') { say({ error: request }); return; }
          if (!request || !modifier || !catalog) return;
          say({ busy: true });
          picker.set(undefined);
          draftAt(scopeKey, latest);
          void modifier(catalog, request, latest.id).then(() => {
            if (reports.get()?.[scopeKey]?.busy) say({});
          }).catch(error => {
            say({ error: error instanceof Error ? error.message : String(error) });
          });
        }
        const status = get<'status'>(READ_STATUS)?.state;
        const awaitingHistory = Boolean(selected && catalog.watchHistory && (current.pages?.[scopeKey] ?? 1) === 1 && !data?.history);
        const view = Object.freeze({
          selected, creating, writable, project, handleLabel: (data?.summary?.handle as { label?: string } | undefined)?.label,
          mountId: catalog.mount.mountId, detailsDirty: Boolean(draft && dirty(draft)), task: row, hide: current.hide ?? false, openId: current.openId ?? '',
          presentation: presentRecord(row, openRecord && ((kind, id) => openRecord({
            toolId: kind === 'task' ? TOOL.taskRecord : TOOL.documentRecord, recordId: id, sourceTabId: loc?.sourceTabId,
          }))),
          editFields: editFields.filter(field => field.blocked || draft?.fields?.[field.name] !== undefined)
            .map(field => ({ ...field, value: draft?.fields?.[field.name] ?? field.value })),
          picker: activePicker && { field: activePicker.field, search: activePicker.search,
            previous: activePicker.cursors.length > 0, choices },
          draft: draft ? Object.freeze({ ...draft, baseline: draft.baseline && Object.freeze({ ...draft.baseline }) })
            : creating ? newDraft(blankRole) : undefined,
          recordView, scopeMatches, originalHandle: loc?.handleId, originalMount: loc?.mountId,
          tasks: data?.list && (data.list.tasks as Task[] | undefined ?? []),
          moreTasks: Boolean(data?.list?.next_after),
          history: data?.history?.events as History[] | undefined ?? [],
          moreHistory: Boolean(data?.history?.next_after),
          historyLoading: awaitingHistory && (status?.type === 'loading' || status?.type === 'stale-while-revalidate'),
          historyFailed: awaitingHistory && status?.type === 'error',
          loadError: status?.type === 'error' ? status.error.message : undefined,
          retry: refresh && (() => refresh.retry(true)),
          refresh: refresh && (() => refresh.refresh(true)),
        });
        const report = scopeMatches ? get<'reports'>(TASK_REPORTS)?.[scopeKey] ?? {} : {};
        return new Map<typeof TASK | typeof TASK_INTENT | typeof TASK_MORE | typeof TASK_REPORT,
          typeof view | typeof dispatch | typeof more | Report>([[TASK, view], [TASK_INTENT, dispatch], [TASK_MORE, more], [TASK_REPORT, report]]);
      },
    }),
  ];
}
function taskCommand(kind: 'save' | 'save-status' | 'add-note', draft: Draft, task: Task | undefined,
  creating: boolean, writable: boolean): (GyldRequest & { request_id: string }) | string | undefined {
  const request = { v: 1, request_id: crypto.randomUUID() } as const;
  if (kind === 'save') {
    const detailsChanged = creating || draft.title !== draft.baseline?.title || draft.instructions !== draft.baseline?.instructions;
    if (detailsChanged && (!draft.title.trim() || !draft.instructions.trim())) return 'Enter a title and instructions.';
    const details = { title: draft.title.trim(), instructions: draft.instructions };
    if (creating) {
      if (!writable || !uuid.test(draft.role)) return 'Choose a role for the new task.';
      return { ...request, op: 'task.create', args: { ...details, role_id: draft.role, review_required: draft.review } };
    }
    if (!task?.editable || !draft.baseline) return undefined;
    const fields = taskFieldChanges(draft.baseline.fields, draft.fields);
    const changedFields = Object.keys(fields).length > 0;
    if (!detailsChanged && !changedFields) return undefined;
    return { ...request, op: 'task.update', args: { record_id: task.id, expected_revision: draft.baseline.revision,
      ...(detailsChanged ? details : {}), ...(changedFields ? { fields } : {}) } };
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
