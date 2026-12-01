import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { ScopeTitle } from '../scope-title';
import { RecordHandles } from '../record-handles';
import { locationLink, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { ACTIVITY_VIEW, MORE, activityTabTaps } from './clean-activity-taps';

export const ACTIVITY_PLUGIN = defineGrip<GrythPlugin>('Gyld.Plugin.gyld.activity');

function Activity() {
  const view = useGrip(ACTIVITY_VIEW);
  const more = useGrip(MORE);
  const { rows: outputs, project, handle, busy, error, refresh, open, hasNext } = view ?? {};

  return <article className="gyld-view">
    <header className="gyld-view-header"><h1>Published outputs</h1><ScopeTitle project={project} handle={handle} /></header>
    <div className="gyld-view-body">
      <section className="gyld-section gyld-record-load-error" aria-busy={busy}>
        <div className="gyld-actions"><button type="button" disabled={!refresh || busy} onClick={refresh}>Refresh</button></div>
        {error && <p role="alert">{error}</p>}
        {busy && !outputs && <p role="status">Loading from Gyldan…</p>}
        {outputs?.length === 0 && <p className="gyld-empty">This project has no published work-item outputs.</p>}
        {!!outputs?.length && <ul className="gyld-list">
          {outputs.map(item => <li className="gyld-row" key={item.id}>
            <div className="gyld-row-main">
              <strong>{item.title || 'Untitled'}</strong>
              <RecordHandles record={item} />
              {item.description && <p className="gyld-meta">{item.description}</p>}
              {(item.task_id || item.document_id) && <div className="gyld-actions">
                {item.task_id && <button className="gyld-link" type="button" disabled={!open}
                  onClick={() => item.task_id && open?.(TOOL.taskRecord, item.task_id)}>Open task</button>}
                {item.document_id && <button className="gyld-link" type="button" disabled={!open}
                  onClick={() => item.document_id && open?.(TOOL.documentRecord, item.document_id)}>Open document</button>}
              </div>}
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

export function registerCleanActivity(storage: IndexedViewer) {
  addEntry(ACTIVITY_PLUGIN, { tools: { [TOOL.activity]: {
    label: 'Activity', role: 'activity', defaultSize: { w: 430, h: 560 },
    windowComponent: Activity, linkFields: [locationLink],
    tabTaps: tabId => activityTabTaps(storage, tabId),
  } } });
}
