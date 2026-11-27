import { defineGrip } from '@grythjs/plugin-api';
import { createAtomValueTap, createAsyncValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, type ReadPlan } from '../catalog-reads';
import { WRITE } from '../catalog-writes';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { LOCATION, LOCATION_MODIFIER, recordAt } from '../tool-links';
import type { DocumentSectionDraft, GyldRequest, RequirementDraft, RequirementUpdate } from '../live-stream';
import type { RecordPresence } from '../record-handles';
import { isRequirementPriority, type RequirementPriorityDefinition } from '../requirement-priority';

export type Concept = 'Document' | 'RequirementsDocument' | 'Design' | 'PlanDocument' | 'InstructionsDocument' | 'NoteDocument';
export const types: Record<Concept, string> = {
  Document: 'Document', RequirementsDocument: 'Requirements', Design: 'Design', PlanDocument: 'Plan',
  InstructionsDocument: 'Instructions', NoteDocument: 'Note',
};
export type Row = RecordPresence & {
  id: string; title?: string; description?: string; body?: string; revision: string; concept?: Concept; editable?: boolean;
  sectioned?: boolean; requirement_priority?: RequirementPriorityDefinition;
};
type Requirement = Required<RequirementDraft> & RecordPresence & { id: string; revision: string; status?: string };
export type Draft = {
  id: string; title: string; description: string; body: string; concept: Concept; sections: DocumentSectionDraft[];
  revision?: string; sectionRevision?: string; sectioned: boolean; requirements: RequirementDraft[]; requirement?: RequirementUpdate;
};
type Persisted = Readonly<Record<string, Draft | undefined>>;
type Report = Readonly<{ error?: string; busy?: boolean; message?: string }>;
export type DocumentView = Readonly<{ row?: Row; selected?: string; canWrite: boolean; draft?: Draft; newDocument: boolean;
  title: string; mount: string; sections: DocumentSectionDraft[]; requirements: Requirement[] }>;
export type Intent =
  | { kind: 'open' | 'uuid'; value: string }
  | { kind: 'back' | 'new' | 'edit' | 'cancel' | 'save' | 'open-id' | 'add-section' | 'add-requirement' | 'reload' }
  | { kind: 'field'; name: 'title' | 'body' | 'description'; value: string }
  | { kind: 'type'; value: Concept }
  | { kind: 'section'; index: number; field: 'section_number' | 'title' | 'body'; value: string }
  | { kind: 'remove-section' | 'add-diagram' | 'remove-requirement'; index: number }
  | { kind: 'diagram'; index: number; diagram: number; source: string }
  | { kind: 'remove-diagram'; index: number; diagram: number }
  | { kind: 'requirement'; index: number; field: keyof RequirementDraft; value: string }
  | { kind: 'edit-requirement'; id: string }
  | { kind: 'requirement-field'; field: keyof RequirementDraft; value: string };

const DOCUMENT_DRAFTS = defineGrip<Persisted>('Gyld.Documents.Stored');
export const DOCUMENT_VIEW = defineGrip<DocumentView>('Gyld.Documents.View');
export const DOCUMENT_INTENT = defineGrip<(intent: Intent) => void>('Gyld.Documents.Intent');
export const DOCUMENT_REPORT = defineGrip<Report>('Gyld.Documents.Report', {});
export const DOCUMENT_UUID = defineGrip<string>('Gyld.Documents.OpenId', '');
const DOCUMENT_LIMIT = defineGrip<number>('Gyld.Documents.Pages', 1);
export const MORE_DOCUMENTS = defineGrip<() => void>('Gyld.Documents.More');
const DIAGRAM_SOURCES = defineGrip<string[]>('Gyld.Documents.DiagramSources');
export const DIAGRAMS = defineGrip<Readonly<Record<string, { url?: string; error?: string }>>>('Gyld.Documents.Preview');
const emptyRequirement: Required<RequirementDraft> = { statement: '', acceptance_criteria: '', priority: '' };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const numbered = /^[1-9]\d*(?:\.[1-9]\d*)*$/;
const sortSections = new Intl.Collator('en', { numeric: true });
function sorted(items: DocumentSectionDraft[]) {
  return [...items].sort((a, b) => sortSections.compare(a.section_number, b.section_number));
}
function draftFor(row?: Row, sections: DocumentSectionDraft[] = [], sectionRevision?: string): Draft {
  return {
    id: crypto.randomUUID(), title: row?.title ?? '', description: row?.description ?? '', body: row?.body ?? '',
    concept: row?.concept ?? 'Document', sectioned: row?.sectioned ?? true,
    sections: structuredClone(sections), requirements: [], revision: row?.revision, sectionRevision,
  };
}

