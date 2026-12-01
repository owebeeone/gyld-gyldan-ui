import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { ScopeTitle } from '../scope-title';
import { RecordHandles } from '../record-handles';
import { locationLink, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { MORE, RELEASE_VIEW, releaseTabTaps } from './clean-release-taps';

export const RELEASE_PLUGIN = defineGrip<GrythPlugin>('Gyld.Plugin.gyld.release-checklist');

function ReleaseChecklist() {
  const view = useGrip(RELEASE_VIEW);
  const more = useGrip(MORE);
  const { rows: requirements, project, handle, busy, error, refresh, hasNext } = view ?? {};

  return <article className="gyld-view">
    <header className="gyld-view-header"><h1>Release checklist</h1><ScopeTitle project={project} handle={handle} /></header>
    <div className="gyld-view-body">
      <section className="gyld-section gyld-record-load-error" aria-busy={busy}>
        <div className="gyld-actions"><button type="button" disabled={!refresh || busy} onClick={refresh}>Refresh</button></div>
        {error && <p role="alert">{error}</p>}
        {busy && !requirements && <p role="status">Loading from Gyldan…</p>}
        {requirements?.length === 0 && <p className="gyld-empty">This project has no requirements to verify.</p>}
        {!!requirements?.length && <ul className="gyld-list">
          {requirements.map(item => <li className="gyld-row" key={item.id}>
            <div className="gyld-row-main">
              <strong>{item.title || 'Untitled'}</strong>
              <RecordHandles record={item} />
              {item.description && <p className="gyld-meta">{item.description}</p>}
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

export function registerCleanRelease(storage: IndexedViewer) {
  addEntry(RELEASE_PLUGIN, { tools: { [TOOL.release]: {
    label: 'Release checklist', role: 'activity', defaultSize: { w: 430, h: 560 },
    windowComponent: ReleaseChecklist, linkFields: [locationLink],
    tabTaps: tabId => releaseTabTaps(storage, tabId),
  } } });
}
