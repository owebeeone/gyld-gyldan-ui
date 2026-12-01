import { defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, DESKTOP_TAB_LINKS } from '@grythjs/plugin-api';
import { createAtomValueTap, createAsyncValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, readCatalogPlan, type CatalogData, type ReadPlan } from '../catalog-reads';
import { ACKNOWLEDGE_SAVE, EDITOR_PENDING, EDITOR_RECEIPTS, EDITOR_REJECTIONS, WRITE, type Receipt } from '../catalog-writes';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { catalogMatchesLocation, LOCATION, LOCATION_MODIFIER, TOOL } from '../tool-links';
import { OPEN_RECORD_LINK } from '../record-navigation-taps';
import { GyldCommandError, type DocumentSectionDraft, type GyldRequest, type RequirementDraft, type RequirementUpdate } from '../live-stream';
import type { RecordPresence } from '../record-handles';
import { isRequirementPriority, type RequirementPriorityDefinition } from '../requirement-priority';
import { presentRecord, type RecordPresentation } from '../record-presentation';

export type Concept = 'Document' | 'RequirementsDocument' | 'Design' | 'PlanDocument' | 'InstructionsDocument' | 'NoteDocument';
export const types: Record<Concept, string> = {
  Document: 'Document', RequirementsDocument: 'Requirements', Design: 'Design', PlanDocument: 'Plan',
  InstructionsDocument: 'Instructions', NoteDocument: 'Note',
};
export type Row = RecordPresence & {
  id: string; title?: string; description?: string; body?: string; revision: string; concept?: Concept; editable?: boolean;
  sectioned?: boolean; requirement_priority?: RequirementPriorityDefinition;
};
type Requirement = RecordPresence & { id: string; revision: string; statement: string | null;
  acceptance_criteria: string | null; priority: string | null; status?: string | null };
type DocumentValues = { title: string; description: string; body: string };
type Request = GyldRequest & { request_id: string };
type Recovery = { kind: 'conflict' | 'confirmed' };
export type Draft = {
  id: string; title: string; description: string; body: string; concept: Concept; sections: DocumentSectionDraft[];
  revision?: string; sectionRevision?: string; sectioned: boolean; requirements: RequirementDraft[];
  baseline?: DocumentValues; linked?: Readonly<Record<string, RequirementUpdate>>; attempt?: Request; recovery?: Recovery; applied?: Receipt; acceptLatest?: boolean; requirement?: RequirementUpdate;
};
type Persisted = Readonly<Record<string, Draft | undefined>>;
export type Report = Readonly<{ error?: string; busy?: boolean; message?: string; requirement?: string }>;
type RequirementRow = { record: Requirement; values: RequirementDraft; stale: boolean; validPriority: boolean };
export type DocumentView = Readonly<{ row?: Row; selected?: string; canWrite: boolean; newDocument: boolean;
  title: string; mount: string; presentation?: RecordPresentation; sections: DocumentSectionDraft[];
  requirements: (Requirement & { display?: RecordPresentation })[];
  requirementRows: RequirementRow[]; missingRequirements: string[]; dirty: boolean; staleDocument: boolean;
  priority?: RequirementPriorityDefinition; locked: boolean; wrongHandle: boolean; loadError?: string; retry?: () => void }>;
export type Intent =
  | { kind: 'back' | 'edit' | 'cancel' | 'save' | 'add-section' | 'add-requirement' | 'reload' | 'reset-document' }
  | { kind: 'reset-requirement'; id: string }
  | { kind: 'field'; name: 'title' | 'body' | 'description'; value: string }
  | { kind: 'type'; value: Concept }
  | { kind: 'section'; index: number; field: 'section_number' | 'title' | 'body'; value: string }
  | { kind: 'remove-section' | 'add-diagram' | 'remove-requirement'; index: number }
  | { kind: 'diagram'; index: number; diagram: number; source: string }
  | { kind: 'remove-diagram'; index: number; diagram: number }
  | { kind: 'requirement'; index: number; field: keyof RequirementDraft; value: string }
  | { kind: 'requirement-field'; id: string; field: keyof RequirementDraft; value: string };

