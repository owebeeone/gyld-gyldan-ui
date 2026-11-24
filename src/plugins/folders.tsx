import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { hasFolderDrag, readFolderDrag, writeFolderDrag } from '../folder-drag';
import { useGyldConnection } from '../live-connection';
import { registerView, TOOL, useLocation } from '../links';
import { LinkButton, View } from '../ui';
import { useWorkspaceList, useWorkspaceMetadata, WorkspaceList, type WorkspaceItem } from '../workspace-views';
import { FileEntryForm, FolderSaveStatus, NewFolderForm, folderSavedEvent, useFolderWrites, type FolderAction } from './folder-actions';
import './folders.css';

type Panel = { kind: 'create' } | { kind: 'file'; entry?: WorkspaceItem };

function MountedFolders({ mountId }: { mountId?: string }) {
  const { location, select } = useLocation();
  const { selectingHandle } = useGyldConnection();
  const { metadata } = useWorkspaceMetadata();
  const folderId = location.recordId;
  const result = useWorkspaceList('folders', folderId);
  const refreshCurrent = useRef<(removedFolderId?: string) => void>(() => {});
  useLayoutEffect(() => {
    refreshCurrent.current = removedFolderId => {
      if (removedFolderId && removedFolderId === folderId) {
        openFolder();
      } else {
        void result.refresh();
      }
    };
  });
  useLayoutEffect(() => {
    function refreshAfterSave(event: Event) {
      if (event instanceof CustomEvent && event.detail?.mountId === mountId) {
        refreshCurrent.current(event.detail.removedFolderId);
      }
    }
    window.addEventListener(folderSavedEvent, refreshAfterSave);
    return () => window.removeEventListener(folderSavedEvent, refreshAfterSave);
  }, [mountId]);
  const [panel, setPanel] = useState<Panel>();
  const [notice, setNotice] = useState<string>();
  const [dropTarget, setDropTarget] = useState<string>();
  const writable = Boolean(mountId) && metadata?.read_only === false;
  const writes = useFolderWrites(mountId, writable && !selectingHandle, saved);
  const canOrganize = writable && !selectingHandle && !writes.busy && !writes.pending;

  function saved(action: FolderAction) {
    setPanel(undefined);
    if (action.op === 'folder.move') {
      setNotice(action.args.from_folder_id ? 'Entry moved.' : 'Entry added.');
    } else {
      setNotice(action.op === 'folder.create' ? 'Folder created.' : 'Folder removed.');
    }
  }

  function showPanel(next: Panel) {
    setNotice(undefined);
    writes.clearError();
    setPanel(next);
  }

  function openFolder(recordId?: string) {
    setPanel(undefined);
    setNotice(undefined);
    writes.clearError();
    select({ ...location, recordId, create: false });
  }

  function over(event: DragEvent<HTMLElement>, folder: string) {
    if (!canOrganize || !hasFolderDrag(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === 'move' ? 'move' : 'copy';
    setDropTarget(folder);
  }

  function leave(event: DragEvent<HTMLElement>, folder: string) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setDropTarget(previous => previous === folder ? undefined : previous);
  }

  function drop(event: DragEvent<HTMLElement>, folder: string) {
    if (!hasFolderDrag(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(undefined);
    const payload = readFolderDrag(event, mountId);
    if (!canOrganize || !payload || payload.entryId === folder || payload.fromFolderId === folder) {
      return;
    }
    setNotice(undefined);
    writes.submit({ op: 'folder.move', args: {
      entry_id: payload.entryId, folder_id: folder, from_folder_id: payload.fromFolderId,
    } });
  }

  function dropHandlers(folder: string | undefined) {
    return {
      'data-folder-drop-target': writable ? folder : undefined,
      'data-folder-drop-active': folder !== undefined && dropTarget === folder ? 'true' : undefined,
      onDragOver: folder ? (event: DragEvent<HTMLElement>) => over(event, folder) : undefined,
      onDragLeave: folder ? (event: DragEvent<HTMLElement>) => leave(event, folder) : undefined,
      onDrop: folder ? (event: DragEvent<HTMLElement>) => drop(event, folder) : undefined,
    };
  }

  function title(item: WorkspaceItem) {
    const destination = { ...location, recordId: item.id, create: false };
    const label = item.title || 'Untitled';
    switch (item.kind) {
      case 'folder': {
        return <button type="button" onClick={() => openFolder(item.id)}>{label}</button>;
      }
      case 'task': {
        return <LinkButton tool={TOOL.tasks} location={destination}>{label}</LinkButton>;
      }
      case 'document': {
        return <LinkButton tool={TOOL.documents} location={destination}>{label}</LinkButton>;
      }
      case 'session': {
        return <LinkButton tool={TOOL.sessions} location={destination}>{label}</LinkButton>;
      }
      default: {
        return <strong>{label}</strong>;
      }
    }
  }

  function row(item: WorkspaceItem) {
    return <div className="gyld-folder-entry"
      {...dropHandlers(item.kind === 'folder' ? item.id : undefined)}
      data-folder-entry={writable ? item.id : undefined}
      draggable={canOrganize}
      onDragStart={event => {
        if (canOrganize && mountId) {
          writeFolderDrag(event, mountId, item.id, folderId);
        }
      }}
      onDragEnd={() => setDropTarget(undefined)}>
      {title(item)}
    </div>;
  }

  return (
    <View title={result.folderTitle || 'Folders'} subtitle={metadata?.project.title} actions={
      <div className="gyld-actions">
        {folderId && <button type="button" onClick={() => openFolder()}>All folders</button>}
        {writable && <>
          <button type="button" disabled={!canOrganize} onClick={() => showPanel({ kind: 'create' })}>New folder</button>
          <button type="button" disabled={!canOrganize} onClick={() => showPanel({ kind: 'file' })}>Add to folder</button>
        </>}
      </div>
    }>
      <FolderSaveStatus writes={writes} writable={writable} switching={selectingHandle} />
      {notice && <p role="status">{notice}</p>}
      {writable && !writes.pending && panel?.kind === 'create' && <NewFolderForm parentId={folderId}
        busy={writes.busy || selectingHandle} onSubmit={writes.submit} onCancel={() => setPanel(undefined)} />}
      {writable && !writes.pending && panel?.kind === 'file' && <FileEntryForm key={panel.entry?.id ?? 'add'}
        entry={panel.entry} fromFolderId={panel.entry && folderId} currentFolderId={folderId}
        busy={writes.busy || selectingHandle} onSubmit={writes.submit} onCancel={() => setPanel(undefined)} />}
      <div className="gyld-folder-list" {...dropHandlers(folderId)}>
        <WorkspaceList
          result={result}
          renderTitle={row}
          renderActions={writable && folderId ? item => <button type="button" disabled={!canOrganize}
            className="gyld-folder-move" onClick={() => showPanel({ kind: 'file', entry: item })}>Move to folder</button> : undefined}
          empty={folderId ? 'This folder has no visible entries.' : 'This project has no visible folders.'}
        />
      </div>
    </View>
  );
}

function Folders() {
  const { mount } = useGyldConnection();
  return <MountedFolders key={mount?.mountId} mountId={mount?.mountId} />;
}

registerView(TOOL.folders, 'Folders', 'navigation', Folders);
