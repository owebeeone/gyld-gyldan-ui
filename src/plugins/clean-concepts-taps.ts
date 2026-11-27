import { defineGrip } from '@grythjs/plugin-api';
import { createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CONNECTION_STATUS } from '../catalog-connection';
import { CONCEPTS_ENABLED, CONCEPTS_RESULT, READ_PLAN, READ_RESULT } from '../catalog-reads';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { conceptEdgePath, conceptRelationships, placeConcepts, type Concept } from './clean-concept-layout';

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
  return {
    graph: view.graph, selected, groups, concepts: ordered.map(concept => ({ concept, parents: parents(concept) })),
    picture: layout && {
      width: layout.width, height: layout.height,
      nodes: [...layout.positions].map(([id, position]) => ({ concept: byId.get(id)!, position, related: related.has(id) })),
      edges: edges.map(edge => {
        const active = edge.target === emphasized || edge.source === emphasized;
        return { ...edge, emphasis: emphasized ? (active ? 'active' : 'muted') : undefined,
          path: conceptEdgePath(layout.positions.get(edge.source)!, layout.positions.get(edge.target)!, edge.kind) };
      }),
    },
    camera: {
      scale: view.zoom ?? camera.fit, fit: camera.fit,
      scroll: camera.position ?? view.scroll ?? origin,
      dragging: camera.drag !== undefined,
    },
  };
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
    })];
}
