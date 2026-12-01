import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { ScopeTitle } from '../scope-title';
import { writeFolderDrag } from '../folder-drag';
import { RecordHandles } from '../record-handles';
import { locationLink, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { MORE, SESSIONS_VIEW, sessionsTabTaps } from './clean-sessions-taps';
import { SessionInspector } from './session-inspector';
import { sessionInspectorTaps } from './session-inspector-taps';

export const SESSIONS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Plugin.gyld.sessions');

function Sessions() {
  const view = useGrip(SESSIONS_VIEW);
  const more = useGrip(MORE);
  const { project, handle, rows, currentId, busy, error, refresh, hasNext, filingMount, open } = view ?? {};

  return <article className="gyld-view">
    <header className="gyld-view-header"><h1>Sessions</h1><ScopeTitle project={project} handle={handle} /></header>
    <div className="gyld-view-body">
      {currentId && rows && !busy && !error && !rows.some(row => row.id === currentId) && <p className="gyld-empty">
        {hasNext ? 'Load more sessions to find the linked session.' : 'This session is unavailable in the mounted project.'}
      </p>}
      <section className="gyld-section gyld-record-load-error" aria-busy={busy}>
        <div className="gyld-actions"><button type="button" disabled={!refresh || busy} onClick={refresh}>Refresh</button></div>
        {error && <p role="alert">{error}</p>}
        {busy && !rows && <p role="status">Loading from Gyldan…</p>}
        {rows?.length === 0 && <p className="gyld-empty">This project has no sessions.</p>}
        {!!rows?.length && <ul className="gyld-list">
          {rows.map(item => <li className="gyld-row" key={item.id}>
            <div className="gyld-row-main">
              <strong aria-current={item.id === currentId} draggable={!!filingMount} onDragStart={event => {
                if (filingMount) writeFolderDrag(event, filingMount, item.id);
              }}>{item.title || 'Untitled session'}</strong>
              <RecordHandles record={item} />
              {item.description && <p className="gyld-meta">{item.description}</p>}
              <button className="gyld-link" type="button" disabled={!open}
                aria-label={`Inspect ${item.title || 'untitled session'}`}
                onClick={() => open?.(TOOL.sessionInspector, item.id)}>Inspect session</button>
              {item.task_id && <button className="gyld-link" type="button" disabled={!open}
                onClick={() => item.task_id && open?.(TOOL.taskRecord, item.task_id)}>Open linked task</button>}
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
  addEntry(SESSIONS_PLUGIN, { tools: {
    [TOOL.sessions]: {
      label: 'Sessions', role: 'detail', defaultSize: { w: 660, h: 560 },
      windowComponent: Sessions, linkFields: [locationLink],
      tabTaps: tabId => sessionsTabTaps(storage, tabId),
    },
    [TOOL.sessionInspector]: {
      label: 'Session Inspector', role: 'detail', defaultSize: { w: 720, h: 620 },
      windowComponent: SessionInspector, linkFields: [locationLink], tabTaps: sessionInspectorTaps,
    },
  } });
}
