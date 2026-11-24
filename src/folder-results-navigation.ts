import { type RefObject } from 'react';
import { useGrip } from '@owebeeone/grip-react';
import {
  CANVAS_SIZE, DESKTOP_CURRENT, DESKTOP_FOCUSED_TAP, DESKTOP_WINDOWS_TAP,
  dockWindow, mergeWindows, openWindow, placeWindows, revealFrame, splitArea,
} from '@grythjs/desktop';
import { DESKTOP_RETARGET_TAB } from '@grythjs/plugin-api';
import { canSplitFolderResults, hasVerticalSplit } from './folder-results-model';
import { TOOL, useLocation, useOpenView } from './links';

function isOccluded(host: HTMLElement) {
  const frame = host.closest('.gwin');
  const rect = host.getBoundingClientRect();
  // The shell's border can extend one CSS pixel beyond its canvas.
  if (!frame || rect.width <= 0 || rect.height <= 0 || rect.left < -2 || rect.top < -2
    || rect.right > window.innerWidth + 2 || rect.bottom > window.innerHeight + 2) {
    return true;
  }
  const z = Number(getComputedStyle(frame).zIndex) || 0;
  for (const other of document.querySelectorAll('.gwin:not(.foundation)')) {
    if (other === frame || Number(getComputedStyle(other).zIndex) <= z) {
      continue;
    }
    const box = other.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && box.left < rect.right && box.right > rect.left
      && box.top < rect.bottom && box.bottom > rect.top) {
      return true;
    }
  }
  // Also notice overlays outside the window stack, such as a dialog.
  // Splitter hit targets overlap pane edges; sample inside their gutters.
  const inset = Math.min(16, rect.width / 4, rect.height / 4);
  for (const x of [rect.left + inset, (rect.left + rect.right) / 2, rect.right - inset]) {
    for (const y of [rect.top + inset, (rect.top + rect.bottom) / 2, rect.bottom - inset]) {
      const visible = document.elementFromPoint(x, y);
      if (!visible || !frame.contains(visible)) {
        return true;
      }
    }
  }
  return false;
}

export function useOpenFolderResults(sourceTabId: string, host: RefObject<HTMLDivElement | null>) {
  const windows = useGrip(DESKTOP_WINDOWS_TAP);
  const focus = useGrip(DESKTOP_FOCUSED_TAP);
  const desktop = useGrip(DESKTOP_CURRENT) ?? 1;
  const canvas = useGrip(CANVAS_SIZE) ?? { w: 0, h: 0 };
  const retarget = useGrip(DESKTOP_RETARGET_TAB);
  const open = useOpenView();
  const { location } = useLocation();

  return (folderId: string, folderType: string) => {
    if (!location.mountId) {
      return;
    }
    const next = { ...location, recordId: folderId, folderType, sourceTabId, create: false };
    if (!windows) {
      open?.(TOOL.folderResults, next);
      return;
    }
    const list = windows.get();
    const source = list.find(frame => frame.tabs.some(tab => tab.id === sourceTabId));
    if (!source) {
      open?.(TOOL.folderResults, next);
      return;
    }
    const onDesktop = (frame: typeof source) => {
      const owner = list.find(window => window.id === frame.dock?.foundation) ?? frame;
      return owner.desktop === desktop || owner.sticky;
    };
    const match = list.filter(onDesktop).flatMap(frame => frame.tabs).find(tab =>
      tab.facet === TOOL.folderResults && tab.params?.mountId === location.mountId
      && tab.params?.recordId === folderId && tab.params?.folderType === folderType);
    if (match && retarget) {
      retarget(match.id, next);
      return;
    }
    const related = list.find(frame => onDesktop(frame) && frame.tabs.some(tab =>
      tab.facet === TOOL.folderResults && tab.params?.sourceTabId === sourceTabId));
    const foundation = list.find(frame => frame.id === source.dock?.foundation);
    const element = host.current;
    const rect = element?.getBoundingClientRect();
    const graph = element?.querySelector('.gyld-folder-graph');
    const body = element?.querySelector('.gyld-view-body');
    const view = element?.querySelector('.gyld-view');
    const graphBottom = graph?.getBoundingClientRect().bottom;
    const contentHeight = rect && graphBottom !== undefined ? graphBottom - rect.top : Infinity;
    const alreadySplit = Boolean(related || (foundation?.foundation && source.dock
      && hasVerticalSplit(foundation.foundation.layout, source.dock.area)));
    const split = element && rect && body && graph && view
      && view.scrollHeight <= view.clientHeight + 1
      && body.scrollHeight <= body.clientHeight + 1
      && graph.scrollHeight <= graph.clientHeight + 1 && graph.scrollWidth <= graph.clientWidth + 1
      && canSplitFolderResults(rect.height, contentHeight, isOccluded(element), alreadySplit);
    const params = { ...next };
    const created = openWindow(list, TOOL.folderResults, { w: 660, h: 560 }, desktop, params);
    let result = created.list;
    let destination = created.id;
    const tabId = result.find(frame => frame.id === created.id)!.activeTab;
    if (split && source.dock && foundation?.foundation) {
      const divided = splitArea(foundation.foundation.layout, source.dock.area, 'column', false, true);
      result = result.map(frame => frame.id === foundation.id
        ? { ...frame, foundation: { ...foundation.foundation!, layout: divided.layout } } : frame);
      result = dockWindow(result, created.id, foundation.id, divided.newAreaId);
    } else if (split && !source.dock) {
      const placed = placeWindows(list, canvas).find(frame => frame.id === source.id)!;
      const half = placed.h / 2;
      result = result.map(frame => {
        if (frame.id === source.id) {
          return { ...frame, x: placed.x, y: placed.y, w: placed.w, h: half, snap: undefined };
        }
        if (frame.id === created.id) {
          return { ...frame, x: placed.x, y: placed.y + half, w: placed.w, h: half };
        }
        return frame;
      });
    } else {
      destination = related?.id ?? source.id;
      result = mergeWindows(result, created.id, destination);
    }
    windows.set(revealFrame(result, destination, tabId));
    focus?.set(destination);
    retarget?.(tabId, params);
  };
}
