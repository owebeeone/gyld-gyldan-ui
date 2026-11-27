import { defineGrip, tabLinkField } from '@grythjs/plugin-api';
import type { AtomTapHandle } from '@owebeeone/grip-react';

export const TOOL = {
  handles: 'gyld.handles', handleExplorer: 'gyld.handle-explorer', concepts: 'gyld.concepts',
  folders: 'gyld.folders', folderExplorer: 'gyld.folder-explorer', folderResults: 'gyld.folder-results',
  sessions: 'gyld.sessions', tasks: 'gyld.tasks', documents: 'gyld.documents', activity: 'gyld.activity',
  release: 'gyld.release-checklist',
} as const;
export type ToolId = typeof TOOL[keyof typeof TOOL];

export interface Location {
  recordId?: string;
  mountId?: string;
  folderType?: string;
  sourceTabId?: string;
  create?: boolean;
}
export const LOCATION = defineGrip<Readonly<Location>>('Gyld.Destination', {});
export const LOCATION_MODIFIER = defineGrip<AtomTapHandle<Readonly<Location>>>('Gyld.Destination.Modifier');
export const locationLink = tabLinkField(LOCATION, LOCATION_MODIFIER, param => {
  const values: Location = {};
  for (const key of ['recordId', 'mountId', 'folderType', 'sourceTabId'] as const) {
    const value = param?.[key];
    if (typeof value === 'string' && value !== '') values[key] = value;
  }
  if (param?.create === true) values.create = true;
  return Object.freeze(values);
}, value => ({
  recordId: value.recordId ?? null, mountId: value.mountId ?? null, folderType: value.folderType ?? null,
  sourceTabId: value.sourceTabId ?? null, create: value.create ?? false,
}), { inherited: true });

export function recordAt(location: Location | undefined, mountId: string | undefined) {
  return location?.mountId === undefined || location.mountId === mountId ? location?.recordId : undefined;
}
