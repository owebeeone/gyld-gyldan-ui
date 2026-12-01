import { defineGrip, DESKTOP_OPEN_TOOL } from '@grythjs/plugin-api';
import { createAsyncValueTap, createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG, CONNECTION_STATUS } from '../catalog-connection';
import { CHANGED, read } from '../catalog-reads';
import { CATALOG_COMMIT } from '../catalog-writes';
import { CONCEPTS_ENABLED, CONCEPTS_PROBLEM, CONCEPTS_RECONNECT, CONCEPTS_RESULT,
  READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS } from '../catalog-reads';
import { edgeKey } from '../concept-focus-layout';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { TOOL } from '../tool-links';
import { conceptEdgePath, conceptRelationships, conceptTitle, placeConcepts, type Concept } from './clean-concept-layout';

type Point = { x: number; y: number };
type Preferences = { graph: boolean; focus?: string; zoom?: number; scroll?: Point };
type Camera = { fit: number; viewport?: Point; hover?: string; focused?: string; position?: Point;
  drag?: { id: number; start: Point; scroll: Point; zoom: number } };
export type Intent = { type: 'mode'; graph: boolean } | { type: 'focus'; id?: string }
  | { type: 'measure'; viewport: Point; diagram: Point } | { type: 'zoom'; factor: number }
  | { type: 'fit' } | { type: 'scroll'; position: Point }
  | { type: 'begin'; id: number; cursor: Point; scroll: Point; cssZoom: number }
  | { type: 'move' | 'end'; id: number; cursor: Point } | { type: 'cancel'; id: number }
  | { type: 'hover' | 'keyboard'; id?: string };
export type ConceptView = ReturnType<typeof projectConcepts>;

export const PREFERENCES = defineGrip<Preferences>('Gyld.Concepts.Preferences');
// The private page retains preferences. Camera measurements and pointer gestures belong to the live tab.
const CAMERA = defineGrip<Camera>('Gyld.Concepts.Camera');
export const CONCEPT_VIEW = defineGrip<ConceptView | undefined>('Gyld.Concepts.View');
export type ConceptCount = { count: number; handles: { id: string; label: string; count: number }[] };
type Counted = { scope: string; counts?: ReadonlyMap<string, ConceptCount>; error?: string };
const COUNTS = defineGrip<Counted | undefined>('Gyld.Concepts.Counts');
export const CONCEPT_LOAD = defineGrip<{ handleLabel?: string; issue?: string; busy: boolean;
  refresh?: () => void; openRecords?: (concept: Concept) => void;
  counts?: ReadonlyMap<string, ConceptCount>; countIssue?: string }>('Gyld.Concepts.Load');
export const INTENT = defineGrip<(intent: Intent) => void>('Gyld.Concepts.Intent');
const conceptPreferences = { ...editorDraft, glade_id: { id: 'gyld.viewer.concepts' } };
const initialPreferences: Preferences = { graph: false };
export const maxZoom = 2.5;
export const minZoom = 0.2;
export const zoomStep = 1.25;
const origin: Point = { x: 0, y: 0 };

function projectConcepts(rows: readonly Concept[], view: Preferences, camera: Camera) {
  const relationships = conceptRelationships(rows, view.focus);
  const { byId, ordered, parents, selected, groups, edges } = relationships;
  const layout = view.graph && ordered.length ? placeConcepts(ordered, edges, selected?.id) : undefined;
  const emphasized = selected?.id ?? camera.hover ?? camera.focused;
  const related = new Set(edges.filter(edge => edge.target === emphasized || edge.source === emphasized)
    .flatMap(edge => [edge.source, edge.target]));
  const inherited = rows.some(concept => (concept.present_in?.length ?? 0) > 1);
  return {
    graph: view.graph, selected, groups, concepts: ordered.map(concept => ({ concept, parents: parents(concept) })),
    picture: layout && {
      width: layout.width, height: layout.height,
      nodes: [...layout.positions].map(([id, position]) => {
        const concept = byId.get(id)!;
        const here = concept.present_in?.at(-1)?.id;
        // Only mark definitions that belong to this handle when it inherits from another.
        const local = inherited && here !== undefined && (concept.definition_from?.id ?? here) === here;
        return { concept, position, related: related.has(id), local };
      }),
      // With every concept shown, references draw only for the concept under the pointer or keyboard.
      edges: edges.filter(edge => selected || edge.kind === 'inheritance' ||
        (emphasized !== undefined && (edge.source === emphasized || edge.target === emphasized))).map(edge => {
        const active = edge.target === emphasized || edge.source === emphasized;
        return { ...edge, emphasis: emphasized ? (active ? 'active' : 'muted') : undefined,
          ...(layout.drawings?.get(edgeKey(edge)) ?? {
            path: conceptEdgePath(layout.positions.get(edge.source)!, layout.positions.get(edge.target)!, edge.kind),
          }) };
      }),
    },
    camera: {
      scale: view.zoom ?? camera.fit, fit: camera.fit,
      scroll: camera.position ?? view.scroll ?? origin,
      dragging: camera.drag !== undefined,
    },
  };
}

