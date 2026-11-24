import { registerView, TOOL, useLocation } from '../links';
import { LinkButton, View } from '../ui';
import { useWorkspaceList, useWorkspaceMetadata, WorkspaceList, type WorkspaceItem } from '../workspace-views';

function Activity() {
  const { location } = useLocation();
  const { metadata } = useWorkspaceMetadata();
  const result = useWorkspaceList('activity');

  function links(item: WorkspaceItem) {
    if (!item.task_id && !item.document_id) {
      return null;
    }
    return (
      <div className="gyld-actions">
        {item.task_id && <LinkButton tool={TOOL.tasks} location={{ ...location, recordId: item.task_id }}>Open task</LinkButton>}
        {item.document_id && <LinkButton tool={TOOL.documents} location={{ ...location, recordId: item.document_id }}>Open document</LinkButton>}
      </div>
    );
  }

  return (
    <View title="Published outputs" subtitle={metadata?.project.title}>
      <WorkspaceList result={result} empty="This project has no published work-item outputs." renderActions={links} />
    </View>
  );
}

registerView(TOOL.activity, 'Activity', 'activity', Activity);
