import { defineGrip, DESKTOP_OPEN_TOOL, grok, main } from '@grythjs/plugin-api';
import { createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG, SELECT_HANDLE } from '../catalog-connection';
import { READ_PLAN, READ_RESULT, READ_REFRESH, READ_STATUS, type ReadPlan } from '../catalog-reads';
import { WRITE } from '../catalog-writes';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import { TOOL, type ToolId } from '../tool-links';
import { handleLinkPath, layoutHandles, type ProjectHandle } from '../handle-graph-layout';

export type Mode = 'overlay' | 'cow';
type Form = { label: string; mode: Mode; parent: string | null };
type Report = { busy?: boolean; error?: string; message?: string };
export type Intent =
  | { kind: 'select' | 'create'; row: ProjectHandle }
  | { kind: 'name'; label: string }
  | { kind: 'mode'; mode: Mode }
  | { kind: 'more' | 'cancel' | 'submit' }
  | { kind: 'open'; tool: ToolId };
type Readout = Readonly<{
  rows: ProjectHandle[]; active?: string | null; writable: boolean; mount: string; next: boolean;
  project?: { title?: string; purpose?: string; scope?: string };
  handle?: { label?: string };
  loadError?: string; refresh?: () => void;
}>;
type GraphBounds = Readonly<{ width: number; height: number }>;
type HandleGraph = Readonly<{
  width: number; height: number; cardWidth: number; cardHeight: number; viewportHeight: number;
  nodes: readonly Readonly<{ handle: ProjectHandle; x: number; y: number; parent?: string }>[];
  links: readonly Readonly<{ parentId: string; childId: string; path: string }>[];
}>;
const DRAFTS = defineGrip<Readonly<Record<string, Form | undefined>>>('Gyld.Handles.Stored');
export const HANDLE_FORM = defineGrip<Readonly<Form> | undefined>('Gyld.Handles.Draft');
export const HANDLE_REPORT = defineGrip<Readonly<Report>>('Gyld.Handles.Report', {});
export const HANDLE_INTENT = defineGrip<((intent: Intent) => void) | undefined>('Gyld.Handles.Intent');
export const HANDLE_VIEW = defineGrip<Readout | undefined>('Gyld.Handles.View');
const HANDLE_PAGES = defineGrip<number>('Gyld.Handles.Pages', 1);
const GRAPH_BOUNDS = defineGrip<GraphBounds>('Gyld.HandleExplorer.Bounds');
export const HANDLE_GRAPH = defineGrip<HandleGraph | undefined>('Gyld.HandleExplorer.Graph');
export const MEASURE_HANDLE_GRAPH = defineGrip<(bounds: GraphBounds) => void>('Gyld.HandleExplorer.Measure');

