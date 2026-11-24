import { useCallback } from 'react';
import { readFolderResults } from '../folder-results-model';
import { useGyldConnection, type GyldRequest } from '../live-connection';
import { registerView, TOOL, useLocation } from '../links';
import { Empty, LinkButton, View } from '../ui';
import { useWorkspaceMetadata, useWorkspaceRead, WorkspaceList, type WorkspaceItem, type WorkspacePage } from '../workspace-views';

function FolderResults() {
  const { location } = useLocation();
  const { invoke } = useGyldConnection();
  const { metadata } = useWorkspaceMetadata();
  const folderId = location.recordId;
  const type = location.folderType;
  const request = useCallback((signal: AbortSignal) => readFolderResults(after => {
    const args: GyldRequest['args'] = { view: 'folders', folder_id: folderId! };
    if (after) {
      args.after = after;
    }
    return invoke<WorkspacePage>({ v: 1, op: 'workspace.list', args }, signal);
  }, type!, signal), [folderId, invoke, type]);
  const key = location.mountId && folderId && type
    ? JSON.stringify([location.mountId, 'folder-results', folderId, type]) : undefined;
  const { data, busy, error, load } = useWorkspaceRead(key, request);

  function title(item: WorkspaceItem) {
    const tool = item.kind === 'document' ? TOOL.documents : item.kind === 'task' ? TOOL.tasks
      : item.kind === 'session' ? TOOL.sessions : item.kind === 'folder' ? TOOL.folders
        : item.kind === 'handle' ? TOOL.handles : undefined;
    return tool ? <LinkButton tool={tool} location={{ ...location, recordId: item.id, create: false }}>
      {item.title || 'Untitled'}
    </LinkButton> : <strong>{item.title || 'Untitled'}</strong>;
  }

  return <View title={type ? `${type}${data?.folderTitle ? ` — ${data.folderTitle}` : ''}` : 'Folder Results'}
    subtitle={metadata?.handle.label}>
    {!key ? <Empty>Choose a type inside a Folder Explorer node to see its entries.</Empty>
      : <WorkspaceList result={{ items: data?.items, busy, error, refresh: load,
        folderTitle: data?.folderTitle, loadMore: undefined }} renderTitle={title}
        empty={`This folder has no visible ${type!.toLowerCase()}.`} />}
  </View>;
}

registerView(TOOL.folderResults, 'Folder Results', 'detail', FolderResults);
