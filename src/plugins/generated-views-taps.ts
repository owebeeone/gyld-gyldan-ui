import { DESKTOP_CURRENT, DESKTOP_WINDOWS } from '@grythjs/desktop';
import { defineGrip, DESKTOP_OPEN_TOOL, grok, tabLinkField } from '@grythjs/plugin-api';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { createAsyncValueTap, createAtomValueTap, createFunctionTap, type AsyncRequestState, type AtomTapHandle, type Tap } from '@owebeeone/grip-react';
import { CATALOG, type Catalog } from '../catalog-connection';
import { CHANGED, READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, readCatalogPlan, type CatalogData, type ReadPlan } from '../catalog-reads';
import { WRITE } from '../catalog-writes';
import { queryPresentation, readPlan, relatedKey, relatedReads, schemaPresentation, text, viewPackage,
  type Collection, type Row, type View, type ViewPackage } from '../generated-view-metadata';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import type { GyldRequest, RequirementUpdate } from '../live-stream';
import { fieldLabel, presentRecord, type RecordPresentation } from '../record-presentation';
import type { RequirementPriorityDefinition } from '../requirement-priority';
import { OPEN_RECORD_LINK } from '../record-navigation-taps';
import { TOOL } from '../tool-links';
import { RECORD_RECONCILE, recordEditorTaps, type RecordEditor } from './record-editor-taps';

type Destination = { viewId?: string; recordId?: string; conceptId?: string; conceptLabel?: string; title?: string };
type Context = { catalog: Catalog; definition?: ViewPackage };
type Package = { scope: string; definition: ViewPackage };
type DraftBaseline = { binding: string; revision: string; title: string };
type RequirementsDraft = DraftBaseline & {
  body: string; description?: string;
  original: RequirementUpdate[]; rows: RequirementUpdate[];
};
type TaskDraft = DraftBaseline & { instructions: string };
type Draft = RequirementsDraft | TaskDraft;
type SaveState = { key: string; pending?: boolean; error?: string };
type PanelRow = { id: string; title?: string; record?: RecordPresentation };
type CollectionPanel = { label: string; rows: { id: string; record: RecordPresentation }[]; unavailable?: string };
type EditableField = 'statement' | 'acceptance_criteria' | 'priority';
export type PanelIntent = { kind: 'open'; id: string } | { kind: 'more' | 'edit' | 'cancel' | 'save' | 'retry' }
  | { kind: 'field'; index: number; field: EditableField; value: string }
  | { kind: 'document-field'; field: 'title' | 'description' | 'body'; value: string }
  | { kind: 'task-field'; field: 'title' | 'instructions'; value: string };
export type PanelState = {
  title: string; kind?: 'list' | 'record'; loading?: boolean; error?: string; more?: boolean; empty?: string;
  rows?: PanelRow[]; record?: RecordPresentation;
  collection?: CollectionPanel;
  incoming?: CollectionPanel[];
  draft?: RequirementsDraft; taskDraft?: TaskDraft; priority?: RequirementPriorityDefinition;
  editor?: 'requirements' | 'task'; saving?: boolean;
  recordEditor?: RecordEditor;
  editRecord?: { label: string; open: () => void };
  outdated?: boolean; act: (intent: PanelIntent) => void;
};

const PACKAGES = defineGrip<Package | undefined>('Gyld.Views.Package');
const PACKAGE_STATUS = defineGrip<AsyncRequestState>('Gyld.Views.PackageStatus');
const CONTEXT = defineGrip<Context | undefined>('Gyld.Views.Context');
const DESTINATION = defineGrip<Destination>('Gyld.Views.Destination', {});
const DESTINATION_MODIFIER = defineGrip<AtomTapHandle<Destination>>('Gyld.Views.Destination.Modifier');
export const GENERATED_TITLE_SYNC = defineGrip<boolean>('Gyld.Views.TitleSync');
const PAGES = defineGrip<number>('Gyld.Views.Pages', 1);
const DRAFTS = defineGrip<Readonly<Record<string, Draft | undefined>>>('Gyld.Views.Drafts', {});
const SAVING = defineGrip<SaveState | undefined>('Gyld.Views.Save');
export const VIEW_LIBRARY = defineGrip<{ entries: View[]; open: (id: string) => void;
  browseConcepts?: () => void; error?: string; ready: boolean }>('Gyld.Views.Library');