const DOCUMENT_DRAFTS = defineGrip<Persisted>('Gyld.Documents.Stored');
export const DOCUMENT_VIEW = defineGrip<DocumentView | undefined>('Gyld.Documents.View');
export const DOCUMENT_DRAFT = defineGrip<Draft | undefined>('Gyld.Documents.Draft');
export const DOCUMENT_INTENT = defineGrip<(intent: Intent) => void>('Gyld.Documents.Intent');
export const DOCUMENT_REPORT = defineGrip<Report>('Gyld.Documents.Report', {});
const DOCUMENT_REPORTS = defineGrip<Readonly<Record<string, Report>>>('Gyld.Documents.Reports', {});
export const DOCUMENT_UUID = defineGrip<string>('Gyld.Documents.OpenId', '');
const DOCUMENT_PAGES = defineGrip<Readonly<Record<string, number>>>('Gyld.Documents.Pages');
export const MORE_DOCUMENTS = defineGrip<() => void>('Gyld.Documents.More');
export const LEGACY_DOCUMENT = defineGrip<boolean>('Gyld.Documents.LegacyRecord', false);
export const DOCUMENT_LIST_ERROR = defineGrip<string>('Gyld.Documents.ListError', '');
type ListIntent = { kind: 'open' | 'uuid'; value: string } | { kind: 'new' | 'open-id' };
export const DOCUMENT_LIST_INTENT = defineGrip<(intent: ListIntent) => void>('Gyld.Documents.ListIntent');
export const DOCUMENT_LIST = defineGrip<Readonly<{
  mount: string; title: string; writable: boolean; rows?: Row[]; next: boolean; loadError?: string; refresh?: () => void;
}> | undefined>('Gyld.Documents.List');
const pageDemand = { ...editorDraft, glade_id: { id: 'gyld.viewer.documents.pages' } };
const DIAGRAM_SOURCES = defineGrip<string[]>('Gyld.Documents.DiagramSources');
export const DIAGRAMS = defineGrip<Readonly<Record<string, { url?: string; error?: string }>>>('Gyld.Documents.Preview');
const CONFIRM_DOCUMENT = defineGrip<Readonly<{ key: string; reconcile: (signal: AbortSignal) => Promise<boolean> }> | undefined>('Gyld.Documents.Confirmation');
export const DOCUMENT_SYNC = defineGrip<boolean>('Gyld.Documents.Sync');
const emptyRequirement: Required<RequirementDraft> = { statement: '', acceptance_criteria: '', priority: '' };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const numbered = /^[1-9]\d*(?:\.[1-9]\d*)*$/;
function values(row?: Row | Draft): DocumentValues {
  return { title: row?.title ?? '', description: row?.description ?? '', body: row?.body ?? '' };
}
function requirementValues(requirement: Requirement): Required<RequirementDraft> {
  return { statement: requirement.statement ?? '', acceptance_criteria: requirement.acceptance_criteria ?? '', priority: requirement.priority ?? '' };
}
function documentPlan(id: string): ReadPlan {
  const args = { record_id: id };
  return {
    document: { request: { op: 'document.get', args } },
    sections: { request: { op: 'document.sections', args }, rows: 'items', pages: 'all',
      when: { result: 'document', field: 'sectioned', value: true } },
    requirements: { request: { op: 'document.requirements', args }, rows: 'items', pages: 'all',
      when: { result: 'document', field: 'concept', value: 'RequirementsDocument' },
      argsFrom: { expected_revision: { result: 'document', field: 'revision' } } },
  };
}
function linkedRequirements(data: CatalogData | undefined, row: Row): Requirement[] | undefined {
  if (row.concept !== 'RequirementsDocument') return [];
  const response = data?.requirements;
  if (!row.revision || response?.document_revision !== row.revision || !Array.isArray(response.items) || response.next_after !== null) return;
  const seen = new Set();
  for (const item of response.items) {
    if (typeof item?.id !== 'string' || !uuid.test(item.id) || seen.has(item.id) || typeof item.revision !== 'string' || !item.revision.trim()
        || ['statement', 'acceptance_criteria', 'priority'].some(field => item[field] !== null && typeof item[field] !== 'string')) return;
    seen.add(item.id);
  }
  return response.items as Requirement[];
}
function draftFor(row?: Row, sections: DocumentSectionDraft[] = [], sectionRevision?: string): Draft {
  const fields = values(row);
  return {
    id: crypto.randomUUID(), ...fields, baseline: row ? fields : undefined,
    concept: row?.concept ?? 'Document', sectioned: row?.sectioned ?? row?.concept !== 'RequirementsDocument',
    sections: structuredClone(sections), requirements: [], revision: row?.revision, sectionRevision,
  };
}

