import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { GripInput, useGrip } from '@owebeeone/grip-react';
import { useId } from 'react';
import { CONNECTION_STATUS } from '../catalog-connection';
import { READ_REFRESH, READ_STATUS } from '../catalog-reads';
import type { IndexedViewer } from '../indexed-viewer';
import { TOOL, type ToolId } from '../tool-links';
import type { ProjectHandle } from '../handle-graph-layout';
import { ScopeTitle } from '../scope-title';
import { gripTextField } from '../grip-text-field';
import { handlesTaps, HANDLE_VIEW, HANDLE_INTENT, HANDLE_FORM, HANDLE_REPORT, HANDLE_GRAPH, MEASURE_HANDLE_GRAPH, type Intent, type Mode } from './clean-handles-taps';
import '../handle-explorer.css';

export const HANDLES_PLUGIN = defineGrip<GrythPlugin>('Gyld.Handles.Plugin');
export const HANDLE_EXPLORER_PLUGIN = defineGrip<GrythPlugin>('Gyld.HandleExplorer.Plugin');
const modes: Record<ProjectHandle['mode'], string> = { overlay: 'Overlay', cow: 'Copy-on-write (COW)', mounted: 'Mounted', ancestor: 'Ontology ancestor' };
export function registerCleanHandles(storage: IndexedViewer) {
  addEntry(HANDLES_PLUGIN, { tools: {
    [TOOL.handles]: { label: 'Handles', role: 'navigation', defaultSize: { w: 430, h: 560 },
      windowComponent: () => <Handles graph={false} />, tabTaps: tabId => handlesTaps(storage, tabId, false) },
  } });
  addEntry(HANDLE_EXPLORER_PLUGIN, { tools: {
    [TOOL.handleExplorer]: { label: 'Handle Explorer', role: 'navigation', defaultSize: { w: 650, h: 560 },
      windowComponent: () => <Handles graph />, tabTaps: tabId => handlesTaps(storage, tabId, true) },
  } });
}


function Handles({ graph }: { graph: boolean }) {
  const view = useGrip(HANDLE_VIEW);
  const act = useGrip(HANDLE_INTENT);
  const report = useGrip(HANDLE_REPORT);
  const form = useGrip(HANDLE_FORM);
  const status = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const connection = useGrip(CONNECTION_STATUS);
  const title = graph ? 'Handle Explorer' : 'Handles';
  if (!view || !act) return <section className="gyld-view"><h2>{title}</h2><p>Connect to Gyldan to view handles.</p></section>;
  const disabled = Boolean(connection?.selecting || report?.busy);
  const isActive = (row: ProjectHandle) => row.id === view.active || (view.active === null && row.mode === 'mounted');
  const label = (row: ProjectHandle) => `${row.label}${isActive(row) ? ' (current)' : ''}`;
  return <section className="gyld-view">
    <header className="gyld-view-header"><div><h2>{title}</h2><ScopeTitle project={view.project} handle={view.handle} /></div>
      <button onClick={() => refresh?.refresh(true)}>Refresh handles</button>
    </header>
    {report?.message && <p role="status">{report.message}</p>}
    {(report?.error || status?.type === 'error') && <p role="alert">{report?.error ?? (status?.type === 'error' && status.error.message)}</p>}
    {!graph && <>
      {view.project?.purpose && <p>{view.project.purpose}</p>}
      {view.project?.scope && <p>{view.project.scope}</p>}
      <div className="gyld-actions">{[
        [TOOL.handleExplorer, 'Handle Explorer'], [TOOL.folders, 'Folders'], [TOOL.folderExplorer, 'Folder Explorer'],
        [TOOL.concepts, 'Concepts'], [TOOL.sessions, 'Sessions'], [TOOL.tasks, 'Tasks'], [TOOL.documents, 'Documents'],
      ].map(([tool, name]) => <button key={tool} onClick={() => act({ kind: 'open', tool: tool as ToolId })}>{name}</button>)}</div>
    </>}
    {graph ? <HandleGraph {...{ act, isActive, label, disabled }} writable={view.writable} />
      : view.rows.length ? <ul className="gyld-list">{view.rows.map(row => <li key={row.id} className="gyld-row">
        <div className="gyld-row-main"><button disabled={disabled} aria-current={isActive(row) ? 'true' : undefined}
          onClick={() => act({ kind: 'select', row })}>{label(row)}</button>
          <span className="gyld-meta"> {modes[row.mode]}</span><div><code>{row.id}</code></div></div>
        {view.writable && row.mode !== 'ancestor' && <button disabled={disabled}
          onClick={() => act({ kind: 'create', row })}>Create child</button>}</li>)}</ul>
      : <p role="status">Loading handles…</p>}
    {view.next && <button onClick={() => act({ kind: 'more' })}>Load more handles</button>}
    {form && <form className="gyld-section gyld-record-form" onSubmit={event => { event.preventDefault(); act({ kind: 'submit' }); }}>
      <h3>Create child handle</h3><fieldset disabled={disabled}>
        <label>Handle name<GripInput required {...gripTextField(HANDLE_FORM, form.label, label => act({ kind: 'name', label }))} /></label>
        <label>Handle type<select value={form.mode} onChange={event => act({ kind: 'mode', mode: event.currentTarget.value as Mode })}>
          <option value="overlay">Overlay</option><option value="cow">Copy-on-write (COW)</option>
        </select></label>
        <div className="gyld-actions"><button type="submit">Create handle</button>
          <button type="button" onClick={() => act({ kind: 'cancel' })}>Cancel</button></div>
      </fieldset>
    </form>}
  </section>;
}

