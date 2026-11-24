import { registerView, TOOL } from '../links';
import { View } from '../ui';
import { useWorkspaceList, useWorkspaceMetadata, WorkspaceList } from '../workspace-views';

function ReleaseChecklist() {
  const { metadata } = useWorkspaceMetadata();
  const result = useWorkspaceList('release');
  return (
    <View title="Release checklist" subtitle={metadata?.project.title}>
      <WorkspaceList result={result} empty="This project has no requirements to verify." />
    </View>
  );
}

registerView(TOOL.release, 'Release checklist', 'activity', ReleaseChecklist);
