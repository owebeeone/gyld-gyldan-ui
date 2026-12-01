import { defineGrip } from '@grythjs/plugin-api';
import { createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { CATALOG_HANDLE_SCOPE } from '../catalog-connection';
import { READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, type ReadPlan } from '../catalog-reads';
import { editorDraft, type IndexedViewer } from '../indexed-viewer';
import type { RecordPresence } from '../record-handles';
import { workspacePage } from '../workspace-page';

interface Requirement extends RecordPresence {
  id: string;
  title?: string | null;
  description?: string | null;
  kind?: string | null;
  status?: string | null;
}
export const RELEASE_VIEW = defineGrip<ReturnType<typeof workspacePage<Requirement>>>('Gyld.Release.View');

// Page demand belongs to the private tab slot and is kept separately for each handle.
type CountByHandle = Record<string, number>;
const PAGES = defineGrip<CountByHandle>('Gyld.Release.Pages');
export const MORE = defineGrip<(() => void) | undefined>('Gyld.Release.More');
const pageDemand = { ...editorDraft, glade_id: { id: 'gyld.viewer.release.pages' } };

export function releaseTabTaps(storage: IndexedViewer, tabId: string): Tap[] {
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
          requirements: { request: { op: 'workspace.list', args: { view: 'release' } }, pages: demand, rows: 'items' },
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
    createFunctionTap<{ view: typeof RELEASE_VIEW }, {
      result: typeof READ_RESULT; status: typeof READ_STATUS; refresh: typeof READ_REFRESH;
    }>({
      provides: [RELEASE_VIEW],
      homeParamGrips: [READ_RESULT, READ_STATUS, READ_REFRESH],
      compute: ({ getHomeParam: get }) => new Map([[RELEASE_VIEW,
        workspacePage<Requirement>(get<'result'>(READ_RESULT), 'requirements', get<'status'>(READ_STATUS), get<'refresh'>(READ_REFRESH)),
      ]]),
    })];
}