export const GENERATED_PANEL = defineGrip<PanelState>('Gyld.Views.Panel');

export const generatedViewLink = tabLinkField(DESTINATION, DESTINATION_MODIFIER,
  params => ({ viewId: text(params?.viewId) || undefined, recordId: text(params?.recordId) || undefined,
    conceptId: text(params?.conceptId) || undefined, conceptLabel: text(params?.conceptLabel) || undefined,
    title: text(params?.title) || undefined }),
  value => ({ viewId: value.viewId ?? null, recordId: value.recordId ?? null,
    conceptId: value.conceptId ?? null, conceptLabel: value.conceptLabel ?? null, title: value.title ?? null }));

export function generatedTabLabel(params?: Record<string, unknown>) {
  return text(params?.title) || text(params?.conceptLabel) || fieldLabel(text(params?.viewId));
}

function titleSync() {
  const identity = (target: Destination) => JSON.stringify([target.viewId, target.recordId, target.conceptId]);
  return createAsyncValueTap({
    provides: GENERATED_TITLE_SYNC, destinationParamGrips: [GENERATED_PANEL, DESTINATION, DESTINATION_MODIFIER],
    requestKeyOf(params) {
      const panel = params.get(GENERATED_PANEL);
      const target = params.get(DESTINATION);
      if (panel?.kind && !panel.loading && !panel.error && target && panel.title !== target.title) {
        return JSON.stringify([identity(target), panel.title]);
      }
    },
    async fetcher(params, signal) {
      signal.throwIfAborted();
      const destination = params.get(DESTINATION_MODIFIER);
      const current = destination?.get();
      const target = params.get(DESTINATION);
      const title = params.get(GENERATED_PANEL)?.title;
      if (!current || !target || identity(current) !== identity(target) || !title) return false;
      destination?.set({ ...current, title });
      return true;
    },
  });
}

export function registerViewPackageTap() {
  grok.registerTap(createAsyncValueTap({
    provides: PACKAGES, stateGrip: PACKAGE_STATUS, destinationParamGrips: [CATALOG, CHANGED],
    requestKeyOf: p => {
      const catalog = p.get(CATALOG);
      const changed = p.get(CHANGED);
      return catalog && JSON.stringify([catalog.key, changed?.scope === catalog.key ? changed.sequence : 0]);
    },
    async fetcher(p, signal) {
      const catalog = p.get(CATALOG)!;
      const data = await readCatalogPlan(catalog, { metadata: { request: { op: 'workspace.views', args: {} } } }, signal);
      return { scope: catalog.key, definition: viewPackage(data.metadata) };
    },
  }));
}

function viewContext(tabId: string) {
  return createFunctionTap<{ context: typeof CONTEXT }, {
    catalog: typeof CATALOG; package: typeof PACKAGES; windows: typeof DESKTOP_WINDOWS; desktop: typeof DESKTOP_CURRENT;
  }>({
    provides: [CONTEXT], homeParamGrips: [CATALOG, PACKAGES, DESKTOP_WINDOWS, DESKTOP_CURRENT],
    compute({ getHomeParam: get }) {
      const window = get<'windows'>(DESKTOP_WINDOWS)?.find(frame => frame.tabs.some(tab => tab.id === tabId));
      const catalog = get<'catalog'>(CATALOG);
      const data = get<'package'>(PACKAGES);
      const visible = window && !window.minimized && window.activeTab === tabId &&
        window.desktop === get<'desktop'>(DESKTOP_CURRENT);
      return new Map([[CONTEXT, visible && catalog && window.desktop === catalog.desktopId
        ? { catalog, definition: data?.scope === catalog.key ? data.definition : undefined } : undefined]]);
    },
  });
}

