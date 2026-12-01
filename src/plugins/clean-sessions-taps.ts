import { defineGrip } from '@grythjs/plugin-api';
import { createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG_HANDLE_SCOPE, CONNECTION_STATUS } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, type ReadPlan } from '../catalog-reads';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import type { RecordPresence } from '../record-handles';
import { OPEN_RECORD_LINK } from '../record-navigation-taps';
import { LOCATION, recordAt, TOOL } from '../tool-links';
import { workspacePage } from '../workspace-page';

interface Session extends RecordPresence {
  id: string;
  title?: string | null;
  description?: string | null;
  kind?: string | null;
  status?: string | null;
  task_id?: string | null;
}
type OpenSessionRecord = (toolId: typeof TOOL.taskRecord | typeof TOOL.sessionInspector, recordId: string) => void;
export const SESSIONS_VIEW = defineGrip<ReturnType<typeof workspacePage<Session>> & {
  currentId?: string; filingMount?: string; open?: OpenSessionRecord;
}>('Gyld.Sessions.View');

// Page demand belongs to the private tab slot and is kept separately for each handle.
type CountByHandle = Record<string, number>;
const PAGES = defineGrip<CountByHandle>('Gyld.Sessions.Pages');
export const MORE = defineGrip<(() => void) | undefined>('Gyld.Sessions.More');
const pageDemand = { ...editorDraft, glade_id: { id: 'gyld.viewer.sessions.pages' } };

export function sessionsTabTaps(storage: IndexedViewer, tabId: string): Tap[] {
  const pages = glialTap<CountByHandle>({
    binder: storage.binder, decl: pageDemand, grip: PAGES,
    fill: { domain: storage.pageId, zone: 'private', key: storage.slot(tabId) },
  });
  return [pages as unknown as Tap,
    createFunctionTap<{ plan: typeof READ_PLAN; more: typeof MORE }, { pages: typeof PAGES; scope: typeof CATALOG_HANDLE_SCOPE }>({
      provides: [READ_PLAN, MORE], homeParamGrips: [PAGES, CATALOG_HANDLE_SCOPE],
      compute: ({ getHomeParam }) => {
        const scope = getHomeParam<'scope'>(CATALOG_HANDLE_SCOPE);
        const counts = getHomeParam<'pages'>(PAGES);
        const demand = scope === undefined ? 1 : counts?.[scope] ?? 1;
        const plan: ReadPlan = {
          sessions: { request: { op: 'workspace.list', args: { view: 'sessions' } }, pages: demand, rows: 'items' },
          workspace: { request: { op: 'workspace.get', args: {} } },
        };
        const more = scope === undefined ? undefined : () => {
          if (getHomeParam<'scope'>(CATALOG_HANDLE_SCOPE) !== scope) return;
          const current = pages.get() ?? {};
          pages.set({ ...current, [scope]: (current[scope] ?? 1) + 1 });
        };
        return new Map<typeof READ_PLAN | typeof MORE, ReadPlan | typeof more>([[READ_PLAN, plan], [MORE, more]]);
      },
    }),
    createFunctionTap<{ view: typeof SESSIONS_VIEW }, {
      result: typeof READ_RESULT; status: typeof READ_STATUS; refresh: typeof READ_REFRESH;
      connection: typeof CONNECTION_STATUS; open: typeof OPEN_RECORD_LINK; location: typeof LOCATION;
    }>({
      provides: [SESSIONS_VIEW],
      homeParamGrips: [READ_RESULT, READ_STATUS, READ_REFRESH, CONNECTION_STATUS, OPEN_RECORD_LINK, LOCATION],
      compute: ({ getHomeParam: get }) => {
        const connection = get<'connection'>(CONNECTION_STATUS);
        const mountId = connection?.mount?.mountId;
        const openRecord = get<'open'>(OPEN_RECORD_LINK);
        const open: OpenSessionRecord | undefined = openRecord && mountId && !connection?.selecting
          ? (toolId, recordId) => openRecord({ toolId, recordId }) : undefined;
        const page = workspacePage<Session>(get<'result'>(READ_RESULT), 'sessions', get<'status'>(READ_STATUS), get<'refresh'>(READ_REFRESH));
        return new Map([[SESSIONS_VIEW, {
          ...page, open, currentId: recordAt(get<'location'>(LOCATION), mountId),
          filingMount: page.writable && !connection?.selecting ? mountId : undefined,
        }]]);
      },
    })];
}