export function documentsTabTaps(storage: IndexedViewer, tabId: string) {
  const drafts = glialTap({ binder: storage.binder, decl: editorDraft, grip: DOCUMENT_DRAFTS,
  fill: { domain: storage.slot(tabId), key: 'documents' } });
const report = createAtomValueTap(DOCUMENT_REPORT, { initial: {} });
const openId = createAtomValueTap(DOCUMENT_UUID, { initial: '' });
const limit = createAtomValueTap(DOCUMENT_LIMIT, { initial: 1 });
return [
  drafts as unknown as Tap, report, openId, limit,
  createAtomValueTap(MORE_DOCUMENTS, { initial: () => limit.update(n => n + 1) }),
  createFunctionTap<{ plan: typeof READ_PLAN }, { catalog: typeof CATALOG; location: typeof LOCATION; limit: typeof DOCUMENT_LIMIT }>({
    provides: [READ_PLAN], homeParamGrips: [CATALOG, LOCATION, DOCUMENT_LIMIT],
    compute({ getHomeParam: home }) {
      const catalog = home<'catalog'>(CATALOG);
      if (!catalog) return new Map();
      const link = home<'location'>(LOCATION);
      const id = recordAt(link, catalog.mount.mountId);
      const plan: ReadPlan = { summary: { request: { op: 'workspace.get', args: {} } } };
      if (id) {
        const args = { record_id: id };
        plan.document = { request: { op: 'document.get', args } };
        plan.sections = { request: { op: 'document.sections', args }, rows: 'items', pages: 'all',
          when: { result: 'document', field: 'sectioned', value: true } };
        plan.requirements = { request: { op: 'document.requirements', args }, rows: 'items', pages: 'all',
          when: { result: 'document', field: 'concept', value: 'RequirementsDocument' } };
      } else if (!link?.create || link.mountId && link.mountId !== catalog.mount.mountId) {
        plan.list = { request: { op: 'workspace.list', args: { view: 'documents' } }, rows: 'items',
          pages: home<'limit'>(DOCUMENT_LIMIT) };
      }
      return new Map([[READ_PLAN, plan]]);
    },
  }),
  createFunctionTap<{ view: typeof DOCUMENT_VIEW; intent: typeof DOCUMENT_INTENT; diagrams: typeof DIAGRAM_SOURCES }, {
    catalog: typeof CATALOG; location: typeof LOCATION; locationModifier: typeof LOCATION_MODIFIER;
    result: typeof READ_RESULT; drafts: typeof DOCUMENT_DRAFTS; write: typeof WRITE; refresh: typeof READ_REFRESH;
  }>({
    provides: [DOCUMENT_VIEW, DOCUMENT_INTENT, DIAGRAM_SOURCES],
    homeParamGrips: [CATALOG, LOCATION, LOCATION_MODIFIER, READ_RESULT, DOCUMENT_DRAFTS, WRITE, READ_REFRESH],
    compute({ getHomeParam: home }) {
      const catalog = home<'catalog'>(CATALOG);
      if (!catalog) return new Map();
      const link = home<'location'>(LOCATION);
      const loc = home<'locationModifier'>(LOCATION_MODIFIER);
      const selected = recordAt(link, catalog.mount.mountId);
      const creating = link?.create === true && (!link.mountId || link.mountId === catalog.mount.mountId);
      const data = home<'result'>(READ_RESULT);
      const row = data?.document?.id === selected ? data?.document as Row | undefined : undefined;
      const sections = row ? sorted((data?.sections?.items ?? []) as DocumentSectionDraft[]) : [];
      const requirements = row ? (data?.requirements?.items ?? []) as Requirement[] : [];
      const sectionRevision = data?.sections?.revision as string | undefined;
      const canWrite = data?.summary?.read_only === false;
      const scope = JSON.stringify([catalog.mount.mountId, catalog.handle, creating ? 'new' : selected ?? null]);
      const draft = home<'drafts'>(DOCUMENT_DRAFTS)?.[scope];
      const targetLabel = (data?.summary?.handle as { label?: string } | undefined)?.label ?? catalog.mount.label;
      const write = home<'write'>(WRITE);
      const refresh = home<'refresh'>(READ_REFRESH);
      const navigate = (next?: string, create = false) => {
        limit.set(1);
        loc?.set({ mountId: catalog.mount.mountId, recordId: next, create });
      };
      const persist = (next?: Draft) => drafts.set({ ...drafts.get(), [scope]: next });
      function dispatch(intent: Intent) {
        if (report.get()?.busy) return;
        report.set({});
        if (intent.kind === 'uuid') { openId.set(intent.value); return; }
        if (intent.kind === 'open' || intent.kind === 'open-id') {
          const target = intent.kind === 'open' ? intent.value : openId.get()?.trim();
          if (target && uuid.test(target)) navigate(target.toLowerCase());
          else report.set({ error: 'Enter a document UUID.' });
          return;
        }
        if (intent.kind === 'new') { if (canWrite) navigate(undefined, true); return; }
        if (intent.kind === 'back') { navigate(); return; }
        if (intent.kind === 'edit' || intent.kind === 'reload') {
          if (!row?.editable) return;
          persist(draftFor(row, sections, sectionRevision));
          if (intent.kind === 'reload') refresh?.refresh(true);
          return;
        }
        const current = drafts.get()?.[scope] ?? (creating ? draftFor() : undefined);
        if (!current) return;
        if (intent.kind === 'cancel') {
          persist();
          if (creating) navigate();
          return;
        }
        if (intent.kind === 'save') {
          if (!catalog || !write || !canWrite || (!creating && !row?.editable)) return;
          const command = documentCommand(current, creating, selected, row?.requirement_priority);
          if (typeof command === 'string') { report.set({ error: command }); return; }
          report.set({ busy: true });
          void write(catalog, command, current.id).then(result => {
            if (drafts.get()?.[scope]?.id === current.id) persist();
            if (creating && loc?.get().create && typeof result.records?.document === 'string') navigate(result.records.document);
            refresh?.refresh(true);
            report.set({ message: 'Saved to Gyldan.' });
          }).catch(error => report.set({ error: error instanceof Error ? error.message : String(error) }));
          return;
        }
        const req = intent.kind === 'edit-requirement' ? requirements.find(item => item.id === intent.id) : undefined;
        persist(changeDraft(current, intent, req));
      }
      const view: DocumentView = Object.freeze({ row, selected, canWrite, newDocument: creating,
        draft: draft ? structuredClone(draft) : creating ? draftFor() : undefined, title: targetLabel,
        mount: catalog.mount.mountId, sections, requirements });
      const sources = [...new Set((view.draft?.sections ?? sections).flatMap(section =>
        section.diagrams.map(diagram => diagram.source).filter(source => source.trim())))];
      return new Map<typeof DOCUMENT_VIEW | typeof DOCUMENT_INTENT | typeof DIAGRAM_SOURCES,
        DocumentView | typeof dispatch | string[]>([[DOCUMENT_VIEW, view], [DOCUMENT_INTENT, dispatch], [DIAGRAM_SOURCES, sources]]);
    },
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
function changeDraft(draft: Draft, intent: Intent, req?: Requirement): Draft {
  switch (intent.kind) {
    case 'field': return { ...draft, [intent.name]: intent.value };
    case 'type': return { ...draft, concept: intent.value, sectioned: intent.value !== 'RequirementsDocument' };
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
    case 'edit-requirement':
      return req ? { ...draft, requirement: { record_id: req.id, expected_revision: req.revision,
        statement: req.statement ?? '', acceptance_criteria: req.acceptance_criteria ?? '', priority: req.priority ?? '' } } : draft;
    case 'requirement-field':
      return draft.requirement ? { ...draft, requirement: { ...draft.requirement, [intent.field]: intent.value } } : draft;
    default: return draft;
  }
}

function documentCommand(draft: Draft, create: boolean, id?: string, priority?: RequirementPriorityDefinition):
  (GyldRequest & { request_id: string }) | string {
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
  if (create) {
    args.concept = draft.concept;
    if (draft.concept === 'RequirementsDocument') {
      if (!draft.description.trim() || !draft.requirements.length || draft.requirements.some(req => !req.statement.trim() || !req.acceptance_criteria.trim())) {
        return 'Enter a description and complete each requirement.';
      }
      args.requirements = draft.requirements.map(({ priority, ...fields }) => ({ ...fields, ...(priority ? { priority } : {}) }));
    } else if (draft.sections.length) args.sections = draft.sections;
    return { ...request, op: 'document.create', args };
  }
  if (!id || !draft.revision) return 'Open an editable document first.';
  if (draft.requirement) {
    const requirement = draft.requirement;
    if (!requirement.statement.trim() || !requirement.acceptance_criteria.trim()) return 'Complete the selected requirement.';
    if (!isRequirementPriority(requirement.priority, priority)) return 'Choose a valid requirement priority.';
    args.requirement_update = requirement;
  }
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
