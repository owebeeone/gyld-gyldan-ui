import { defineGrip } from '@grythjs/plugin-api';
import { createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG_HANDLE_SCOPE } from '../catalog-connection';
import { READ_PLAN, type ReadPlan } from '../catalog-reads';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';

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
    })];
}