export function documentListTaps(storage: IndexedViewer, tabId: string, params?: Record<string, unknown>): Tap[] {
  if (params?.create === true || typeof params?.recordId === 'string' && params.recordId) {
    return [createAtomValueTap(LEGACY_DOCUMENT, { initial: true }), ...documentRecordTaps(storage, tabId)];
  }
  const pages = glialTap({ binder: storage.binder, decl: pageDemand, grip: DOCUMENT_PAGES,
    fill: { domain: storage.slot(tabId), key: 'documents-list' } });
  const input = createAtomValueTap(DOCUMENT_UUID, { initial: '' });
  const error = createAtomValueTap(DOCUMENT_LIST_ERROR, { initial: '' });
  return [pages as unknown as Tap, input, error,
    createFunctionTap<{ plan: typeof READ_PLAN }, { catalog: typeof CATALOG; pages: typeof DOCUMENT_PAGES }>({
      provides: [READ_PLAN],
      homeParamGrips: [CATALOG, DOCUMENT_PAGES],
      compute({ getHomeParam: home }) {
        const catalog = home<'catalog'>(CATALOG);
        if (!catalog) return new Map([[READ_PLAN, {}]]);
        const scope = JSON.stringify([catalog.mount.mountId, catalog.handle]);
        const count = home<'pages'>(DOCUMENT_PAGES)?.[scope] ?? 1;
        const plan: ReadPlan = {
          summary: { request: { op: 'workspace.get', args: {} } },
          list: { request: { op: 'workspace.list', args: { view: 'documents' } }, rows: 'items', pages: count },
        };
        return new Map([[READ_PLAN, plan]]);
      },
    }),
    createFunctionTap<{ more: typeof MORE_DOCUMENTS; state: typeof DOCUMENT_LIST; intent: typeof DOCUMENT_LIST_INTENT }, {
      catalog: typeof CATALOG; data: typeof READ_RESULT; open: typeof OPEN_RECORD_LINK;
      status: typeof READ_STATUS; refresh: typeof READ_REFRESH;
    }>({
      provides: [MORE_DOCUMENTS, DOCUMENT_LIST, DOCUMENT_LIST_INTENT],
      homeParamGrips: [CATALOG, READ_RESULT, OPEN_RECORD_LINK, READ_STATUS, READ_REFRESH],
      compute({ getHomeParam: home }) {
        const catalog = home<'catalog'>(CATALOG);
        if (!catalog) return new Map([[DOCUMENT_LIST, undefined]]);
        const scope = JSON.stringify([catalog.mount.mountId, catalog.handle]);
        const data = home<'data'>(READ_RESULT);
        const status = home<'status'>(READ_STATUS)?.state;
        const refresh = home<'refresh'>(READ_REFRESH);
        const state = { mount: catalog.mount.mountId, title: (data?.summary?.handle as { label?: string } | undefined)?.label ?? catalog.mount.label,
          writable: data?.summary?.read_only === false, rows: data?.list?.items as Row[] | undefined, next: Boolean(data?.list?.next_after),
          loadError: status?.type === 'error' || status?.type === 'stale-with-error' ? status.error.message : undefined,
          refresh: refresh && (() => refresh.refresh(true)) };
        const more = () => {
          if (home<'catalog'>(CATALOG)?.key !== catalog.key || !state.next) return;
          const prior = pages.get() ?? {};
          pages.set({ ...prior, [scope]: (prior[scope] ?? 1) + 1 });
        };
        const intent = (intent: ListIntent) => {
          if (home<'catalog'>(CATALOG)?.key !== catalog.key) return;
          error.set('');
          if (intent.kind === 'uuid') { input.set(intent.value); return; }
          const open = home<'open'>(OPEN_RECORD_LINK);
          if (intent.kind === 'new') { if (state.writable) open?.({ toolId: TOOL.documentRecord, sourceTabId: tabId }); return; }
          const id = intent.kind === 'open' ? intent.value : input.get().trim();
          if (uuid.test(id)) open?.({ toolId: TOOL.documentRecord, recordId: id.toLowerCase(), sourceTabId: tabId });
          else error.set('Enter a document UUID.');
        };
        return new Map<typeof MORE_DOCUMENTS | typeof DOCUMENT_LIST | typeof DOCUMENT_LIST_INTENT,
          typeof more | typeof state | typeof intent>([[MORE_DOCUMENTS, more],
            [DOCUMENT_LIST, state], [DOCUMENT_LIST_INTENT, intent]]);
      },
    })];
}