function HandleGraph({ act, disabled, writable, label, isActive }: {
  act: (intent: Intent) => void; disabled: boolean; writable: boolean;
  label: (row: ProjectHandle) => string; isActive: (row: ProjectHandle) => boolean;
}) {
  const layout = useGrip(HANDLE_GRAPH);
  const reportSize = useGrip(MEASURE_HANDLE_GRAPH);
  const arrow = useId();
  return <section className="gyld-handle-graph gyld-responsive-handle-graph" aria-label="Handle hierarchy" tabIndex={0}
    style={layout && { blockSize: `${layout.viewportHeight}em` }} ref={element => {
      if (!element || !reportSize) return;
      const pane = element.closest<HTMLElement>('.gyld-view');
      if (!pane) return;
      const measure = () => {
        const font = Number.parseFloat(getComputedStyle(element).fontSize) || 16;
        const offset = (element.getBoundingClientRect().top - pane.getBoundingClientRect().top)
          / (element.currentCSSZoom || 1) + pane.scrollTop;
        if (!pane.clientHeight) return;
        reportSize({ width: element.clientWidth / font, height: Math.max(160, pane.clientHeight - offset - 8) / font });
      };
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      observer.observe(pane);
      return () => observer.disconnect();
    }}>
    {layout ? <div className="gyld-handle-graph-canvas" style={{ width: `${layout.width}em`, height: `${layout.height}em` }}>
      <svg className="gyld-handle-graph-links" aria-hidden="true" viewBox={`0 0 ${layout.width} ${layout.height}`}>
        <defs><marker id={arrow} viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="0.55" markerHeight="0.55"
          markerUnits="userSpaceOnUse" orient="auto"><path className="gyld-handle-arrow" d="M0 0 6 3 0 6z" /></marker></defs>
        {layout.links.map(({ parentId, childId, path }) => <path key={childId} data-parent-id={parentId}
          data-child-id={childId} d={path} markerEnd={`url(#${arrow})`} />)}
      </svg>
      <ul className="gyld-handle-graph-nodes">
        {layout.nodes.map(({ handle, x, y, parent }) => <li key={handle.id} className="gyld-handle-card"
          data-handle-id={handle.id} data-active={isActive(handle)} style={{ left: `${x}em`, top: `${y}em`,
            width: `${layout.cardWidth}em`, height: `${layout.cardHeight}em` }}>
          <button className="gyld-handle-open" type="button" title={handle.label} aria-label={label(handle)}
            aria-current={isActive(handle) || undefined} disabled={disabled}
            onClick={() => act({ kind: 'select', row: handle })}>
            <strong>{handle.label}</strong><small>{modes[handle.mode]}</small>
            {parent && <small title={`Parent: ${parent}`}>Parent: {parent}</small>}
          </button>
          {writable && handle.mode !== 'ancestor' && <button className="gyld-handle-create" type="button" disabled={disabled}
            aria-label={`Create child of ${handle.label}`} onClick={() => act({ kind: 'create', row: handle })}>Create child</button>}
        </li>)}
      </ul>
    </div> : <p role="status">Loading handles…</p>}
  </section>;
}
