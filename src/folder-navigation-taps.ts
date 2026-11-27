import { defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, grok, main } from '@grythjs/plugin-api';
import { createAtomValueTap } from '@owebeeone/grip-react';
import {
  CANVAS_SIZE, DESKTOP_CURRENT, DESKTOP_FOCUSED_TAP, DESKTOP_WINDOWS_TAP,
  dockWindow, mergeWindows, openWindow, placeWindows, revealFrame, splitArea,
} from '@grythjs/desktop';
import { canSplitFolderResults, hasVerticalSplit } from './folder-results-model';
import { TOOL } from './tool-links';

type OpenFolder = { mountId: string; recordId: string; sourceTabId?: string };
type OpenResult = OpenFolder & { folderType: string; height: number; content: number; covered: boolean };
export const OPEN_FOLDER = defineGrip<(link: OpenFolder) => void>('Gyld.Folders.Open');
export const OPEN_FOLDER_RESULTS = defineGrip<(link: OpenResult) => void>('Gyld.FolderResults.Open');

export function folderNavigationTaps() {
  const windows = grok.query(DESKTOP_WINDOWS_TAP, main);
  const focus = grok.query(DESKTOP_FOCUSED_TAP, main);
  const desktop = grok.query(DESKTOP_CURRENT, main);
  const canvas = grok.query(CANVAS_SIZE, main);
  const open = grok.query(DESKTOP_OPEN_TOOL, main);
  const retarget = grok.query(DESKTOP_RETARGET_TAB, main);
  for (const drip of [windows, focus, desktop, canvas, open, retarget]) drip.subscribe(() => {});

  function openFolder({ mountId, recordId }: OpenFolder) {
    const desk = desktop.get() ?? 1;
    const list = windows.get()?.get() ?? [];
    const params = { mountId, recordId };
    for (const frame of [...list].reverse()) {
      const owner = list.find(item => item.id === frame.dock?.foundation) ?? frame;
      if (owner.desktop !== desk && !owner.sticky) continue;
      const tab = frame.tabs.find(item => item.facet === TOOL.folders);
      if (tab) { retarget.get()?.(tab.id, params); return; }
    }
    open.get()?.({ toolId: TOOL.folders, params });
  }

  function openResult(link: OpenResult) {
    const { height, content, covered, ...params } = link;
    const model = windows.get();
    const list = model?.get() ?? [];
    const desk = desktop.get() ?? 1;
    const source = list.find(frame => frame.tabs.some(tab => tab.id === link.sourceTabId));
    if (!model || !source) { open.get()?.({ toolId: TOOL.folderResults, params }); return; }
    const here = list.filter(frame => {
      const owner = list.find(item => item.id === frame.dock?.foundation) ?? frame;
      return owner.desktop === desk || owner.sticky;
    });
    const existing = here.flatMap(frame => frame.tabs).find(tab => tab.facet === TOOL.folderResults
      && tab.params?.mountId === link.mountId && tab.params.recordId === link.recordId && tab.params.folderType === link.folderType);
    if (existing) { retarget.get()?.(existing.id, params); return; }
    const stack = here.find(frame => frame.tabs.some(tab => tab.facet === TOOL.folderResults && tab.params?.sourceTabId === link.sourceTabId));
    const foundation = list.find(frame => frame.id === source.dock?.foundation)?.foundation;
    const layout = foundation?.layout;
    const inheritedSplit = Boolean(layout && source.dock && hasVerticalSplit(layout, source.dock.area));
    const split = canSplitFolderResults(height, content, covered, Boolean(stack) || inheritedSplit);
    const opened = openWindow(list, TOOL.folderResults, { w: 660, h: 560 }, desk, params);
    const active = opened.list.find(frame => frame.id === opened.id)?.activeTab;
    if (!active) return;
    let destination = opened.id;
    let result = opened.list;
    if (!split) {
      destination = stack?.id ?? source.id;
      result = mergeWindows(result, opened.id, destination);
    } else if (source.dock && layout && foundation) {
      const dock = source.dock;
      const divided = splitArea(layout, dock.area, 'column', false, true);
      result = dockWindow(result.map(frame => frame.id === dock.foundation
        ? { ...frame, foundation: { ...foundation, layout: divided.layout } } : frame), opened.id, dock.foundation, divided.newAreaId);
    } else {
      const placed = placeWindows(list, canvas.get() ?? { w: 0, h: 0 }).find(frame => frame.id === source.id);
      if (placed) {
        const half = placed.h / 2;
        result = result.map(frame => frame.id === source.id || frame.id === opened.id
          ? { ...frame, snap: undefined, x: placed.x, y: frame.id === source.id ? placed.y : placed.y + half, w: placed.w, h: half }
          : frame);
      }
    }
    model.set(revealFrame(result, destination, active));
    focus.get()?.set(destination);
  }

  grok.registerTap(createAtomValueTap(OPEN_FOLDER, { initial: openFolder }));
  grok.registerTap(createAtomValueTap(OPEN_FOLDER_RESULTS, { initial: openResult }));
}