export function documentRecordTaps(storage: IndexedViewer, tabId: string): Tap[] {
  const drafts = glialTap({ binder: storage.binder, decl: editorDraft, grip: DOCUMENT_DRAFTS,
    fill: { domain: storage.slot(tabId), key: 'documents' } });
  const reports = createAtomValueTap(DOCUMENT_REPORTS, { initial: {} });
  return [
    drafts as unknown as Tap, reports,
    createFunctionTap<{ plan: typeof READ_PLAN }, { catalog: typeof CATALOG; location: typeof LOCATION }>({
      provides: [READ_PLAN], homeParamGrips: [CATALOG, LOCATION],
      compute({ getHomeParam: home }) {
        const catalog = home<'catalog'>(CATALOG);
        const link = home<'location'>(LOCATION);
        if (!catalog || !catalogMatchesLocation(link, catalog)) return new Map([[READ_PLAN, {}]]);
        const id = link?.recordId;
        const plan: ReadPlan = { summary: { request: { op: 'workspace.get', args: {} } } };
        if (id) {
          Object.assign(plan, documentPlan(id));
        }
        return new Map([[READ_PLAN, plan]]);
      },
    }),
    createFunctionTap<{ view: typeof DOCUMENT_VIEW; draft: typeof DOCUMENT_DRAFT; intent: typeof DOCUMENT_INTENT; diagrams: typeof DIAGRAM_SOURCES; report: typeof DOCUMENT_REPORT;
      confirmation: typeof CONFIRM_DOCUMENT }, {
      catalog: typeof CATALOG; location: typeof LOCATION; locationModifier: typeof LOCATION_MODIFIER;
      result: typeof READ_RESULT; drafts: typeof DOCUMENT_DRAFTS; write: typeof WRITE; refresh: typeof READ_REFRESH;
      status: typeof READ_STATUS;
      pending: typeof EDITOR_PENDING; receipts: typeof EDITOR_RECEIPTS; rejections: typeof EDITOR_REJECTIONS;
      acknowledge: typeof ACKNOWLEDGE_SAVE; reports: typeof DOCUMENT_REPORTS;
      open: typeof DESKTOP_OPEN_TOOL; retarget: typeof DESKTOP_RETARGET_TAB; tabs: typeof DESKTOP_TAB_LINKS;
      openRecord: typeof OPEN_RECORD_LINK;
    }>({
      provides: [DOCUMENT_VIEW, DOCUMENT_DRAFT, DOCUMENT_INTENT, DIAGRAM_SOURCES, DOCUMENT_REPORT, CONFIRM_DOCUMENT],
      homeParamGrips: [CATALOG, LOCATION, LOCATION_MODIFIER, READ_RESULT, DOCUMENT_DRAFTS, WRITE, READ_REFRESH, READ_STATUS,
        EDITOR_PENDING, EDITOR_RECEIPTS, EDITOR_REJECTIONS, ACKNOWLEDGE_SAVE, DOCUMENT_REPORTS,
        DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, DESKTOP_TAB_LINKS, OPEN_RECORD_LINK],
      compute({ getHomeParam: home }) {
        const catalog = home<'catalog'>(CATALOG);
        if (!catalog) return new Map<typeof DOCUMENT_VIEW | typeof DOCUMENT_DRAFT | typeof CONFIRM_DOCUMENT, undefined>([
          [DOCUMENT_VIEW, undefined], [DOCUMENT_DRAFT, undefined], [CONFIRM_DOCUMENT, undefined],
        ]);
        const link = home<'location'>(LOCATION);
        const loc = home<'locationModifier'>(LOCATION_MODIFIER);
        const wrongHandle = !catalogMatchesLocation(link, catalog);
        const selected = wrongHandle ? undefined : link?.recordId;
        const creating = !wrongHandle && link?.create === true;
        const data = home<'result'>(READ_RESULT);
        const row = data?.document?.id === selected ? data?.document as Row | undefined : undefined;
        const sections = row ? (data?.sections?.items ?? []) as DocumentSectionDraft[] : [];
        const requirements = row ? linkedRequirements(data, row) : undefined;
        const sectionRevision = data?.sections?.revision as string | undefined;
        const canWrite = data?.summary?.read_only === false;
        const priority = row?.requirement_priority ?? data?.summary?.requirement_priority as RequirementPriorityDefinition | undefined;
        const scopeKey = (target: string | null) => JSON.stringify([catalog.mount.mountId, catalog.handle, target]);
        const scope = scopeKey(creating ? 'new' : selected ?? null);
        const currentReport = home<'reports'>(DOCUMENT_REPORTS)?.[scope] ?? {};
        const currentAttempt = (value?: Draft) => {
          if (!value?.attempt || value.applied || value.recovery || reports.get()[scope]?.busy) return value;
          const pending = home<'pending'>(EDITOR_PENDING);
          const requestId = value.attempt.request_id;
          return pending === undefined || pending.some(item => item.requestId === requestId)
            || home<'receipts'>(EDITOR_RECEIPTS)?.some(item => item.requestId === requestId)
            || home<'rejections'>(EDITOR_REJECTIONS)?.some(item => item.requestId === requestId)
            ? value : { ...value, attempt: undefined };
        };
        const draft = currentAttempt(home<'drafts'>(DOCUMENT_DRAFTS)?.[scope]);
        const active = draft ?? (creating ? draftFor() : undefined);
        const targetLabel = (data?.summary?.handle as { label?: string } | undefined)?.label ?? catalog.mount.label;
        const write = home<'write'>(WRITE);
        const refresh = home<'refresh'>(READ_REFRESH);
        const acknowledge = home<'acknowledge'>(ACKNOWLEDGE_SAVE);
        const openHere = () => {
          const now = loc?.get();
          const current = home<'catalog'>(CATALOG);
          return current?.key === catalog.key && catalogMatchesLocation(now, catalog)
            && now?.recordId === selected && (now?.create === true) === creating;
        };
        const say = (message: Report, destination = scope) => {
          reports.update(current => ({ ...current, [destination]: message }));
        };
        const navigate = (next?: string, create = false) => {
          loc?.set({ mountId: catalog.mount.mountId, handleId: catalog.handle, recordId: next, create, sourceTabId: link?.sourceTabId });
        };
        const back = () => {
          const source = home<'tabs'>(DESKTOP_TAB_LINKS)?.find(tab => tab.tabId === link?.sourceTabId && tab.toolId === TOOL.documents);
          const reveal = home<'retarget'>(DESKTOP_RETARGET_TAB);
          if (source && reveal) reveal(source.tabId, source.params ?? {});
          else home<'open'>(DESKTOP_OPEN_TOOL)?.({ toolId: TOOL.documents });
        };
        const persist = (next?: Draft) => drafts.set({ ...drafts.get(), [scope]: next });
        const currentDraft = () => drafts.get()?.[scope];

        async function freshEdit(id: string, previous: Draft, completed: ReadonlySet<string>, signal?: AbortSignal) {
          const fresh = await readCatalogPlan(catalog!, documentPlan(id), signal);
          const candidate = fresh.document;
          const record = candidate?.id === id && typeof candidate.revision === 'string' && candidate.revision.trim()
            ? { ...candidate, id, revision: candidate.revision } as Row : undefined;
          const linked = record && linkedRequirements(fresh, record);
          if (!record?.editable || !linked) throw new Error('Gyldan did not return a complete editable document.');
          const remaining = Object.fromEntries(Object.entries(requirementEdits(previous)).filter(([id]) => !completed.has(id)));
          const next = draftFor(record, (fresh.sections?.items ?? []) as DocumentSectionDraft[], fresh.sections?.revision as string | undefined);
          return { next: { ...next, id: previous.id, linked: remaining }, record, linked };
        }

        async function reconcile(current: Draft, receipt: Receipt, signal: AbortSignal) {
          const request = current.attempt;
          const id = receipt.records?.document;
          if (!request || receipt.request_id !== request.request_id || typeof id !== 'string' || !uuid.test(id) || !acknowledge) return false;
          const completed = new Set(requirementUpdates(request).map(update => update.record_id));
          say({ busy: true, message: 'Save confirmed. Refreshing document…' });
          try {
            if (!current.applied) {
              const next = !creating && current.concept === 'RequirementsDocument'
                ? await freshEdit(id, current, completed, signal) : undefined;
              signal.throwIfAborted();
              if (next && !current.acceptLatest && !matchesSavedValues(request, next.record, next.linked)) {
                throw new Error('The saved values changed again. Reload the document to continue.');
              }
              if (currentDraft()?.attempt?.request_id !== request.request_id) return false;
              persist({ ...(next?.next ?? current), attempt: request, applied: receipt });
            }
            await storage.durable();
            await acknowledge(catalog!, receipt.request_id, current.id);
            const latest = currentDraft();
            if (latest?.attempt?.request_id === request.request_id) {
              persist(latest.concept === 'RequirementsDocument' && !creating
                ? { ...latest, attempt: undefined, applied: undefined, acceptLatest: undefined, recovery: undefined } : undefined);
            }
            if (creating && openHere()) {
              say({});
              say({ message: 'Saved to Gyldan.' }, scopeKey(id));
              navigate(id);
            } else {
              say({ message: completed.size ? 'Document and requirements saved together.' : 'Document saved.' });
            }
            refresh?.refresh(true);
            return true;
          } catch (error) {
            if (signal.aborted) { say({}); return false; }
            const latest = currentDraft();
            if (latest?.attempt?.request_id === request.request_id) {
              persist({ ...latest, recovery: { kind: 'confirmed' } });
            }
            say({ error: `Save confirmed. ${errorText(error)}` });
            return false;
          }
        }

        function dispatch(intent: Intent) {
          if (intent.kind === 'back') { back(); return; }
          if (!openHere() || reports.get()[scope]?.busy) return;
          say({});
          if (intent.kind === 'edit') {
            if (row?.editable && requirements) persist(draftFor(row, sections, sectionRevision));
            return;
          }
          const current = currentAttempt(currentDraft()) ?? (creating ? draftFor() : undefined);
          if (!current) return;
          if (intent.kind === 'reload') {
            if (current.recovery?.kind === 'confirmed') {
              persist({ ...current, acceptLatest: true, recovery: undefined });
              return;
            }
            if (!selected || current.attempt) return;
            say({ busy: true });
            void freshEdit(selected, current, new Set()).then(({ next }) => {
              if (currentDraft()?.id !== current.id) return;
              const baseline = current.baseline;
              const keepsDocumentEdits = current.concept === 'RequirementsDocument' && baseline && !sameValues(values(current), baseline);
              const documentChanged = baseline && !sameValues(baseline, values(next));
              persist(keepsDocumentEdits ? { ...next, ...values(current), ...(documentChanged && { baseline, revision: current.revision }) } : next);
              refresh?.refresh(true);
              say({});
            }).catch(error => say({ error: errorText(error) }));
            return;
          }
          if (current.attempt || current.recovery) return;
          if (intent.kind === 'reset-requirement') {
            const { [intent.id]: _discarded, ...linked } = requirementEdits(current);
            persist({ ...current, linked, requirement: undefined });
            return;
          }
          if (intent.kind === 'reset-document') {
            if (row && requirements) persist({ ...current, ...values(row), baseline: values(row), revision: row.revision });
            return;
          }
          if (intent.kind === 'cancel') {
            persist();
            if (creating) { navigate(); back(); }
            return;
          }
          if (intent.kind === 'save') {
            if (!write || !canWrite || (!creating && (!row?.editable || !requirements))) return;
            const command = documentCommand(current, creating, selected, priority, requirements);
            if (typeof command === 'string') { say({ error: command }); return; }
            if ('error' in command) { say(command); return; }
            persist({ ...current, attempt: command });
            say({ busy: true });
            void write(catalog!, command, current.id).then(() => {
              if (currentDraft()?.attempt?.request_id === command.request_id) say({ message: 'Save confirmed. Refreshing document…' });
            }).catch(error => {
              const latest = currentDraft();
              if (latest?.attempt?.request_id !== command.request_id) return;
              const code = error instanceof GyldCommandError ? error.code : undefined;
              if (code !== 'outcome_unknown') {
                persist({ ...latest, attempt: undefined,
                  recovery: code === 'conflict' ? { kind: 'conflict' } : undefined });
              }
              say({ error: errorText(error) });
            });
            return;
          }
          const req = intent.kind === 'requirement-field' ? requirements?.find(item => item.id === intent.id) : undefined;
          persist(changeDraft(current, intent, req));
        }

        let confirmation: { key: string; reconcile: (signal: AbortSignal) => Promise<boolean> } | undefined;
        if (draft?.attempt && !draft.recovery) {
          const request = draft.attempt;
          const match = home<'receipts'>(EDITOR_RECEIPTS)?.find(entry => entry.origin === draft.id && entry.requestId === request.request_id);
          const receipt = draft.applied ?? match?.receipt;
          if (receipt) {
            confirmation = { key: JSON.stringify([catalog.key, request.request_id, draft.acceptLatest === true]),
              reconcile: signal => reconcile(draft, receipt, signal) };
          } else {
            const rejection = home<'rejections'>(EDITOR_REJECTIONS)?.find(entry => entry.origin === draft.id && entry.requestId === request.request_id);
            if (rejection && acknowledge) {
              confirmation = { key: JSON.stringify([catalog.key, rejection.requestId, 'rejected']), async reconcile() {
                persist({ ...draft, attempt: undefined, recovery: { kind: 'conflict' } });
                await storage.durable();
                await acknowledge(catalog, rejection.requestId, draft.id);
                say({ error: rejection.message });
                return true;
              } };
            }
          }
        }
        const edits = active ? requirementEdits(active) : {};
        const requirementRows = (requirements ?? []).map(record => ({ record, values: edits[record.id] ?? requirementValues(record),
          stale: edits[record.id] !== undefined && edits[record.id].expected_revision !== record.revision,
          validPriority: isRequirementPriority(edits[record.id]?.priority ?? record.priority ?? '', priority) }));
        const status = home<'status'>(READ_STATUS)?.state;
        const openRecord = home<'openRecord'>(OPEN_RECORD_LINK);
        const openReference = openRecord && ((kind: 'task' | 'document', id: string) => openRecord({
          toolId: kind === 'task' ? TOOL.taskRecord : TOOL.documentRecord, recordId: id, sourceTabId: link?.sourceTabId,
        }));
        const view: DocumentView = Object.freeze({ row, selected, canWrite, newDocument: creating, title: targetLabel, wrongHandle,
          mount: catalog.mount.mountId, presentation: presentRecord(row, openReference), sections, priority,
          requirements: (requirements ?? []).map(requirement => ({ ...requirement, display: presentRecord(requirement, openReference) })),
          requirementRows, missingRequirements: requirements ? Object.keys(edits).filter(id => !requirements.some(row => row.id === id)) : [],
          dirty: !!active && (!sameValues(values(active), active.baseline ?? values(row)) || Object.keys(edits).length > 0),
          staleDocument: !!active?.baseline && !!row && active.revision !== row.revision && !sameValues(active.baseline, values(row)),
          loadError: status?.type === 'error' || status?.type === 'stale-with-error' ? status.error.message : undefined,
          retry: refresh && (() => refresh.retry(true)),
          locked: !!active && (!!active.attempt || !!active.recovery || !canWrite || (!creating && !requirements)) });
        const sources = [...new Set((active?.sections ?? sections).flatMap(section =>
          section.diagrams.map(diagram => diagram.source).filter(source => source.trim())))];
        return new Map<typeof DOCUMENT_VIEW | typeof DOCUMENT_DRAFT | typeof DOCUMENT_INTENT | typeof DIAGRAM_SOURCES | typeof DOCUMENT_REPORT | typeof CONFIRM_DOCUMENT,
          DocumentView | Draft | typeof dispatch | string[] | Report | typeof confirmation>([
            [DOCUMENT_VIEW, view], [DOCUMENT_INTENT, dispatch], [DIAGRAM_SOURCES, sources], [CONFIRM_DOCUMENT, confirmation],
            [DOCUMENT_REPORT, currentReport], [DOCUMENT_DRAFT, active && structuredClone(active)],
          ]);
      },
    }),
    createAsyncValueTap({
      provides: DOCUMENT_SYNC, destinationParamGrips: [CONFIRM_DOCUMENT],
      requestKeyOf: params => params.get(CONFIRM_DOCUMENT)?.key,
      fetcher: (params, signal) => params.get(CONFIRM_DOCUMENT)!.reconcile(signal),
    }),
    createAsyncValueTap({
      provides: DIAGRAMS, destinationParamGrips: [DIAGRAM_SOURCES],
      requestKeyOf: params => {
        const sources = params.get(DIAGRAM_SOURCES);
        return sources?.length ? JSON.stringify(sources) : undefined;
      },
      fetcher: (params, signal) => renderDiagrams(params.get(DIAGRAM_SOURCES) ?? [], signal),
    }),
  ];
}
function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function sameValues<T extends object>(left: T, right: T) {
  return Object.entries(left).every(([key, value]) => value === right[key as keyof T]);
}

