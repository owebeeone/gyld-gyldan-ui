import { Desktop, registerDesktopTaps } from '@grythjs/desktop';
import { grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { GripProvider, useGrip } from '@owebeeone/grip-react';
import { createRoot } from 'react-dom/client';
import type { ComponentType } from 'react';
import { browserSession } from './browser-session';
import { connectionTaps, CONNECTION_STATUS, type OpenDirectCatalog } from './catalog-connection';
import { catalogReadTaps } from './catalog-reads';
import { catalogWriteTaps } from './catalog-writes';
import { folderNavigationTaps } from './folder-navigation-taps';
import { openIndexedViewer } from './indexed-viewer';
import { recordNavigationTaps } from './record-navigation-taps';
import { registerCleanActivity } from './plugins/clean-activity';
import { registerCleanConcepts } from './plugins/clean-concepts';
import { registerCleanDocuments } from './plugins/clean-documents';
import { registerCleanFolders } from './plugins/clean-folders';
import { registerCleanHandles } from './plugins/clean-handles';
import { registerCleanRelease } from './plugins/clean-release';
import { registerCleanSessions } from './plugins/clean-sessions';
import { registerCleanTasks } from './plugins/clean-tasks';
import { registerGeneratedViews } from './plugins/generated-views';
import { TOOL } from './tool-links';
import { viewerToolbarTaps } from './viewer-toolbar-taps';
import { ViewerToolbar } from './viewer-toolbar';
import './viewer.css';

function Workspace({ Inspection }: { Inspection?: ComponentType }) {
  const status = useGrip(CONNECTION_STATUS)?.status;
  return <div className="gyld-workspace">
    <ViewerToolbar Inspection={Inspection} />
    {status === 'ready' && <div className="gyld-desktop"><Desktop /></div>}
  </div>;
}

export async function boot(root: HTMLElement, openDirect: OpenDirectCatalog) {
  const { sessionId, pageId } = await browserSession();
  const storage = await openIndexedViewer(pageId);
  grok.registerTap(PluginRegistryTap);
  registerSettingsTaps(grok);
  registerCleanHandles(storage);
  registerCleanFolders(storage);
  registerCleanTasks(storage);
  registerCleanDocuments(storage);
  registerCleanConcepts(storage);
  registerCleanSessions(storage);
  registerCleanActivity(storage);
  registerCleanRelease(storage);
  registerGeneratedViews(storage);
  registerDesktopTaps(grok, {
    entry: `gyld-live-project:${pageId}`, persistence: storage.desktop,
    foundation: {
      layout: { id: 'root', size: 100, direction: 'row', children: [
        { id: 'navigation', size: 25 }, { id: 'detail', size: 46 }, { id: 'activity', size: 29 },
      ] },
      designate: {}, fallback: 'detail',
    },
    locked: true,
    tools: [{ toolId: TOOL.handles }, { toolId: TOOL.tasks }, { toolId: TOOL.release }],
  });
  connectionTaps(sessionId, openDirect);
  await catalogReadTaps(pageId);
  catalogWriteTaps(storage);
  recordNavigationTaps();
  folderNavigationTaps();
  viewerToolbarTaps();
  let Inspection: ComponentType | undefined;
  if (import.meta.env.DEV && __GYLD_ASSISTANCE__) {
    const [{ inspectionTaps }, view] = await Promise.all([import('./debug/inspection-taps'), import('./debug/inspection-view')]);
    inspectionTaps();
    Inspection = view.InspectionView;
  }
  createRoot(root).render(<GripProvider grok={grok} context={main}><Workspace Inspection={Inspection} /></GripProvider>);
}
