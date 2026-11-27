import { defineGrip, DESKTOP_OPEN_TOOL } from '@grythjs/plugin-api';
import { createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG } from './catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, type ReadPlan } from './catalog-reads';
import { WRITE } from './catalog-writes';
import { editorDraft, type IndexedViewer } from './indexed-viewer';
import { LOCATION, LOCATION_MODIFIER, recordAt, TOOL } from './tool-links';
import { OPEN_FOLDER, OPEN_FOLDER_RESULTS } from './folder-navigation-taps';
import { folderMemberType } from './folder-results-model';
import type { RecordPresence } from './record-handles';
import type { GyldRequest } from './live-stream';

export type FolderPane = 'list' | 'explorer' | 'results';
export type Item = RecordPresence & { id: string; title?: string; kind?: string; concept?: string; status?: string;
  parent_ids?: string[]; folder_counts?: Array<{ label: string; count: number }> };
type Form = { source?: string; mode: 'create' | 'remove' | 'move'; id?: string; title?: string; name: string; into: string; entry: string };
type Payload = Pick<DataTransfer, 'getData'>;
export type FolderIntent =
  | { kind: 'open'; item: Item }
  | { kind: 'type'; id: string; type: string; height: number; content: number; covered: boolean }
  | { kind: 'form'; mode: Form['mode']; id?: string; title?: string; entry?: string }
  | { kind: 'input'; name: 'name' | 'into' | 'entry'; value: string }
  | { kind: 'back' | 'more' | 'submit' | 'cancel' }
  | { kind: 'drop'; into: string; payload: Payload }
  | { kind: 'hover'; id?: string };

export const FOLDER_INTENT = defineGrip<((intent: FolderIntent) => void) | undefined>('Gyld.Folders.Intent');
export const FOLDER_REPORT = defineGrip<Readonly<{ busy?: boolean; error?: string; message?: string }>>('Gyld.Folders.Report', {});
export const FOLDER_DROP = defineGrip<string | undefined>('Gyld.Folders.Drop');
const FOLDER_DRAFTS = defineGrip<Readonly<Record<string, Form | undefined>>>('Gyld.Folders.Stored');
const FOLDER_PAGES = defineGrip<number>('Gyld.Folders.Pages', 1);
export const FOLDER_VIEW = defineGrip<Readonly<{
  id?: string; mountId: string; writable: boolean; folderType?: string; title: string; subtitle?: string; form?: Form;
  items?: Item[]; next: boolean; graph?: Array<{ item: Item; depth: number }>;
}> | undefined>('Gyld.Folders.View');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const openItemTools: Record<string, string> = {
  task: TOOL.tasks, document: TOOL.documents, session: TOOL.sessions, folder: TOOL.folders, handle: TOOL.handles,
};

