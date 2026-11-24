import { registerView, TOOL, useLocation } from '../links';
import { writeFolderDrag } from '../folder-drag';
import { useGyldConnection } from '../live-connection';
import { Empty, LinkButton, View } from '../ui';
import { useWorkspaceList, useWorkspaceMetadata, WorkspaceList } from '../workspace-views';

function Sessions() {
  const { location } = useLocation();
  const { metadata } = useWorkspaceMetadata();
  const { mount, selectingHandle } = useGyldConnection();
  const result = useWorkspaceList('sessions');
  const selected = result.items?.find(item => item.id === location.recordId);
  return (
    <View title="Sessions" subtitle={metadata?.project.title}>
      {location.recordId && !selected && result.items && !result.busy && !result.error && (
        <Empty>{result.loadMore
          ? 'Load more sessions to find the linked session.'
          : 'This session is unavailable in the mounted project.'}</Empty>
      )}
      <WorkspaceList
        result={result}
        empty="This project has no sessions."
        renderTitle={item => <strong aria-current={item.id === selected?.id}
          draggable={!!mount && metadata?.read_only === false && !selectingHandle}
          onDragStart={event => {
            if (mount) {
              writeFolderDrag(event, mount.mountId, item.id);
            }
          }}>
          {item.title || 'Untitled session'}
        </strong>}
        renderActions={item => item.task_id && (
          <div className="gyld-actions">
            <LinkButton tool={TOOL.tasks} location={{ ...location, recordId: item.task_id }}>Open linked task</LinkButton>
          </div>
        )}
      />
    </View>
  );
}

registerView(TOOL.sessions, 'Sessions', 'detail', Sessions);