export function handlesTaps(storage: IndexedViewer, tabId: string, graph: boolean) {
  const drafts = glialTap({ binder: storage.binder, decl: editorDraft, grip: DRAFTS,
    fill: { domain: storage.slot(tabId), key: 'handles' } });
  const report = createAtomValueTap(HANDLE_REPORT, { initial: {} });
  const pages = createAtomValueTap(HANDLE_PAGES, { initial: 1 });
  const active = grok.query(CATALOG, main);
  const bounds = createAtomValueTap(GRAPH_BOUNDS, { initial: { width: 20, height: 18 } });
  return [
    drafts as unknown as Tap, report, pages,
    ...(graph ? [bounds, createAtomValueTap(MEASURE_HANDLE_GRAPH, { initial: next => {
      if (!Number.isFinite(next.width) || !Number.isFinite(next.height) || next.width <= 0 || next.height <= 0) return;
      bounds.update(previous => previous && Math.abs(previous.width - next.width) < 0.1
        && Math.abs(previous.height - next.height) < 0.1 ? previous : Object.freeze({ ...next }));
    } }), createFunctionTap<{ graph: typeof HANDLE_GRAPH }, { data: typeof READ_RESULT; bounds: typeof GRAPH_BOUNDS }>({
      provides: [HANDLE_GRAPH], homeParamGrips: [READ_RESULT, GRAPH_BOUNDS],
      compute({ getHomeParam: get }) {
        const size = get<'bounds'>(GRAPH_BOUNDS);
        const rows = get<'data'>(READ_RESULT)?.handles?.handles as ProjectHandle[] | undefined;
        if (!size || !rows?.length) return new Map([[HANDLE_GRAPH, undefined]]);
        const layout = layoutHandles(rows, size.width, size.height);
        const { width, height, cardWidth, cardHeight } = layout;
        const nodes = layout.nodes.map(node => Object.freeze({ ...node,
          parent: node.handle.parent_id && layout.positions.get(node.handle.parent_id)?.handle.label,
        }));
        const links = nodes.flatMap(({ handle }) => {
          const path = handleLinkPath(layout, handle.id);
          return path && handle.parent_id ? [Object.freeze({ parentId: handle.parent_id, childId: handle.id, path })] : [];
        });
        return new Map([[HANDLE_GRAPH, Object.freeze({ width, height, cardWidth, cardHeight, viewportHeight: size.height,
          nodes: Object.freeze(nodes), links: Object.freeze(links) })]]);
      },
    })] : []),
    createFunctionTap<{ plan: typeof READ_PLAN }, { pages: typeof HANDLE_PAGES }>({
      provides: [READ_PLAN], homeParamGrips: [HANDLE_PAGES],
      compute({ getHomeParam }) {
        const plan: ReadPlan = { summary: { request: { op: 'workspace.get', args: {} } },
          handles: { request: { op: 'handle.list', args: {} }, rows: 'handles', pages: graph ? 'all' : getHomeParam(HANDLE_PAGES) } };
        return new Map([[READ_PLAN, plan]]);
      },
    }),
    createFunctionTap<{ view: typeof HANDLE_VIEW; form: typeof HANDLE_FORM; intent: typeof HANDLE_INTENT }, {
      catalog: typeof CATALOG; result: typeof READ_RESULT; drafts: typeof DRAFTS; select: typeof SELECT_HANDLE;
      write: typeof WRITE; refresh: typeof READ_REFRESH; status: typeof READ_STATUS; open: typeof DESKTOP_OPEN_TOOL;
    }>({
      provides: [HANDLE_VIEW, HANDLE_FORM, HANDLE_INTENT],
      homeParamGrips: [CATALOG, READ_RESULT, DRAFTS, SELECT_HANDLE, WRITE, READ_REFRESH, READ_STATUS, DESKTOP_OPEN_TOOL],
      compute({ getHomeParam: get }) {
        const home = get<'catalog'>(CATALOG);
        if (!home) return new Map<typeof HANDLE_VIEW | typeof HANDLE_FORM | typeof HANDLE_INTENT, undefined>([[HANDLE_VIEW, undefined], [HANDLE_FORM, undefined], [HANDLE_INTENT, undefined]]);
        const result = get<'result'>(READ_RESULT);
        const mount = home.mount.mountId;
        const rows = (result?.handles?.handles ?? []) as ProjectHandle[];
        const status = get<'status'>(READ_STATUS)?.state;
        const refresh = get<'refresh'>(READ_REFRESH);
        const read: Readout = Object.freeze({
          rows, writable: result?.summary?.read_only === false, active: home.handle, mount,
          project: result?.summary?.project as Readout['project'],
          handle: result?.summary?.handle as Readout['handle'], next: Boolean(result?.handles?.cursor),
          loadError: status?.type === 'error' ? status.error.message : undefined,
          refresh: refresh && (() => refresh.refresh(true)),
        });
        const form = get<'drafts'>(DRAFTS)?.[mount];
        const choose = get<'select'>(SELECT_HANDLE);
        const write = get<'write'>(WRITE);
        const open = get<'open'>(DESKTOP_OPEN_TOOL);
        const persist = (next?: Form) => drafts.set({ ...drafts.get(), [mount]: next });
        const selectId = (row: ProjectHandle) => row.mode === 'mounted' ? null : row.id;
        const dispatch = (intent: Intent) => {
          if (report.get()?.busy) return;
          report.set({});
          const current = drafts.get()?.[mount];
          switch (intent.kind) {
            case 'open': open?.({ toolId: intent.tool, params: { mountId: mount } }); return;
            case 'select': void choose?.(selectId(intent.row)).catch(announce); return;
            case 'create':
              if (read.writable && rows.some(row => row.id === intent.row.id && row.mode !== 'ancestor')) {
                persist({ label: '', mode: 'overlay', parent: selectId(intent.row) });
              } return;
            case 'name': if (current) persist({ ...current, label: intent.label }); return;
            case 'mode': if (current) persist({ ...current, mode: intent.mode }); return;
            case 'cancel': persist(); return;
            case 'more': pages.update(n => n + 1); return;
            case 'submit': break;
          }
          if (!current || !write || !read.writable) return;
          const label = current.label.trim();
          if (!label) { announce(Error('Enter a handle name.')); return; }
          report.set({ busy: true });
          void (async () => {
            await choose?.(current.parent);
            const scope = active.get();
            if (scope?.mount.mountId !== mount || scope.handle !== current.parent) throw Error('Could not verify the parent handle.');
            await write(scope, { v: 1, op: 'handle.create', request_id: crypto.randomUUID(), args: { label, mode: current.mode } });
            if (drafts.get()?.[mount]) persist();
            refresh?.refresh(true);
            report.set({ message: `Created ${label}.` });
          })().catch(announce);
        };
        function announce(error: unknown) { report.set({ error: error instanceof Error ? error.message : String(error) }); }
        return new Map<typeof HANDLE_VIEW | typeof HANDLE_FORM | typeof HANDLE_INTENT, Readout | Form | typeof dispatch | undefined>(
          [[HANDLE_VIEW, read], [HANDLE_FORM, form && Object.freeze({ ...form })], [HANDLE_INTENT, dispatch]],
        );
      },
    }),
  ];
}