export function folderTabTaps(storage: IndexedViewer, tabId: string, pane: FolderPane) {
  const drafts = glialTap({ binder: storage.binder, decl: editorDraft, grip: FOLDER_DRAFTS,
    fill: { domain: storage.slot(tabId), key: pane } });
  const report = createAtomValueTap(FOLDER_REPORT, { initial: {} });
  const pages = createAtomValueTap(FOLDER_PAGES, { initial: 1 });
  const drop = createAtomValueTap(FOLDER_DROP);
  return [
    drafts as unknown as Tap, report, pages, drop,
    createFunctionTap<{ plan: typeof READ_PLAN }, { catalog: typeof CATALOG; location: typeof LOCATION; pages: typeof FOLDER_PAGES }>({
      provides: [READ_PLAN], homeParamGrips: [CATALOG, LOCATION, FOLDER_PAGES],
      compute({ getHomeParam: home }) {
        const scope = home<'catalog'>(CATALOG);
        if (!scope) return new Map();
        const location = home<'location'>(LOCATION);
        const id = recordAt(location, scope.mount.mountId);
        const plan: ReadPlan = { summary: { request: { op: 'workspace.get', args: {} } } };
        if (pane !== 'results' || (id && location?.folderType)) {
          plan.folders = {
            request: { op: 'workspace.list', args: { view: 'folders', ...(id && pane !== 'explorer' ? { folder_id: id } : {}) } },
            rows: 'items', pages: pane === 'list' ? home<'pages'>(FOLDER_PAGES) : 'all',
          };
        }
        return new Map([[READ_PLAN, plan]]);
      },
    }),
    createFunctionTap<{ view: typeof FOLDER_VIEW; intent: typeof FOLDER_INTENT }, {
      catalog: typeof CATALOG; location: typeof LOCATION; local: typeof LOCATION_MODIFIER; result: typeof READ_RESULT;
      drafts: typeof FOLDER_DRAFTS; write: typeof WRITE; refresh: typeof READ_REFRESH; open: typeof DESKTOP_OPEN_TOOL;
      opening: typeof OPEN_FOLDER; results: typeof OPEN_FOLDER_RESULTS;
    }>({
      provides: [FOLDER_VIEW, FOLDER_INTENT],
      homeParamGrips: [CATALOG, LOCATION, LOCATION_MODIFIER, READ_RESULT, FOLDER_DRAFTS, WRITE, READ_REFRESH,
        DESKTOP_OPEN_TOOL, OPEN_FOLDER, OPEN_FOLDER_RESULTS],
      compute({ getHomeParam: home }) {
        const scope = home<'catalog'>(CATALOG);
        if (!scope) return new Map<typeof FOLDER_VIEW | typeof FOLDER_INTENT, undefined>([[FOLDER_VIEW, undefined], [FOLDER_INTENT, undefined]]);
        const mountId = scope.mount.mountId;
        const loc = home<'location'>(LOCATION);
        const id = recordAt(loc, mountId);
        const local = home<'local'>(LOCATION_MODIFIER);
        const data = home<'result'>(READ_RESULT);
        const folderType = pane === 'results' ? loc?.folderType : undefined;
        const page = data?.folders;
        const raw = page?.items as Item[] | undefined;
        const items = folderType && raw
          ? [...new Map(raw.filter(item => folderMemberType(item) === folderType)
            .map(item => [item.id, item])).values()]
          : raw;
        const writable = pane !== 'results' && data?.summary?.read_only === false;
        const title = pane === 'explorer' ? 'Folder Explorer' : pane === 'list' ? 'Folders'
          : [folderType ?? 'Folder Results', page?.folder_title].filter(Boolean).join(' — ');
        const key = JSON.stringify([mountId, scope.handle, id]);
        const form = home<'drafts'>(FOLDER_DRAFTS)?.[key];
        const persist = (next?: Form) => drafts.set({ ...drafts.get(), [key]: next });
        const write = home<'write'>(WRITE);
        const refresh = home<'refresh'>(READ_REFRESH);
        const navigate = (recordId?: string) => {
          pages.set(1);
          local?.set({ mountId, recordId });
        };
        const dispatch = (intent: FolderIntent) => {
          if (intent.kind === 'hover') { drop.set(intent.id); return; }
          if (report.get()?.busy) return;
          report.set({});
          if (intent.kind === 'open') {
            const item = intent.item;
            if (item.kind === 'folder') {
              if (pane === 'list') navigate(item.id);
              else home<'opening'>(OPEN_FOLDER)?.({ mountId, recordId: item.id, sourceTabId: tabId });
            } else {
              const toolId = openItemTools[item.kind ?? ''];
              if (toolId) home<'open'>(DESKTOP_OPEN_TOOL)?.({ toolId, params: { mountId, recordId: item.id } });
            }
            return;
          }
          if (intent.kind === 'type') {
            const { kind: _kind, id: recordId, type, ...measure } = intent;
            home<'results'>(OPEN_FOLDER_RESULTS)?.({ mountId, recordId, folderType: type, sourceTabId: tabId, ...measure });
            return;
          }
          if (intent.kind === 'back') { navigate(); return; }
          if (intent.kind === 'more') { pages.update(count => count + 1); return; }
          if (!writable || !write) return;
          const current = drafts.get()?.[key];
          switch (intent.kind) {
            case 'form': persist({ mode: intent.mode, source: intent.entry ? intent.id : undefined, id: intent.id, title: intent.title, name: '', entry: intent.entry ?? '', into: intent.id ?? '' }); return;
            case 'cancel': persist(); return;
            case 'input': if (current) persist({ ...current, [intent.name]: intent.value }); return;
          }
          let command: Omit<GyldRequest, 'v' | 'request_id'> | undefined;
          if (intent.kind === 'drop') {
            drop.set(undefined);
            const row = dragSource(intent.payload, mountId);
            if (row && row.entry !== intent.into && row.source !== intent.into) {
              command = { op: 'folder.move', args: { entry_id: row.entry, folder_id: intent.into, ...(row.source ? { from_folder_id: row.source } : {}) } };
            }
          } else if (current?.mode === 'create' && current.name.trim()) {
            command = { op: 'folder.create', args: { name: current.name.trim(), ...(current.id ? { parent_id: current.id } : {}) } };
          } else if (current?.mode === 'remove' && current.id) {
            command = { op: 'folder.remove', args: { folder_id: current.id } };
          } else if (current?.mode === 'move' && uuid.test(current.entry.trim()) && uuid.test(current.into.trim())) {
            command = { op: 'folder.move', args: { entry_id: current.entry.trim(), folder_id: current.into.trim(),
              ...(current.source ? { from_folder_id: current.source } : {}) } };
          }
          if (!command || !scope) { report.set({ error: 'Enter the folder and record fields for this action.' }); return; }
          report.set({ busy: true });
          const submitted = command;
          void write(scope, { v: 1, request_id: crypto.randomUUID(), ...submitted }).then(receipt => {
            if (drafts.get()?.[key]) persist();
            if (submitted.op === 'folder.remove' && local?.get().recordId === receipt.records?.folder) navigate();
            refresh?.refresh(true);
            report.set({ message: 'Saved to Gyldan.' });
          }).catch(error => report.set({ error: error instanceof Error ? error.message : String(error) }));
        };
        const state = Object.freeze({
          id, mountId, writable, folderType, title,
          subtitle: (data?.summary?.handle as { label?: string } | undefined)?.label ?? scope.mount.label,
          items, next: Boolean(page?.next_after), form: form && Object.freeze({ ...form }),
          ...(pane === 'explorer' && items ? { graph: arrangeFolders(items) } : {}),
        });
        return new Map<typeof FOLDER_VIEW | typeof FOLDER_INTENT, typeof state | typeof dispatch>(
          [[FOLDER_VIEW, state], [FOLDER_INTENT, dispatch]],
        );
      },
    }),
  ];
}

function dragSource(payload: Payload, mountId: string) {
  const raw = payload.getData('application/x-gyld-folder-entry');
  if (!raw || raw.length > 512) return undefined;
  try {
    const row = JSON.parse(raw);
    if (row.mountId === mountId && typeof row.entryId === 'string' && uuid.test(row.entryId)
      && (!row.fromFolderId || (typeof row.fromFolderId === 'string' && uuid.test(row.fromFolderId)))) {
      return { entry: row.entryId as string, source: row.fromFolderId as string | undefined };
    }
  } catch { /* Ignore unrelated drag data. */ }
}

function arrangeFolders(rows: Item[]) {
  const graph: Array<{ item: Item; depth: number }> = [];
  const visited = new Set<string>();
  const ids = new Set(rows.map(row => row.id));
  const sorted = [...rows].sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''));
  function place(item: Item, depth: number) {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    graph.push({ item, depth });
    for (const child of sorted) if (child.parent_ids?.includes(item.id)) place(child, depth + 1);
  }
  for (const row of sorted) if (!row.parent_ids?.some(id => ids.has(id))) place(row, 0);
  for (const row of sorted) place(row, 0);
  return graph;
}