export function viewLibraryTaps(tabId: string) {
  return [viewContext(tabId), createFunctionTap<{ library: typeof VIEW_LIBRARY }, {
    context: typeof CONTEXT; open: typeof DESKTOP_OPEN_TOOL; status: typeof PACKAGE_STATUS;
  }>({
    provides: [VIEW_LIBRARY], homeParamGrips: [CONTEXT, DESKTOP_OPEN_TOOL, PACKAGE_STATUS],
    compute({ getHomeParam: get }) {
      const status = get<'status'>(PACKAGE_STATUS)?.state;
      const context = get<'context'>(CONTEXT);
      const open = get<'open'>(DESKTOP_OPEN_TOOL);
      const entries = context?.definition?.views.filter(view => view.category) ?? [];
      return new Map([[VIEW_LIBRARY, {
        entries, ready: Boolean(context?.definition), error: status?.type === 'error' ? status.error.message : undefined,
        browseConcepts: open && context ? () => open({ toolId: TOOL.concepts }) : undefined,
        open: id => {
          const view = entries.find(view => view.id === id);
          if (view) open?.({ toolId: TOOL.generatedView, params: { viewId: id, title: view.label } });
        },
      }]]);
    },
  })];
}

function requirementDraft(row: Row): RequirementUpdate {
  return {
    record_id: text(row.id), expected_revision: text(row.revision), statement: text(row.statement),
    acceptance_criteria: text(row.acceptance_criteria), priority: text(row.priority),
  };
}

function conceptCollections(definition: ViewPackage | undefined, conceptId: string) {
  const name = Object.entries(definition?.concept_ids ?? {}).find(([, id]) => id === conceptId)?.[0];
  return name ? definition?.incoming?.[name] ?? [] : [];
}

function conceptReadPlan(conceptId: string, recordId: string | undefined, pages: number, definition?: ViewPackage): ReadPlan {
  if (!recordId) return { record: { request: { op: 'concept.records', args: { concept_id: conceptId } }, rows: 'items', pages } };
  return {
    record: { request: { op: 'concept.record', args: { concept_id: conceptId, record_id: recordId } } },
    ...(definition ? relatedReads(conceptCollections(definition, conceptId), definition.revision, recordId, pages) : {}),
  };
}

function collectionPanel(collection: Collection, data: Row | undefined, definition: ViewPackage,
  open: Parameters<typeof presentRecord>[1], openConcept: Parameters<typeof presentRecord>[2],
): CollectionPanel | undefined {
  if (collection.unavailable) return { label: collection.label, rows: [], unavailable: collection.unavailable };
  const rows = collection.read.rows && data?.[collection.read.rows];
  if (!Array.isArray(rows)) return undefined;
  return { label: collection.label, rows: rows.flatMap((row: Row) => {
    const id = text(row?.id);
    if (!id) return [];
    const record = collection.read.operation === 'query.run'
      ? queryPresentation(row, definition, open, openConcept)
      : schemaPresentation(row, collection.concept, definition.concepts[collection.concept], open);
    return record ? [{ id, record }] : [];
  }) };
}

function collectionPanels(collections: Collection[], data: CatalogData | undefined, definition: ViewPackage,
  open: Parameters<typeof presentRecord>[1], openConcept: Parameters<typeof presentRecord>[2],
) {
  return collections.flatMap((collection, index) => {
    const panel = collectionPanel(collection, data?.[relatedKey(index)], definition, open, openConcept);
    return panel ? [panel] : [];
  });
}

function hasRelatedPage(collections: Collection[], data: CatalogData | undefined) {
  return collections.some((_, index) => Boolean(data?.[relatedKey(index)]?.next_after));
}

