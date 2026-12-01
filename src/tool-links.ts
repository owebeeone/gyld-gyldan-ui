import { defineGrip, tabLinkField } from '@grythjs/plugin-api';
import type { AtomTapHandle } from '@owebeeone/grip-react';

export const TOOL = {
  handles: 'gyld.handles', handleExplorer: 'gyld.handle-explorer', concepts: 'gyld.concepts',
  folders: 'gyld.folders', folderExplorer: 'gyld.folder-explorer', folderResults: 'gyld.folder-results',
  sessions: 'gyld.sessions', sessionInspector: 'gyld.session-inspector', tasks: 'gyld.tasks', documents: 'gyld.documents', activity: 'gyld.activity',
  taskRecord: 'gyld.task-record', documentRecord: 'gyld.document-record',
  generatedView: 'gyld.generated-view', viewLibrary: 'gyld.views',
  release: 'gyld.release-checklist',
} as const;
export type ToolId = typeof TOOL[keyof typeof TOOL];

export interface Location {
  recordId?: string;
  mountId?: string;
  handleId?: string | null;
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
  if (param?.handleId === null || (typeof param?.handleId === 'string' && param.handleId !== '')) values.handleId = param.handleId;
  return Object.freeze(values);
}, value => ({
  recordId: value.recordId ?? null, mountId: value.mountId ?? null, folderType: value.folderType ?? null,
  sourceTabId: value.sourceTabId ?? null, create: value.create ?? false,
  ...(value.handleId === undefined ? {} : { handleId: value.handleId }),
}), { inherited: true });

export function recordAt(location: Location | undefined, mountId: string | undefined) {
  return location?.mountId === undefined || location.mountId === mountId ? location?.recordId : undefined;
}

export function catalogMatchesLocation(location: Location | undefined, catalog: { mount: { mountId: string }; handle: string | null }) {
  return (location?.mountId === undefined || location.mountId === catalog.mount.mountId)
    && (location?.handleId === undefined || location.handleId === catalog.handle);
}