function requirementEdits(draft: Draft) {
  return draft.linked ?? (draft.requirement ? { [draft.requirement.record_id]: draft.requirement } : {});
}

function requirementUpdates(request: Request): readonly RequirementUpdate[] {
  const batch = request.args.requirement_updates as RequirementUpdate[] | undefined;
  const single = request.args.requirement_update as RequirementUpdate | undefined;
  return batch ?? (single ? [single] : []);
}

function matchesSavedValues(request: Request, row: Row, requirements: Requirement[]) {
  const expected = request.args;
  const fields = values(row);
  return fields.title === expected.title && fields.body === expected.body && fields.description === expected.description
    && requirementUpdates(request).every(update => {
      const record = requirements.find(item => item.id === update.record_id);
      return record && sameValues(requirementValues(record), {
        statement: update.statement, acceptance_criteria: update.acceptance_criteria, priority: update.priority,
      });
    });
}

function changeDraft(draft: Draft, intent: Intent, req?: Requirement): Draft {
  switch (intent.kind) {
    case 'field': return { ...draft, [intent.name]: intent.value };
    case 'type': return { ...draft, concept: intent.value, sectioned: intent.value !== 'RequirementsDocument',
      requirements: intent.value === 'RequirementsDocument' && !draft.requirements.length ? [emptyRequirement] : draft.requirements };
    case 'add-section': return { ...draft, sections: [...draft.sections, {
      section_number: String(Math.max(0, ...draft.sections.map(section => Number(section.section_number.split('.')[0]) || 0)) + 1),
      title: '', body: '', diagrams: [],
    }] };
    case 'remove-section': return { ...draft, sections: draft.sections.filter((_, index) => index !== intent.index) };
    case 'section': case 'add-diagram': case 'diagram': case 'remove-diagram':
      return { ...draft, sections: draft.sections.map((section, index) => {
        if (index !== intent.index) return section;
        if (intent.kind === 'section') return { ...section, [intent.field]: intent.value };
        if (intent.kind === 'add-diagram') return { ...section, diagrams: [...section.diagrams, { format: 'graphviz-dot', source: '' }] };
        if (intent.kind === 'remove-diagram') return { ...section, diagrams: section.diagrams.filter((_, i) => i !== intent.diagram) };
        if (intent.kind !== 'diagram') return section;
        return { ...section, diagrams: section.diagrams.map((diagram, i) => i === intent.diagram ? { ...diagram, source: intent.source } : diagram) };
      }) };
    case 'add-requirement': return { ...draft, requirements: [...draft.requirements, emptyRequirement] };
    case 'remove-requirement': return { ...draft, requirements: draft.requirements.filter((_, index) => index !== intent.index) };
    case 'requirement': return { ...draft, requirements: draft.requirements.map((item, index) =>
      index === intent.index ? { ...item, [intent.field]: intent.value } : item) };
    case 'requirement-field': {
      if (!req) return draft;
      const original = requirementValues(req);
      const linked = { ...requirementEdits(draft) };
      const next = { ...(linked[req.id] ?? { ...original, record_id: req.id, expected_revision: req.revision }), [intent.field]: intent.value };
      if (next.expected_revision === req.revision && sameValues(original, next)) delete linked[req.id];
      else linked[req.id] = next;
      return { ...draft, requirement: undefined, linked };
    }
    default: return draft;
  }
}

