import { Desktop, registerDesktopTaps } from '@grythjs/desktop';
import { grok, main, PluginRegistryTap, WORKSPACE_NAME } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { createAtomValueTap, GripProvider } from '@owebeeone/grip-react';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { GyldConnectionProvider, useGyldConnection } from './live-connection';
import { ConnectionBar } from './connection-bar';
import { TOOL } from './links';
import { useWorkspaceMetadata, WorkspaceMetadataProvider } from './workspace-views';
import { openViewerSession } from './viewer-session';
import './plugins/handles';
import './plugins/handle-explorer';
import './plugins/concepts';
import './plugins/folders';
import './plugins/folder-explorer';
import './plugins/folder-results';
import './plugins/sessions';
import './plugins/tasks';
import './plugins/documents';
import './plugins/activity';
import './plugins/release';
import './viewer.css';

grok.registerTap(PluginRegistryTap);
const workspaceName = createAtomValueTap(WORKSPACE_NAME, { initial: 'Gyld on Gyldan' });
grok.registerTap(workspaceName);
registerSettingsTaps(grok);
function Workspace() {
  const { desktopVisible } = useGyldConnection();
  const { metadata } = useWorkspaceMetadata();
  const title = metadata?.project.title?.trim() || 'Gyld on Gyldan';
  useEffect(() => {
    workspaceName.set(title);
  }, [title]);
  return <div className="gyld-workspace">
    <ConnectionBar />
    {desktopVisible && <div className="gyld-desktop"><Desktop /></div>}
  </div>;
}

export async function boot(root: HTMLElement) {
  const viewerSessionId = await openViewerSession();
  registerDesktopTaps(grok, {
    entry: `gyld-live-project:${viewerSessionId}`,
    foundation: {
      layout: {
        id: 'root', size: 100, direction: 'row',
        children: [
          { id: 'navigation', size: 25 },
          { id: 'detail', size: 46 },
          { id: 'activity', size: 29 },
        ],
      },
      designate: {},
      fallback: 'detail',
    },
    locked: true,
    tools: [{ toolId: TOOL.handles }, { toolId: TOOL.tasks }, { toolId: TOOL.release }],
  });
  createRoot(root).render(
    <GripProvider grok={grok} context={main}>
      <GyldConnectionProvider viewerSessionId={viewerSessionId}>
        <WorkspaceMetadataProvider>
          <Workspace />
        </WorkspaceMetadataProvider>
      </GyldConnectionProvider>
    </GripProvider>,
  );
}
