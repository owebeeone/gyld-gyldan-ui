import { DESKTOP_CURRENT, DESKTOP_WINDOWS } from '@grythjs/desktop';
import {
  addEntry, defineGrip, DESKTOP_OPEN_TOOL, DESKTOP_RETARGET_TAB, tabLinkField, type GrythPlugin, type ToolView,
} from '@grythjs/plugin-api';
import { useGrip, type AtomTapHandle } from '@owebeeone/grip-react';
import { LIVE_HANDLE_ID, useGyldConnection } from './live-connection';

export const TOOL = {
  handles: 'gyld.handles',
  handleExplorer: 'gyld.handle-explorer',
  concepts: 'gyld.concepts',
  folders: 'gyld.folders',
  folderExplorer: 'gyld.folder-explorer',
  folderResults: 'gyld.folder-results',
  sessions: 'gyld.sessions',
  tasks: 'gyld.tasks',
  documents: 'gyld.documents',
  activity: 'gyld.activity',
  release: 'gyld.release-checklist',
} as const;

export type GyldTool = typeof TOOL[keyof typeof TOOL];

export interface Location {
  handleId: string;
  recordId?: string;
  mountId?: string;
  create?: boolean;
  folderType?: string;
  sourceTabId?: string;
}

const defaultLocation: Location = { handleId: LIVE_HANDLE_ID };
const locationGrip = defineGrip<Location>('Gyld.ViewLocation', defaultLocation);
const locationTap = defineGrip<AtomTapHandle<Location>>('Gyld.ViewLocation.Tap');

function readLocation(params?: Record<string, unknown>): Location {
  const recordId = params?.recordId;
  const mountId = params?.mountId;
  return {
    handleId: typeof params?.handleId === 'string' ? params.handleId : LIVE_HANDLE_ID,
    recordId: typeof recordId === 'string' && recordId ? recordId : undefined,
    ...(typeof mountId === 'string' && mountId ? { mountId } : {}),
    ...(params?.create === true ? { create: true } : {}),
    ...(typeof params?.folderType === 'string' ? { folderType: params.folderType } : {}),
    ...(typeof params?.sourceTabId === 'string' ? { sourceTabId: params.sourceTabId } : {}),
  };
}

function writeLocation(location: Location): Record<string, unknown> {
  return {
    handleId: location.handleId,
    recordId: location.recordId ?? null,
    ...(location.mountId ? { mountId: location.mountId } : {}),
    create: location.create === true,
    ...(location.folderType ? { folderType: location.folderType } : {}),
    ...(location.sourceTabId ? { sourceTabId: location.sourceTabId } : {}),
  };
}

const locationField = tabLinkField(locationGrip, locationTap, readLocation, writeLocation);

export function registerView(toolId: GyldTool, label: string, role: string, windowComponent: ToolView) {
  const plugin = defineGrip<GrythPlugin>(`Gyld.Plugin.${toolId}`);
  addEntry(plugin, {
    tools: {
      [toolId]: {
        label, role, windowComponent,
        defaultSize: { w: role === 'stage' ? 760 : role === 'detail' ? 660 : 430, h: 560 },
        linkFields: [locationField],
      },
    },
  });
}

export function useLocation() {
  const stored = useGrip(locationGrip) ?? defaultLocation;
  const tap = useGrip(locationTap);
  const { activeHandleId, mount } = useGyldConnection();
  const mountId = mount?.mountId;
  const handleId = activeHandleId ?? LIVE_HANDLE_ID;
  const location: Location = mountId && stored.mountId === mountId
    ? { ...stored, handleId, mountId }
    : { handleId, mountId };
  return { location, select: (next: Location) => tap?.set({ ...next, handleId, mountId }) };
}

export function useOpenView() {
  const open = useGrip(DESKTOP_OPEN_TOOL);
  return open ? (tool: GyldTool, location: Location) => open({
    toolId: tool, params: writeLocation(location),
  }) : undefined;
}

export function useOpenFolder() {
  const desktop = useGrip(DESKTOP_CURRENT) ?? 1;
  const windows = useGrip(DESKTOP_WINDOWS) ?? [];
  const retarget = useGrip(DESKTOP_RETARGET_TAB);
  const open = useOpenView();
  const { location } = useLocation();
  const folder = windows.slice().reverse().find(frame => {
    const foundationId = frame.dock?.foundation;
    const host = foundationId ? windows.find(window => window.id === foundationId) ?? frame : frame;
    return host.desktop === desktop && frame.tabs.some(tab => tab.facet === TOOL.folders);
  })?.tabs.find(tab => tab.facet === TOOL.folders);

  return {
    selectedFolderId: folder?.params?.mountId === location.mountId ? readLocation(folder?.params).recordId : undefined,
    openFolder(recordId: string) {
      if (!location.mountId) {
        return;
      }
      const next = { ...location, recordId, create: false };
      if (folder && retarget) {
        retarget(folder.id, writeLocation(next));
      } else {
        open?.(TOOL.folders, next);
      }
    },
  };
}
