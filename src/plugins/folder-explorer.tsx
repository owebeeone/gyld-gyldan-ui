import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ToolViewProps } from '@grythjs/plugin-api';
import { FolderGraph, type FolderContentCount, type FolderGraphNode } from '../folder-graph';
import { useGyldConnection, type GyldRequest } from '../live-connection';
import { TOOL, registerView, useOpenFolder } from '../links';
import { useOpenFolderResults } from '../folder-results-navigation';
import { Empty, View } from '../ui';
import { useWorkspaceMetadata, useWorkspaceRead, type WorkspaceItem } from '../workspace-views';
import { FolderSaveStatus, NewFolderForm, folderSavedEvent, useFolderWrites } from './folder-actions';

type FolderPanel = { kind: 'create' | 'remove'; folder: FolderGraphNode };

interface FolderOutlinePage {
  items: (WorkspaceItem & { parent_ids: string[]; folder_counts: FolderContentCount[] })[];
  next_after: string | null;
}

async function listFolders(invoke: ReturnType<typeof useGyldConnection>['invoke'], signal: AbortSignal) {
  const nodes: FolderGraphNode[] = [];
  const cursors = new Set<string>();
  let after: string | undefined;
  do {
    signal.throwIfAborted();
    const args: GyldRequest['args'] = { view: 'folders' };
    if (after) {
      args.after = after;
    }
    const page = await invoke<FolderOutlinePage>({ v: 1, op: 'workspace.list', args }, signal);
    for (const folder of page.items) {
      if (!Array.isArray(folder.parent_ids) || !Array.isArray(folder.folder_counts)) {
        throw new Error('Folder summaries are unavailable.');
      }
      nodes.push({ id: folder.id, label: folder.title || 'Untitled folder', parentIds: folder.parent_ids,
        counts: folder.folder_counts, present_in: folder.present_in, differs_from_parent: folder.differs_from_parent });
    }
    after = page.next_after ?? undefined;
    if (after) {
      if (cursors.has(after)) {
        throw new Error('The folder list repeated a page.');
      }
      cursors.add(after);
    }
  } while (after);
  return nodes;
}

function RemoveFolderDialog({ label, disabled, onCancel, onConfirm }: {
  label: string;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return <dialog className="gyld-folder-confirm" ref={ref} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => {
      event.preventDefault();
      onCancel();
    }}>
    <h2 id={titleId}>Remove folder</h2>
    <p id={descriptionId}>Remove “{label}” from this handle? Only empty folders can be removed.</p>
    <div className="gyld-actions">
      <button type="button" autoFocus onClick={onCancel}>Cancel</button>
      <button type="button" disabled={disabled} onClick={onConfirm}>Remove folder</button>
    </div>
  </dialog>;
}

function MountedFolderExplorer({ mountId, tabId }: { mountId?: string; tabId: string }) {
  const host = useRef<HTMLDivElement>(null);
  const openResults = useOpenFolderResults(tabId, host);
  const { invoke, selectingHandle } = useGyldConnection();
  const { metadata } = useWorkspaceMetadata();
  const { openFolder, selectedFolderId } = useOpenFolder();
  const [panel, setPanel] = useState<FolderPanel>();
  const [notice, setNotice] = useState<string>();
  const writable = Boolean(mountId) && metadata?.read_only === false;
  const writes = useFolderWrites(mountId, writable && !selectingHandle, action => {
    setPanel(undefined);
    if (action.op === 'folder.move') {
      setNotice(action.args.from_folder_id ? 'Entry moved.' : 'Entry added.');
    } else {
      setNotice(action.op === 'folder.create' ? 'Subfolder created.' : 'Folder removed.');
    }
  });
  const canOrganize = writable && !selectingHandle && !writes.busy && !writes.pending;
  const request = useCallback((signal: AbortSignal) => listFolders(invoke, signal), [invoke]);
  const { data, busy, error, load } = useWorkspaceRead(mountId && `${mountId}:folder-outline`, request);
  useEffect(() => {
    function refreshAfterSave(event: Event) {
      if (event instanceof CustomEvent && event.detail?.mountId === mountId) {
        void load();
      }
    }
    window.addEventListener(folderSavedEvent, refreshAfterSave);
    return () => window.removeEventListener(folderSavedEvent, refreshAfterSave);
  }, [load, mountId]);

  function showPanel(kind: FolderPanel['kind'], id: string) {
    const folder = data?.find(node => node.id === id);
    if (folder && canOrganize) {
      setNotice(undefined);
      writes.clearError();
      setPanel({ kind, folder });
    }
  }

  function fileEntry(folderId: string, entryId: string, fromFolderId?: string) {
    if (canOrganize) {
      setNotice(undefined);
      writes.submit({ op: 'folder.move', args: {
        entry_id: entryId, folder_id: folderId, from_folder_id: fromFolderId,
      } });
    }
  }

  return <div className="gyld-folder-explorer-host" ref={host}><View title="Folder Explorer" subtitle={metadata?.handle.label} actions={
    <button type="button" disabled={!mountId || busy || selectingHandle} onClick={() => void load()}>Refresh</button>
  }>
    {error && <p role="alert">{error}</p>}
    <FolderSaveStatus writes={writes} writable={writable} switching={selectingHandle} />
    {notice && <p role="status">{notice}</p>}
    {writable && !writes.pending && panel?.kind === 'create' && <NewFolderForm parentId={panel.folder.id}
      parentLabel={panel.folder.label} busy={writes.busy || selectingHandle} onSubmit={writes.submit}
      onCancel={() => setPanel(undefined)} />}
    {panel?.kind === 'remove' && <RemoveFolderDialog label={panel.folder.label} disabled={!canOrganize}
      onCancel={() => setPanel(undefined)} onConfirm={() => {
        if (canOrganize) {
          writes.submit({ op: 'folder.remove', args: { folder_id: panel.folder.id } });
          setPanel(undefined);
        }
      }} />}
    {busy && !data && <p role="status">Loading folders from Gyldan…</p>}
    {data?.length === 0 && <Empty>This handle has no project folders.</Empty>}
    {!!data?.length && <FolderGraph nodes={data} busy={busy || selectingHandle} activeId={selectedFolderId} mountId={mountId}
      writable={canOrganize} onFileEntry={fileEntry}
      onOpenType={(id, type) => {
        if (!selectingHandle) {
          openResults(id, type);
        }
      }}
      onCreateSubfolder={id => showPanel('create', id)} onRemoveFolder={id => showPanel('remove', id)}
      onOpen={id => {
        if (!selectingHandle) {
          openFolder(id);
        }
      }} />}
  </View></div>;
}

function FolderExplorer({ tabId }: ToolViewProps) {
  const { mount } = useGyldConnection();
  return <MountedFolderExplorer key={mount?.mountId} mountId={mount?.mountId} tabId={tabId} />;
}

registerView(TOOL.folderExplorer, 'Folder Explorer', 'navigation', FolderExplorer);