function documentCommand(draft: Draft, create: boolean, id?: string, priority?: RequirementPriorityDefinition,
  requirements?: Requirement[]): Request | string | { error: string; requirement: string } {
  const title = draft.title.trim();
  if (!title) return 'Enter a document title.';
  if (draft.sectioned) {
    const ids = new Set(draft.sections.map(section => section.section_number));
    if (ids.size !== draft.sections.length || [...ids].some(number => !numbered.test(number)
        || (number.includes('.') && !ids.has(number.slice(0, number.lastIndexOf('.')))))) {
      return 'Use unique section numbers and add a parent for each subsection.';
    }
  }
  const args: GyldRequest['args'] = { title, body: draft.body, description: draft.description };
  const request = { v: 1, request_id: crypto.randomUUID() } as const;
  if (draft.concept === 'RequirementsDocument' && !draft.description.trim()) return 'Describe what the requirements are for.';
  if (create) {
    args.concept = draft.concept;
    if (draft.concept === 'RequirementsDocument') {
      if (!draft.requirements.length || draft.requirements.some(req => !req.statement.trim() || !req.acceptance_criteria.trim())) {
        return 'Enter a description and complete each requirement.';
      }
      if (priority && draft.requirements.some(req => !isRequirementPriority(req.priority ?? '', priority))) return 'Choose a valid priority for each requirement.';
      args.requirements = draft.requirements.map(({ priority, ...fields }) => ({ ...fields, ...(priority ? { priority } : {}) }));
    } else if (draft.sections.length) args.sections = draft.sections;
    return { ...request, op: 'document.create', args };
  }
  if (!id || !draft.revision) return 'Open an editable document first.';
  const edits = Object.values(requirementEdits(draft)).sort((a, b) => a.record_id.localeCompare(b.record_id));
  for (const requirement of edits) {
    const record = requirements?.find(item => item.id === requirement.record_id);
    const target = requirement.record_id;
    if (!record || draft.concept !== 'RequirementsDocument') return { error: 'A draft requirement is no longer linked.', requirement: target };
    if (!requirement.statement.trim() || !requirement.acceptance_criteria.trim()) {
      return { error: 'Complete this requirement. Nothing was saved.', requirement: target };
    }
    if (!isRequirementPriority(requirement.priority, priority)) {
      return { error: 'Choose a priority accepted by the current concept. Nothing was saved.', requirement: target };
    }
  }
  if (edits.length) args.requirement_updates = edits;
  if (draft.sectioned && draft.sectionRevision) args.section_edit = { expected_revision: draft.sectionRevision, items: draft.sections };
  return { ...request, op: 'document.update', args: { ...args, record_id: id, expected_revision: draft.revision } };
}

async function renderDiagrams(sources: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('../graphviz/render.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Record<string, { url?: string; error?: string }>>((resolve, reject) => {
      const output: Record<string, { url?: string; error?: string }> = {};
      let pending = sources.length;
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      worker.onmessage = ({ data }: MessageEvent<{ id: number; svg?: string; error?: string }>) => {
        output[sources[data.id]] = data.svg ? { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}` } : { error: data.error };
        if (--pending === 0) { signal.removeEventListener('abort', stop); resolve(output); }
      };
      worker.onerror = error => { signal.removeEventListener('abort', stop); reject(Error(error.message)); };
      sources.forEach((source, id) => worker.postMessage({ source, id }));
    });
  } finally { worker.terminate(); }
}