function conceptCounts(value: unknown): ReadonlyMap<string, ConceptCount> | undefined {
  const items = value && typeof value === 'object' && 'items' in value && Array.isArray(value.items) ? value.items : undefined;
  if (!items) return undefined;
  const counts = new Map<string, ConceptCount>();
  for (const row of items) {
    if (!row || typeof row.id !== 'string' || typeof row.count !== 'number' || !Array.isArray(row.handles)) continue;
    counts.set(row.id, { count: row.count, handles: row.handles.filter((handle: unknown): handle is ConceptCount['handles'][number] =>
      !!handle && typeof handle === 'object' && 'id' in handle && typeof handle.id === 'string' &&
      'label' in handle && typeof handle.label === 'string' && 'count' in handle && typeof handle.count === 'number') });
  }
  return counts;
}

export function conceptTab(storage: IndexedViewer, tabId: string): Tap[] {
  const preferences = glialTap<Preferences>({
    binder: storage.binder, decl: conceptPreferences, grip: PREFERENCES,
    fill: { domain: storage.pageId, zone: 'private', key: storage.slot(tabId) },
  });
  const camera = createAtomValueTap(CAMERA, { initial: { fit: 1 } as Camera });
  const intent = (action: Intent) => {
    const view = preferences.get() ?? initialPreferences;
    const current = camera.get();
    switch (action.type) {
      case 'mode': preferences.set({ ...view, graph: action.graph }); return;
      case 'focus': preferences.set({ graph: true, focus: action.id }); return;
      case 'fit': preferences.set({ graph: view.graph, focus: view.focus }); return;
      case 'measure': {
        const { viewport, diagram } = action;
        if (viewport.x <= 2 || viewport.y <= 2 || diagram.x <= 0 || diagram.y <= 0) return;
        const fit = Math.min(1, (viewport.x - 2) / diagram.x, (viewport.y - 2) / diagram.y);
        if (current.fit !== fit || current.viewport?.x !== viewport.x || current.viewport.y !== viewport.y) {
          camera.set({ ...current, fit, viewport });
        }
        return;
      }
      case 'zoom': {
        const scale = view.zoom ?? current.fit;
        const next = Math.min(maxZoom, Math.max(Math.min(minZoom, current.fit), scale * action.factor));
        if (Math.abs(scale - next) < 0.001) return;
        const size = current.viewport ?? origin;
        const position = view.scroll ?? origin;
        preferences.set({ ...view, zoom: next, scroll: {
          x: Math.max(0, ((position.x + size.x / 2) * next) / scale - size.x / 2),
          y: Math.max(0, ((position.y + size.y / 2) * next) / scale - size.y / 2),
        } });
        return;
      }
      case 'scroll':
        if (!current.drag && (view.zoom !== undefined || view.scroll !== undefined) &&
            (view.scroll?.x !== action.position.x || view.scroll?.y !== action.position.y)) {
          preferences.set({ ...view, scroll: action.position });
        }
        return;
      case 'begin':
        camera.set({ ...current, position: action.scroll, drag: {
          id: action.id, start: action.cursor, scroll: action.scroll, zoom: action.cssZoom,
        } });
        return;
      case 'move': case 'end': {
        const drag = current.drag;
        if (!drag || drag.id !== action.id) return;
        const scroll = {
          x: Math.max(0, drag.scroll.x - (action.cursor.x - drag.start.x) / drag.zoom),
          y: Math.max(0, drag.scroll.y - (action.cursor.y - drag.start.y) / drag.zoom),
        };
        if (action.type === 'end') {
          preferences.set({ ...view, scroll });
          camera.set({ ...current, drag: undefined, position: undefined });
        } else camera.set({ ...current, position: scroll });
        return;
      }
      case 'cancel':
        if (action.id === current.drag?.id) {
          preferences.set({ ...view, scroll: current.position });
          camera.set({ ...current, drag: undefined, position: undefined });
        }
        return;
      case 'hover': if (current.hover !== action.id) camera.set({ ...current, hover: action.id }); return;
      case 'keyboard': if (current.focused !== action.id) camera.set({ ...current, focused: action.id });
    }
  };
  return [preferences as unknown as Tap, camera,
    createAtomValueTap(CONCEPTS_ENABLED, { initial: true }),
    createAtomValueTap(INTENT, { initial: intent }),
    createFunctionTap<{ plan: typeof READ_PLAN }, { connection: typeof CONNECTION_STATUS }>({
      provides: [READ_PLAN], homeParamGrips: [CONNECTION_STATUS],
      compute: ({ getHomeParam }) => {
        const native = getHomeParam(CONNECTION_STATUS)?.mount?.conceptsWatch;
        return new Map([[READ_PLAN, {
          workspace: { request: { op: 'workspace.get', args: {} } },
          ...(!native && { concepts: { request: { op: 'workspace.list', args: { view: 'concepts' } }, pages: 'all', rows: 'items' } }),
        }]]);
      },
    }),
    // Counting scans every visible record. It reads apart from the concept list so a slow or
    // unsupported count never hides the concepts, and the workspace watch re-runs it after each commit.
    createAsyncValueTap({
      provides: COUNTS, destinationParamGrips: [CATALOG, CHANGED, CATALOG_COMMIT],
      keepStaleDataOnTransition: true,
      requestKeyOf(params) {
        const catalog = params.get(CATALOG);
        const change = params.get(CHANGED);
        const commit = params.get(CATALOG_COMMIT);
        return catalog && JSON.stringify([catalog.key, change?.scope === catalog.key ? change.sequence : 0,
          commit?.scope === catalog.key ? commit.sequence : 0]);
      },
      async fetcher(params, signal): Promise<Counted> {
        const catalog = params.get(CATALOG)!;
        // Wait briefly so a burst of commits recounts once and editors' commands go first.
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 600);
          signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
        try {
          return { scope: catalog.key, counts: conceptCounts(await read(catalog, { v: 1, op: 'concept.counts', args: {} }, signal)) };
        } catch (error) {
          signal.throwIfAborted();
          return { scope: catalog.key, error: error instanceof Error ? error.message : String(error) };
        }
      },
    }),
    createFunctionTap<{ view: typeof CONCEPT_VIEW }, { connection: typeof CONNECTION_STATUS; live: typeof CONCEPTS_RESULT;
      fallback: typeof READ_RESULT; preferences: typeof PREFERENCES; camera: typeof CAMERA }>({
      provides: [CONCEPT_VIEW], homeParamGrips: [CONNECTION_STATUS, CONCEPTS_RESULT, READ_RESULT, PREFERENCES, CAMERA],
      compute: ({ getHomeParam }) => {
        const native = getHomeParam<'connection'>(CONNECTION_STATUS)?.mount?.conceptsWatch;
        const rows = (native ? getHomeParam<'live'>(CONCEPTS_RESULT)
          : getHomeParam<'fallback'>(READ_RESULT)?.concepts?.items) as Concept[] | undefined;
        const state = getHomeParam<'preferences'>(PREFERENCES) ?? initialPreferences;
        return new Map([[CONCEPT_VIEW, rows && projectConcepts(rows, state, getHomeParam<'camera'>(CAMERA) ?? camera.get())]]);
      },
    }),
    createFunctionTap<{ load: typeof CONCEPT_LOAD }, {
      connection: typeof CONNECTION_STATUS; result: typeof READ_RESULT; status: typeof READ_STATUS;
      view: typeof CONCEPT_VIEW; issue: typeof CONCEPTS_PROBLEM; reconnect: typeof CONCEPTS_RECONNECT;
      refresh: typeof READ_REFRESH; open: typeof DESKTOP_OPEN_TOOL; counts: typeof COUNTS; catalog: typeof CATALOG;
    }>({
      provides: [CONCEPT_LOAD],
      homeParamGrips: [CONNECTION_STATUS, READ_RESULT, READ_STATUS, CONCEPT_VIEW, CONCEPTS_PROBLEM, CONCEPTS_RECONNECT,
        READ_REFRESH, DESKTOP_OPEN_TOOL, COUNTS, CATALOG],
      compute: ({ getHomeParam: get }) => {
        const connection = get<'connection'>(CONNECTION_STATUS);
        const state = get<'status'>(READ_STATUS)?.state;
        const readError = state?.type === 'error' || state?.type === 'stale-with-error' ? state.error.message : undefined;
        const native = connection?.mount?.conceptsWatch;
        const issue = native ? get<'issue'>(CONCEPTS_PROBLEM) : readError;
        const read = get<'refresh'>(READ_REFRESH);
        const refresh = native ? get<'reconnect'>(CONCEPTS_RECONNECT) : read && (() => read.refresh(true));
        const handle = get<'result'>(READ_RESULT)?.workspace?.handle as { label?: string } | undefined;
        const busy = !get<'view'>(CONCEPT_VIEW) && !issue && connection?.status === 'ready';
        const open = get<'open'>(DESKTOP_OPEN_TOOL);
        const openRecords = open && ((concept: Concept) => open({ toolId: TOOL.generatedView, params: {
          conceptId: concept.id, conceptLabel: conceptTitle(concept),
        } }));
        // Counts from another handle or desktop never show here.
        const counted = get<'counts'>(COUNTS);
        const current = counted?.scope === get<'catalog'>(CATALOG)?.key ? counted : undefined;
        return new Map([[CONCEPT_LOAD, { handleLabel: handle?.label, issue, busy, refresh, openRecords,
          counts: current?.counts, countIssue: current?.error }]]);
      },
    })];
}
