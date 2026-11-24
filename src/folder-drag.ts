import type { DragEvent } from 'react';

const mime = 'application/x-gyld-folder-entry';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function hasFolderDrag(event: DragEvent) {
  return event.dataTransfer.types.includes(mime);
}

export function writeFolderDrag(event: DragEvent, mountId: string, entryId: string, fromFolderId?: string) {
  event.dataTransfer.effectAllowed = fromFolderId ? 'move' : 'copy';
  event.dataTransfer.setData(mime, JSON.stringify({ mountId, entryId, fromFolderId }));
}

export function readFolderDrag(event: DragEvent, mountId: string | undefined): {
  entryId: string;
  fromFolderId?: string;
} | undefined {
  const payload = event.dataTransfer.getData(mime);
  if (!mountId || !payload || payload.length > 512) {
    return;
  }
  try {
    const value = JSON.parse(payload);
    if (value?.mountId === mountId && typeof value.entryId === 'string' && uuid.test(value.entryId) &&
        (value.fromFolderId === undefined || (typeof value.fromFolderId === 'string' && uuid.test(value.fromFolderId)))) {
      return { entryId: value.entryId, fromFolderId: value.fromFolderId };
    }
  } catch {
    return;
  }
}
