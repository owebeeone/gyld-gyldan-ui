import { defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, grok, main, WORKSPACE_NAME } from '@grythjs/plugin-api';
import { DESKTOP_WINDOWS, DESKTOP_CURRENT } from '@grythjs/desktop';
import { createAtomValueTap, createFunctionTap, type AtomTapHandle } from '@owebeeone/grip-react';
import { READ_PLAN, READ_RESULT, type ReadPlan } from './catalog-reads';
import { TOOL } from './tool-links';

export const ACCESS = defineGrip<string>('Gyld.Connection.AccessInput', '');
export const ACCESS_MODIFIER = defineGrip<AtomTapHandle<string>>('Gyld.Connection.AccessInput.Modifier');
export const SHOW_HANDLES = defineGrip<() => void>('Gyld.Handles.Show');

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
    createAtomValueTap(ACCESS, { initial: '', handleGrip: ACCESS_MODIFIER }),
    createAtomValueTap(SHOW_HANDLES, { initial: handles }),
    createAtomValueTap(READ_PLAN, { initial: plan }),
    createFunctionTap<{ title: typeof WORKSPACE_NAME }, { result: typeof READ_RESULT }>({
      provides: [WORKSPACE_NAME], homeParamGrips: [READ_RESULT],
      compute({ getHomeParam }) {
        const project = getHomeParam<'result'>(READ_RESULT)?.summary?.project as { title?: string } | undefined;
        return new Map([[WORKSPACE_NAME, project?.title ?? 'Gyld on Gyldan']]);
      },
    }),
  ]) grok.registerTap(tap);
}
