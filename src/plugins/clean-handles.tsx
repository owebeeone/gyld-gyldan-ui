import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { CONNECTION_STATUS } from '../catalog-connection';
import { READ_REFRESH, READ_STATUS } from '../catalog-reads';
import type { IndexedViewer } from '../indexed-viewer';
import { TOOL, type ToolId } from '../tool-links';
import { layoutHandles, handleLinkPath, type ProjectHandle } from '../handle-graph-layout';
import { handlesTaps, HANDLE_VIEW, HANDLE_INTENT, HANDLE_FORM, HANDLE_REPORT, type Intent, type Mode } from './clean-handles-taps';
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
    <header className="gyld-view-header"><div><h2>{title}</h2><p>{view.project?.title}</p></div>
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
    {graph && view.graph ? <HandleGraph layout={view.graph} {...{ act, isActive, label, disabled }} writable={view.writable} />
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
        <label>Handle name<input required value={form.label} onChange={event => act({ kind: 'name', label: event.currentTarget.value })} /></label>
        <label>Handle type<select value={form.mode} onChange={event => act({ kind: 'mode', mode: event.currentTarget.value as Mode })}>
          <option value="overlay">Overlay</option><option value="cow">Copy-on-write (COW)</option>
        </select></label>
        <div className="gyld-actions"><button type="submit">Create handle</button>
          <button type="button" onClick={() => act({ kind: 'cancel' })}>Cancel</button></div>
      </fieldset>
    </form>}
  </section>;
}

function HandleGraph({ layout, act, disabled, writable, label, isActive }: {
  layout: ReturnType<typeof layoutHandles>; act: (intent: Intent) => void; disabled: boolean; writable: boolean;
  label: (row: ProjectHandle) => string; isActive: (row: ProjectHandle) => boolean;
}) {
  return <svg className="gyld-handle-graph" role="group" aria-label="Handle hierarchy" viewBox={`0 0 ${layout.width} ${layout.height}`}>
    {layout.nodes.map(node => <path key={node.handle.id} d={handleLinkPath(layout, node.handle.id)} fill="none" stroke="currentColor" strokeWidth=".06" />)}
    {layout.nodes.map(({ handle, x, y }) => <foreignObject key={handle.id} x={x - layout.cardWidth / 2} y={y}
      width={layout.cardWidth} height={layout.cardHeight}>
      <div className="gyld-handle-card" data-active={isActive(handle)}>
        <button aria-current={isActive(handle) ? 'true' : undefined} disabled={disabled}
          onClick={() => act({ kind: 'select', row: handle })}>{label(handle)}</button>
        <small>{modes[handle.mode]}</small>
        {writable && handle.mode !== 'ancestor' && <button disabled={disabled}
          onClick={() => act({ kind: 'create', row: handle })}>Create child</button>}
      </div>
    </foreignObject>)}
  </svg>;
}
