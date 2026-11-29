import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { GripInput, useGrip } from '@owebeeone/grip-react';
import { useId, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { folderTabTaps, FOLDER_INTENT, FOLDER_VIEW, FOLDER_REPORT, FOLDER_DROP, type FolderIntent, type FolderPane, type Item } from '../folders-taps';
import { READ_REFRESH, READ_STATUS } from '../catalog-reads';
import { locationLink, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { RecordHandles } from '../record-handles';
import { hasFolderDrag, writeFolderDrag } from '../folder-drag';
import { gripTextField } from '../grip-text-field';
import '../handle-explorer.css';
import '../graph-menu.css';
import './folders.css';

export const FOLDERS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Folders.Plugin');
export const FOLDER_EXPLORER_PLUGIN = defineGrip<GrythPlugin>('Gyld.FolderExplorer.Plugin');
export const FOLDER_RESULTS_PLUGIN = defineGrip<GrythPlugin>('Gyld.FolderResults.Plugin');

export function registerCleanFolders(storage: IndexedViewer) {
  addEntry(FOLDERS_PLUGIN, { tools: {
    [TOOL.folders]: { label: 'Folders', role: 'navigation', defaultSize: { w: 430, h: 560 }, linkFields: [locationLink],
      windowComponent: () => <Folders pane="list" />, tabTaps: tabId => folderTabTaps(storage, tabId, 'list') },
  } });
  addEntry(FOLDER_EXPLORER_PLUGIN, { tools: {
    [TOOL.folderExplorer]: { label: 'Folder Explorer', role: 'navigation', defaultSize: { w: 560, h: 620 },
      windowComponent: () => <Folders pane="explorer" />, tabTaps: tabId => folderTabTaps(storage, tabId, 'explorer') },
  } });
  addEntry(FOLDER_RESULTS_PLUGIN, { tools: {
    [TOOL.folderResults]: { label: 'Folder Results', role: 'detail', defaultSize: { w: 660, h: 560 }, linkFields: [locationLink],
      windowComponent: () => <Folders pane="results" />, tabTaps: tabId => folderTabTaps(storage, tabId, 'results') },
  } });
}

function Folders({ pane }: { pane: FolderPane }) {
  const view = useGrip(FOLDER_VIEW);
  const intent = useGrip(FOLDER_INTENT);
  const report = useGrip(FOLDER_REPORT);
  const hover = useGrip(FOLDER_DROP);
  const read = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const menuId = useId();
  if (!view || !intent) return <section className="gyld-view"><h2>Folders</h2><p>Connect to Gyldan to view folders.</p></section>;
  const { id, mountId, form, title, items, writable } = view;
  const locked = Boolean(report?.busy);
  const graph = view.graph;
  const menuNode = view.menu && graph?.nodes.find(node => node.item.id === view.menu?.id);
  function drops(folder?: string) {
    return {
      'data-folder-drop-target': writable ? folder : undefined,
      'data-folder-drop-active': hover === folder && folder !== undefined ? 'true' : undefined,
      onDragOver(event: DragEvent) {
        if (!folder || !writable || !hasFolderDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        intent?.({ kind: 'hover', id: folder });
      },
      onDragLeave(event: DragEvent) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        if (folder) intent?.({ kind: 'hover' });
      },
      onDrop(event: DragEvent) {
        if (!folder || !writable || !hasFolderDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        intent?.({ kind: 'drop', into: folder, payload: event.dataTransfer });
      },
    };
  }
  function open(item: Item) { intent?.({ kind: 'open', item }); }
  function showMenu(event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLButtonElement>, item: Item) {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const position = 'clientX' in event && (event.clientX || event.clientY)
      ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom };
    intent?.({ kind: 'menu', target: { id: item.id, ...position } });
  }
  function actions(item: Item) {
    return writable && item.kind === 'folder' && <div className="gyld-actions">
      <button disabled={locked} onClick={() => intent?.({ kind: 'form', mode: 'create', id: item.id, title: item.title })}>Create subfolder</button>
      <button disabled={locked} onClick={() => intent?.({ kind: 'form', mode: 'remove', id: item.id, title: item.title })}>Remove folder</button>
    </div>;
  }
  return <section className={pane === 'explorer' ? 'gyld-view gyld-folder-explorer-host' : 'gyld-view'}>
    <header className="gyld-view-header"><div><h2>{title}</h2><p>{view.subtitle}</p></div>
      <div className="gyld-actions">
        {id && pane === 'list' && <button onClick={() => intent({ kind: 'back' })}>Back to project folders</button>}
        {pane !== 'results' && writable && <button disabled={locked}
          onClick={() => intent({ kind: 'form', mode: 'create', id })}>New Folder</button>}
        <button onClick={() => refresh?.refresh(true)}>Refresh</button>
      </div>
    </header>
    <div className="gyld-view-body">
      {report?.message && <p role="status">{report.message}</p>}
      {report?.error && <p role="alert">{report.error}</p>}
      {read?.type === 'error' && <p role="alert">{read.error.message}</p>}
      {form && <form className="gyld-section gyld-record-form" onSubmit={event => { event.preventDefault(); intent({ kind: 'submit' }); }}>
        <h3>{form.mode === 'move' ? 'File a record' : form.mode === 'remove' ? `Remove ${form.title ?? 'folder'}?` : 'Create folder'}</h3>
        <fieldset disabled={locked}>
          {form.mode === 'create' && <label>Folder name<GripInput required
            {...gripTextField(FOLDER_VIEW, form.name, value => intent({ kind: 'input', name: 'name', value }))} /></label>}
          {form.mode === 'move' && <>
            <label>Record ID<GripInput required
              {...gripTextField(FOLDER_VIEW, form.entry, value => intent({ kind: 'input', name: 'entry', value }))} /></label>
            <label>Destination folder<GripInput required
              {...gripTextField(FOLDER_VIEW, form.into, value => intent({ kind: 'input', name: 'into', value }))} /></label>
          </>}
          <div className="gyld-actions"><button type="submit">{form.mode === 'remove' ? 'Remove folder' : form.mode === 'move' ? 'File record' : 'Create folder'}</button>
            <button type="button" onClick={() => intent({ kind: 'cancel' })}>Cancel</button></div>
        </fieldset>
      </form>}
      {pane === 'results' && !view.folderType ? <p>Choose a type in Folder Explorer to see its entries.</p>
        : !items ? <p role="status">Loading folders from Gyldan…</p>
        : !items.length ? <p>{view.folderType ? `This folder has no visible ${view.folderType.toLowerCase()}.` : 'This handle has no project folders.'}</p>
        : pane === 'explorer' && graph ? <section className="gyld-handle-graph gyld-folder-graph" aria-label="Project folder graph" tabIndex={0}>
          <div className="gyld-handle-graph-canvas" style={{ width: `${graph.width}em`, height: `${graph.height}em` }}>
            <svg className="gyld-handle-graph-links" viewBox={`0 0 ${graph.width} ${graph.height}`} aria-hidden="true">
              {graph.edges.map(edge => <path key={JSON.stringify([edge.parent, edge.child])} data-parent-id={edge.parent}
                data-child-id={edge.child} d={edge.path} />)}
            </svg>
            <ul className="gyld-handle-graph-nodes">
              {graph.nodes.map(({ item, title: label, parents, x, y, height }) => <li key={item.id} {...drops(item.id)}
                style={{ left: `${x}em`, top: `${y}em`, blockSize: `${height}em` }}
                onContextMenu={event => showMenu(event, item)}>
                <button type="button" className="gyld-folder-open" title={label} data-folder-id={item.id}
                  aria-description={parents.length ? `Inside ${parents.join(', ')}.` : undefined}
                  aria-haspopup="menu" aria-expanded={view.menu?.id === item.id}
                  aria-controls={view.menu?.id === item.id ? menuId : undefined} aria-keyshortcuts="Shift+F10 ContextMenu"
                  onClick={() => open(item)} onKeyDown={event => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showMenu(event, item);
                  }}><strong>{label}</strong></button>
                <RecordHandles record={item} />
                {Boolean(item.folder_counts?.length) && <div className="gyld-folder-content-counts">
                  {item.folder_counts?.map(count => <button className="gyld-folder-type" data-folder-content-count type="button"
                    key={count.label} disabled={locked} title={`${count.count} ${count.label}`}
                    aria-label={`Open ${count.label} in ${label}`}
                    onClick={event => intent({ kind: 'type', id: item.id, type: count.label, ...measure(event) })}>
                    <b>{count.count}</b>{' '}<span>{count.label}</span></button>)}
                </div>}
              </li>)}
            </ul>
          </div>
          {view.menu && menuNode && <FolderMenu key={menuNode.item.id} id={menuId} x={view.menu.x} y={view.menu.y} title={menuNode.title}
            writable={writable} locked={locked} item={menuNode.item} dispatch={intent} />}
        </section> : <ul className="gyld-list" aria-label={title} {...drops(pane === 'list' ? id : undefined)}>
          {items.map(item => <li className="gyld-row" key={item.id} {...drops(item.kind === 'folder' ? item.id : undefined)}>
            <div className="gyld-row-main">
              <button draggable={writable} onDragStart={event => writeFolderDrag(event, mountId, item.id, id)}
                onClick={() => open(item)}>{item.title ?? 'Untitled'}</button>
              <span className="gyld-meta"> {item.concept ?? item.kind} {item.status}</span><RecordHandles record={item} />
            </div>
            {writable && pane === 'list' && item.kind !== 'folder' && <button
              onClick={() => intent({ kind: 'form', mode: 'move', id, entry: item.id, title: item.title })}>Move record</button>}
            {actions(item)}
          </li>)}
        </ul>}
      {view.next && <button onClick={() => intent({ kind: 'more' })}>Load more folders</button>}
      {writable && pane === 'list' && id && <button
        onClick={() => intent({ kind: 'form', mode: 'move', id })}>Add record to folder</button>}
    </div>
  </section>;
}

function FolderMenu({ id, item, title, x, y, writable, locked, dispatch }: {
  id: string; item: Item; title: string; x: number; y: number; writable: boolean; locked: boolean;
  dispatch: (intent: FolderIntent) => void;
}) {
  const dismiss = () => dispatch({ kind: 'dismiss-menu', id: item.id });
  function close(menu: HTMLDivElement) {
    menu.hidePopover();
    dismiss();
    menu.closest('.gyld-folder-graph')?.querySelector<HTMLButtonElement>(`[data-folder-id="${CSS.escape(item.id)}"]`)
      ?.focus({ preventScroll: true });
  }
  function choose(event: MouseEvent<HTMLButtonElement>, action: FolderIntent) {
    const menu = event.currentTarget.closest<HTMLDivElement>('[role="menu"]');
    if (menu) close(menu);
    dispatch(action);
  }
  return <div id={id} className="gyld-graph-menu" popover="auto" role="menu" aria-label={`Actions for ${title}`}
    ref={menu => {
      if (!menu) return;
      const opening = !menu.matches(':popover-open');
      if (opening) menu.showPopover();
      const { width, height } = menu.getBoundingClientRect();
      const zoom = menu.currentCSSZoom || 1;
      menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4)) / zoom}px`;
      menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4)) / zoom}px`;
      if (opening) menu.querySelector('button')?.focus({ preventScroll: true });
    }} onToggle={event => { if (event.newState === 'closed') dismiss(); }} onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.stopPropagation();
        if (event.key === 'Escape') event.preventDefault();
        close(event.currentTarget);
        return;
      }
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.stopPropagation();
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      if (!buttons.length) return;
      const index = buttons.findIndex(button => button === event.target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next].focus();
    }}>
    <button type="button" role="menuitem" tabIndex={-1} onClick={event => choose(event, { kind: 'open', item })}>Open folder</button>
    {writable && <>
      <button type="button" role="menuitem" tabIndex={-1} disabled={locked}
        onClick={event => choose(event, { kind: 'form', mode: 'create', id: item.id, title })}>Create subfolder</button>
      <button type="button" role="menuitem" tabIndex={-1} disabled={locked}
        onClick={event => choose(event, { kind: 'form', mode: 'remove', id: item.id, title })}>Remove folder</button>
    </>}
  </div>;
}

function measure(event: MouseEvent<HTMLButtonElement>) {
  const view = event.currentTarget.closest('.gyld-folder-explorer-host');
  const surface = view?.querySelector('.gyld-folder-graph');
  const frame = view?.closest('.gwin');
  const rect = view?.getBoundingClientRect();
  if (!view || !surface || !frame || !rect) return { height: 0, content: Infinity, covered: true };
  const covered = [rect.left + 12, rect.right - 12].some(x =>
    [rect.top + 12, rect.bottom - 12].some(y => {
      const element = document.elementFromPoint(x, y);
      return !element || !frame.contains(element);
    }));
  return { height: rect.height, content: surface.getBoundingClientRect().bottom - rect.top,
    covered: covered || surface.scrollHeight > surface.clientHeight + 1 };
}