export function generatedPanelTaps(storage: IndexedViewer, tabId: string): Tap[] {
  const pages = createAtomValueTap(PAGES, { initial: 1 });
  const saving = createAtomValueTap(SAVING);
  const drafts = glialTap({ binder: storage.binder, decl: editorDraft, grip: DRAFTS,
    fill: { domain: storage.slot(tabId), key: 'generated-view' } });
  const recordEdits = recordEditorTaps(storage, tabId);
  return [viewContext(tabId), pages, saving, drafts as unknown as Tap, ...recordEdits.taps, titleSync(),
    createFunctionTap<{ plan: typeof READ_PLAN }, { context: typeof CONTEXT; destination: typeof DESTINATION; pages: typeof PAGES }>({
      provides: [READ_PLAN], homeParamGrips: [CONTEXT, DESTINATION, PAGES],
      compute({ getHomeParam: get }) {
        const context = get<'context'>(CONTEXT);
        const destination = get<'destination'>(DESTINATION);
        if (!context) return new Map();
        const pages = get<'pages'>(PAGES) ?? 1;
        const definition = context.definition;
        if (destination?.conceptId) return new Map([[READ_PLAN, conceptReadPlan(destination.conceptId, destination.recordId, pages, definition)]]);
        const view = definition?.views.find(entry => entry.id === destination?.viewId);
        if (!definition || !view || view.unavailable || (!view.read.rows && !destination?.recordId)) return new Map();
        return new Map([[READ_PLAN, readPlan(view, definition, destination?.recordId, pages)]]);
      },
    }),
    createFunctionTap<{ panel: typeof GENERATED_PANEL; reconcile: typeof RECORD_RECONCILE }, {
      context: typeof CONTEXT; destination: typeof DESTINATION; result: typeof READ_RESULT;
      status: typeof READ_STATUS; refresh: typeof READ_REFRESH; packageStatus: typeof PACKAGE_STATUS;
      open: typeof DESKTOP_OPEN_TOOL; reference: typeof OPEN_RECORD_LINK; write: typeof WRITE;
      drafts: typeof DRAFTS; saving: typeof SAVING; recordDrafts: typeof recordEdits.drafts; recordSaves: typeof recordEdits.saves;
      recordPicker: typeof recordEdits.picker; recordChoices: typeof recordEdits.choices;
    }>({
      provides: [GENERATED_PANEL, RECORD_RECONCILE],
      homeParamGrips: [CONTEXT, DESTINATION, READ_RESULT, READ_STATUS, READ_REFRESH, PACKAGE_STATUS,
        DESKTOP_OPEN_TOOL, OPEN_RECORD_LINK, WRITE, DRAFTS, SAVING, recordEdits.drafts, recordEdits.saves,
        recordEdits.picker, recordEdits.choices],
      compute({ getHomeParam: get }) {
        const context = get<'context'>(CONTEXT);
        const destination = get<'destination'>(DESTINATION);
        const definition = context?.definition;
        const view = definition?.views.find(entry => entry.id === destination?.viewId);
        const packageState = get<'packageStatus'>(PACKAGE_STATUS)?.state;
        if (context && destination?.conceptId) {
          const conceptId = destination.conceptId;
          const data = get<'result'>(READ_RESULT);
          const result = data?.record;
          const state = get<'status'>(READ_STATUS)?.state;
          const error = state?.type === 'error' || state?.type === 'stale-with-error' ? state.error.message : undefined;
          const opener = get<'open'>(DESKTOP_OPEN_TOOL);
          const reference = get<'reference'>(OPEN_RECORD_LINK);
          const refresh = get<'refresh'>(READ_REFRESH);
          const items = !error && Array.isArray(result?.items) ? result.items as Row[] : [];
          const act = (intent: PanelIntent) => {
            if (intent.kind === 'open') {
              const row = items.find(row => row.id === intent.id);
              opener?.({ toolId: TOOL.generatedView, params: {
                conceptId, recordId: intent.id, conceptLabel: text(result?.title), title: text(row?.title),
              } });
            } else if (intent.kind === 'more') pages.update(count => (count ?? 1) + 1);
            else if (intent.kind === 'retry') refresh?.retry(true);
          };
          const detail = Boolean(destination.recordId);
          const editor = destination.recordId ? recordEdits.scope(context.catalog, destination.recordId,
            result?.id === destination.recordId ? result?.editor : undefined, context.definition?.forms,
            !error && result?.id === destination.recordId, get<'write'>(WRITE), refresh,
            get<'recordDrafts'>(recordEdits.drafts), get<'recordSaves'>(recordEdits.saves),
            get<'recordPicker'>(recordEdits.picker), get<'recordChoices'>(recordEdits.choices)) : undefined;
          const recordId = destination.recordId;
          const collections = detail && !error ? conceptCollections(definition, conceptId) : [];
          const openReference: Parameters<typeof presentRecord>[1] = (kind, id) =>
            reference?.({ toolId: kind === 'task' ? TOOL.taskRecord : TOOL.documentRecord, recordId: id });
          const openConcept: Parameters<typeof presentRecord>[2] = (target, id, label) =>
            opener?.({ toolId: TOOL.generatedView, params: { conceptId: target, recordId: id, title: label } });
          const editIn = !error && result?.id === recordId ? result?.edit_in : undefined;
          const editRecord = recordId && reference && (editIn === 'task' || editIn === 'document') ? {
            label: editIn === 'task' ? 'Open task editor' : 'Open document editor',
            open: () => reference({ toolId: editIn === 'task' ? TOOL.taskRecord : TOOL.documentRecord, recordId }),
          } : undefined;
          const panel: PanelState = {
            title: (error ? '' : detail ? text(result?.title) : fieldLabel(text(result?.title))) ||
              destination.conceptLabel || 'Concept records',
            kind: detail ? 'record' : 'list', loading: !result && !error, error, act,
            rows: items.map(row => ({ id: text(row.id), title: text(row.title) })),
            empty: result?.records_available === false ? 'Records for this concept are unavailable in this view.' : undefined,
            record: detail && !error ? presentRecord(result, openReference, openConcept) : undefined,
            incoming: definition && result ? collectionPanels(collections, data, definition, openReference, openConcept) : undefined,
            more: !error && (Boolean(result?.next_after) || hasRelatedPage(collections, data)),
            recordEditor: editor?.editor, editRecord,
          };
          return new Map<typeof GENERATED_PANEL | typeof RECORD_RECONCILE, PanelState | ReturnType<typeof recordEdits.scope>['reconcile']>([
            [GENERATED_PANEL, panel], [RECORD_RECONCILE, editor?.reconcile],
          ]);
        }
        if (!context || !definition || !view || view.unavailable || (!view.read.rows && !destination?.recordId)) {
          const error = view?.unavailable ?? (packageState?.type === 'error' ? packageState.error.message :
            definition ? 'This view or its record destination is unavailable on the selected handle.' : undefined);
          return new Map([[GENERATED_PANEL, { title: view?.label ?? 'Generated view', error, loading: !error, act: () => {} }]]);
        }
        const { catalog } = context;
        const opener = get<'open'>(DESKTOP_OPEN_TOOL);
        const openRecord = get<'reference'>(OPEN_RECORD_LINK);
        const write = get<'write'>(WRITE);
        const result = get<'result'>(READ_RESULT);
        const readState = get<'status'>(READ_STATUS)?.state;
        const refresh = get<'refresh'>(READ_REFRESH);
        const data = result?.definition?.revision === definition.revision ? result : undefined;
        const record = !view.read.rows ? data?.record : undefined;
        const list = view.read.rows ? data?.record?.[view.read.rows] : undefined;
        const related = view.collection ? data?.related?.[view.collection.read.rows!] : undefined;
        const key = JSON.stringify([catalog.desktopId, catalog.mount.mountId, catalog.handle, destination?.recordId, view.id]);
        const draft = get<'drafts'>(DRAFTS)?.[key];
        const pending = get<'saving'>(SAVING);
        const save = pending?.key === key ? pending : undefined;
        const outdated = Boolean(draft && (draft.binding !== definition.revision ||
          (record?.revision && draft.revision !== record.revision)));
        const rows = view.save === 'document.update' && Array.isArray(related) ? related.map(requirementDraft) : [];
        const revision = text(record?.revision);
        const editor = record?.editable === true && revision && destination?.recordId
          ? view.save === 'task.update' ? 'task'
            : view.save === 'document.update' && Array.isArray(related) && rows.every(row => row.record_id && row.expected_revision)
              ? 'requirements' : undefined
          : undefined;
        const store = (next?: Draft) => drafts.set({ ...drafts.get(), [key]: next });
        const openReference = (kind: 'task' | 'document', id: string) =>
          kind === 'task' ? opener?.({ toolId: TOOL.generatedView, params: { viewId: 'work-item', recordId: id } })
            : openRecord?.({ toolId: TOOL.documentRecord, recordId: id });
        const openConcept: Parameters<typeof presentRecord>[2] = (target, id, label) =>
          opener?.({ toolId: TOOL.generatedView, params: { conceptId: target, recordId: id, title: label } });
        const collections = record ? definition.incoming?.[view.concept] ?? [] : [];

        const act = (intent: PanelIntent) => {
          switch (intent.kind) {
            case 'open':
              if (view.target && Array.isArray(list)) {
                const row = list.find(row => row.id === intent.id);
                if (row) opener?.({ toolId: TOOL.generatedView, params: {
                  viewId: view.target, recordId: intent.id, title: text(row.title),
                } });
              }
              return;
            case 'retry': refresh?.retry(true); return;
            case 'more': pages.update(count => (count ?? 1) + 1); return;
            case 'edit': {
              if (!editor || !record) return;
              const baseline = { binding: definition.revision, revision, title: text(record.title) };
              store(editor === 'task' ? { ...baseline, instructions: text(record.instructions) }
                : { ...baseline, body: text(record.body), description: text(record.description), original: rows, rows });
              return;
            }
            case 'cancel': if (!save?.pending) { store(); saving.set(undefined); } return;
            case 'field': {
              const current = drafts.get()?.[key];
              if (current && 'rows' in current && !save?.pending) store({ ...current, rows: current.rows.map((row, index) =>
                index === intent.index ? { ...row, [intent.field]: intent.value } : row) });
              return;
            }
            case 'task-field': {
              const current = drafts.get()?.[key];
              if (current && 'instructions' in current && !save?.pending) store({ ...current, [intent.field]: intent.value });
              return;
            }
            case 'document-field': {
              const current = drafts.get()?.[key];
              if (current && 'rows' in current && !save?.pending) store({ ...current, [intent.field]: intent.value });
              return;
            }
            case 'save': {
              const current = drafts.get()?.[key];
              const recordId = destination?.recordId;
              if (!current || outdated || !editor || !recordId || !write || saving.get()?.pending) return;
              const common = { v: 1, request_id: crypto.randomUUID() } as const;
              const target = { record_id: recordId, expected_revision: current.revision };
              let request: GyldRequest & { request_id: string };
              if (editor === 'task' && 'instructions' in current) {
                if (current.title === text(record?.title) && current.instructions === text(record?.instructions)) {
                  store(); saving.set(undefined); return;
                }
                const title = current.title.trim();
                if (!title || !current.instructions.trim()) {
                  saving.set({ key, error: 'Enter a title and instructions.' });
                  return;
                }
                request = { ...common, op: 'task.update', args: { ...target, title, instructions: current.instructions } };
              } else if (editor === 'requirements' && 'rows' in current) {
                const updates = current.rows.filter((row, index) => JSON.stringify(row) !== JSON.stringify(current.original[index]));
                const title = current.title.trim();
                const description = current.description ?? text(record?.description);
                if (!title || !description.trim()) {
                  saving.set({ key, error: 'Enter a title and description.' });
                  return;
                }
                if (!updates.length && title === text(record?.title) && description === text(record?.description)
                    && current.body === text(record?.body)) { store(); saving.set(undefined); return; }
                request = { ...common, op: 'document.update', args: {
                  ...target, title, description, body: current.body, ...(updates.length ? { requirement_updates: updates } : {}),
                } };
              } else return;
              saving.set({ key, pending: true });
              void write(catalog, request).then(() => { store(); saving.set(undefined); },
              (cause: unknown) => saving.set({ key, error: cause instanceof Error ? cause.message : String(cause) }));
            }
          }
        };
        const listRows = Array.isArray(list) ? list.flatMap<PanelRow>((row: Row) => {
          const id = text(row?.id);
          if (!id || (view.filter_concept && row.concept !== view.filter_concept)) return [];
          if (view.read.operation !== 'query.run') return [{ id, title: text(row.title) || 'Untitled' }];
          const projection = queryPresentation(row, definition, openReference, openConcept);
          return projection ? [{ id, title: view.target ? `Open ${projection.concept}` : undefined, record: projection }] : [];
        }) : [];
        const panel: PanelState = {
          title: text(record?.title) || view.label, kind: view.read.rows ? 'list' : 'record', act,
          loading: !data, error: save?.error ?? (readState?.type === 'error' || readState?.type === 'stale-with-error'
            ? readState.error.message : undefined),
          rows: listRows,
          record: schemaPresentation(record, view.concept, definition.concepts[view.concept], openReference),
          collection: view.collection ? collectionPanel(view.collection, data?.related, definition, openReference, openConcept) : undefined,
          incoming: collectionPanels(collections, data, definition, openReference, openConcept),
          more: Boolean(data?.record?.next_after || data?.related?.next_after) || hasRelatedPage(collections, data),
          draft: draft && 'rows' in draft ? { ...draft, description: draft.description ?? text(record?.description) } : undefined,
          taskDraft: draft && 'instructions' in draft ? draft : undefined,
          outdated, editor, saving: save?.pending,
          priority: record?.requirement_priority as RequirementPriorityDefinition | undefined,
        };
        return new Map([[GENERATED_PANEL, panel]]);
      },
    }),
  ];
}
