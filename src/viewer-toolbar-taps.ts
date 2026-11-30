import { defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, grok, main, WORKSPACE_NAME } from '@grythjs/plugin-api';
import { DESKTOP_WINDOWS, DESKTOP_CURRENT } from '@grythjs/desktop';
import { createAtomValueTap, createFunctionTap } from '@owebeeone/grip-react';
import { READ_PLAN, READ_REFRESH, READ_RESULT, READ_STATUS, type ReadPlan } from './catalog-reads';
import { TOOL } from './tool-links';

export const SHOW_HANDLES = defineGrip<() => void>('Gyld.Handles.Show');
export const VIEWER_PROJECT = defineGrip<{
  title?: string; handle?: { label?: string }; writable: boolean; retry?: () => void;
}>('Gyld.Toolbar.Project');

export function viewerToolbarTaps() {
  const windows = grok.query(DESKTOP_WINDOWS, main);
  const desk = grok.query(DESKTOP_CURRENT, main);
  const open = grok.query(DESKTOP_OPEN_TOOL, main);
  const retarget = grok.query(DESKTOP_RETARGET_TAB, main);
  for (const drip of [windows, desk, open, retarget]) drip.subscribe(() => {});
  function handles() {
    const layout = windows.get() ?? [];
    const desktop = desk.get() ?? 1;
    for (const frame of [...layout].reverse()) {
      const owner = layout.find(item => item.id === frame.dock?.foundation) ?? frame;
      if (owner.desktop !== desktop && !owner.sticky) continue;
      const tab = frame.tabs.find(item => item.facet === TOOL.handles);
      if (tab) { retarget.get()?.(tab.id, tab.params ?? {}); return; }
    }
    open.get()?.({ toolId: TOOL.handles });
  }
  const plan: ReadPlan = { summary: { request: { op: 'workspace.get', args: {} } } };
  for (const tap of [
    createAtomValueTap(SHOW_HANDLES, { initial: handles }),
    createAtomValueTap(READ_PLAN, { initial: plan }),
    createFunctionTap<{ title: typeof WORKSPACE_NAME; project: typeof VIEWER_PROJECT }, {
      result: typeof READ_RESULT; status: typeof READ_STATUS; refresh: typeof READ_REFRESH;
    }>({
      provides: [WORKSPACE_NAME, VIEWER_PROJECT], homeParamGrips: [READ_RESULT, READ_STATUS, READ_REFRESH],
      compute({ getHomeParam }) {
        const data = getHomeParam<'result'>(READ_RESULT)?.summary;
        const title = (data?.project as { title?: string } | undefined)?.title;
        const handle = data?.handle as { label?: string } | undefined;
        const refresh = getHomeParam<'refresh'>(READ_REFRESH);
        const retry = refresh && getHomeParam<'status'>(READ_STATUS)?.state.type === 'error'
          ? () => refresh.retry(true) : undefined;
        const project = { title, handle, writable: data?.read_only === false, retry };
        return new Map<typeof WORKSPACE_NAME | typeof VIEWER_PROJECT, string | typeof project>(
          [[WORKSPACE_NAME, title ?? 'Gyld on Gyldan'], [VIEWER_PROJECT, project]]);
      },
    }),
  ]) grok.registerTap(tap);
}
