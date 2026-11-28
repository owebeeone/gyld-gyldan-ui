import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { ScopeTitle } from '../scope-title';
import { CONNECTION_STATUS } from '../catalog-connection';
import { READ_REFRESH, READ_RESULT, READ_STATUS } from '../catalog-reads';
import { RecordHandles, type RecordPresence } from '../record-handles';
import { locationLink, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { MORE, activityTabTaps } from './clean-activity-taps';
import { OPEN_RECORD_LINK } from '../record-navigation-taps';

export const ACTIVITY_PLUGIN = defineGrip<GrythPlugin>('Gyld.Plugin.gyld.activity');

interface PublishedOutput extends RecordPresence {
  id: string;
  title?: string | null;
  description?: string | null;
  kind?: string | null;
  status?: string | null;
  task_id?: string | null;
  document_id?: string | null;
}

function Activity() {
  const data = useGrip(READ_RESULT);
  const status = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const more = useGrip(MORE);
  const connection = useGrip(CONNECTION_STATUS);
  const open = useGrip(OPEN_RECORD_LINK);
  const mountId = connection?.mount?.mountId;
  const project = data?.workspace?.project as { title?: string } | undefined;
  const outputs = data?.outputs?.items as PublishedOutput[] | undefined;
  const busy = status?.type === 'loading' || status?.type === 'stale-while-revalidate';
  const error = status?.type === 'error' || status?.type === 'stale-with-error' ? status.error.message : undefined;

  function openRecord(toolId: typeof TOOL.taskRecord | typeof TOOL.documentRecord, recordId: string | null | undefined) {
    if (recordId && mountId && !connection?.selecting) open?.({ toolId, recordId });
  }

  return <article className="gyld-view">
    <header className="gyld-view-header"><h1>Published outputs</h1><ScopeTitle project={project} handle={data?.workspace?.handle as { label?: string } | undefined} /></header>
    <div className="gyld-view-body">
      <section className="gyld-section gyld-record-load-error" aria-busy={busy}>
        <div className="gyld-actions"><button type="button" disabled={!refresh || busy} onClick={() => refresh?.refresh(true)}>Refresh</button></div>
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
                {item.task_id && <button className="gyld-link" type="button" disabled={!open || !mountId || connection?.selecting}
                  onClick={() => openRecord(TOOL.taskRecord, item.task_id)}>Open task</button>}
                {item.document_id && <button className="gyld-link" type="button" disabled={!open || !mountId || connection?.selecting}
                  onClick={() => openRecord(TOOL.documentRecord, item.document_id)}>Open document</button>}
              </div>}
            </div>
            {item.kind && <span className="gyld-meta">{item.kind}</span>}
            {item.status && <span className="gyld-badge" data-status={item.status.toLowerCase()}>{item.status}</span>}
          </li>)}
        </ul>}
        {Boolean(data?.outputs?.next_after) && <button type="button" disabled={!more || busy} onClick={more}>Load more</button>}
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
