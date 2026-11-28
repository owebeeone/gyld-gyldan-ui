import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { ScopeTitle } from '../scope-title';
import { CONNECTION_STATUS } from '../catalog-connection';
import { READ_REFRESH, READ_RESULT, READ_STATUS } from '../catalog-reads';
import { writeFolderDrag } from '../folder-drag';
import { RecordHandles, type RecordPresence } from '../record-handles';
import { LOCATION, locationLink, recordAt, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { MORE, sessionsTabTaps } from './clean-sessions-taps';
import { OPEN_RECORD_LINK } from '../record-navigation-taps';

export const SESSIONS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Plugin.gyld.sessions');

interface Session extends RecordPresence {
  id: string;
  title?: string | null;
  description?: string | null;
  kind?: string | null;
  status?: string | null;
  task_id?: string | null;
}

function Sessions() {
  const data = useGrip(READ_RESULT);
  const status = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const more = useGrip(MORE);
  const location = useGrip(LOCATION);
  const connection = useGrip(CONNECTION_STATUS);
  const open = useGrip(OPEN_RECORD_LINK);
  const mountId = connection?.mount?.mountId;
  const project = data?.workspace?.project as { title?: string } | undefined;
  const rows = data?.sessions?.items as Session[] | undefined;
  const currentId = recordAt(location, mountId);
  const busy = status?.type === 'loading' || status?.type === 'stale-while-revalidate';
  const error = status?.type === 'error' || status?.type === 'stale-with-error' ? status.error.message : undefined;
  const hasNext = Boolean(data?.sessions?.next_after);
  const canFile = !!mountId && data?.workspace?.read_only === false && !connection?.selecting;

  return <article className="gyld-view">
    <header className="gyld-view-header"><h1>Sessions</h1><ScopeTitle project={project} handle={data?.workspace?.handle as { label?: string } | undefined} /></header>
    <div className="gyld-view-body">
      {currentId && rows && !busy && !error && !rows.some(row => row.id === currentId) && <p className="gyld-empty">
        {hasNext ? 'Load more sessions to find the linked session.' : 'This session is unavailable in the mounted project.'}
      </p>}
      <section className="gyld-section gyld-record-load-error" aria-busy={busy}>
        <div className="gyld-actions"><button type="button" disabled={!refresh || busy} onClick={() => refresh?.refresh(true)}>Refresh</button></div>
        {error && <p role="alert">{error}</p>}
        {busy && !rows && <p role="status">Loading from Gyldan…</p>}
        {rows?.length === 0 && <p className="gyld-empty">This project has no sessions.</p>}
        {!!rows?.length && <ul className="gyld-list">
          {rows.map(item => <li className="gyld-row" key={item.id}>
            <div className="gyld-row-main">
              <strong aria-current={item.id === currentId} draggable={canFile} onDragStart={event => {
                if (canFile) writeFolderDrag(event, mountId, item.id);
              }}>{item.title || 'Untitled session'}</strong>
              <RecordHandles record={item} />
              {item.description && <p className="gyld-meta">{item.description}</p>}
              {item.task_id && <button className="gyld-link" type="button" disabled={!open || !mountId || connection?.selecting}
                onClick={() => item.task_id && open?.({ toolId: TOOL.taskRecord, recordId: item.task_id })}>Open linked task</button>}
            </div>
            {item.kind && <span className="gyld-meta">{item.kind}</span>}
            {item.status && <span className="gyld-badge" data-status={item.status.toLowerCase()}>{item.status}</span>}
          </li>)}
        </ul>}
        {hasNext && <button type="button" disabled={!more || busy} onClick={more}>Load more</button>}
      </section>
    </div>
  </article>;
}

export function registerCleanSessions(storage: IndexedViewer) {
  addEntry(SESSIONS_PLUGIN, { tools: { [TOOL.sessions]: {
    label: 'Sessions', role: 'detail', defaultSize: { w: 660, h: 560 },
    windowComponent: Sessions, linkFields: [locationLink],
    tabTaps: tabId => sessionsTabTaps(storage, tabId),
  } } });
}
