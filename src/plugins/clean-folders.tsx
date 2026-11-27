import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import type { DragEvent, MouseEvent } from 'react';
import { folderTabTaps, FOLDER_INTENT, FOLDER_VIEW, FOLDER_REPORT, FOLDER_DROP, type FolderPane, type Item } from '../folders-taps';
import { READ_REFRESH, READ_STATUS } from '../catalog-reads';
import { locationLink, TOOL } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { RecordHandles } from '../record-handles';
import { hasFolderDrag, writeFolderDrag } from '../folder-drag';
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
  if (!view || !intent) return <section className="gyld-view"><h2>Folders</h2><p>Connect to Gyldan to view folders.</p></section>;
  const { id, mountId, form, title, items, writable } = view;
  const locked = Boolean(report?.busy);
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
          {form.mode === 'create' && <label>Folder name<input value={form.name} required
            onChange={event => intent({ kind: 'input', name: 'name', value: event.currentTarget.value })} /></label>}
          {form.mode === 'move' && <>
            <label>Record ID<input value={form.entry} required onChange={event => intent({ kind: 'input', name: 'entry', value: event.currentTarget.value })} /></label>
            <label>Destination folder<input value={form.into} required onChange={event => intent({ kind: 'input', name: 'into', value: event.currentTarget.value })} /></label>
          </>}
          <div className="gyld-actions"><button type="submit">{form.mode === 'remove' ? 'Remove folder' : form.mode === 'move' ? 'File record' : 'Create folder'}</button>
            <button type="button" onClick={() => intent({ kind: 'cancel' })}>Cancel</button></div>
        </fieldset>
      </form>}
      {pane === 'results' && !view.folderType ? <p>Choose a type in Folder Explorer to see its entries.</p>
        : !items ? <p role="status">Loading folders from Gyldan…</p>
        : !items.length ? <p>{view.folderType ? `This folder has no visible ${view.folderType.toLowerCase()}.` : 'This handle has no project folders.'}</p>
        : pane === 'explorer' ? <ul className="gyld-list gyld-folder-graph" aria-label="Folder hierarchy">
          {view.graph?.map(({ item, depth }) => <li key={item.id} className="gyld-row" {...drops(item.id)}
            style={{ marginInlineStart: Math.min(depth, 8) + 'rem' }}>
            <div className="gyld-row-main">
              <button onClick={() => open(item)} data-folder-id={item.id}>{item.title ?? 'Untitled folder'}</button>
              <RecordHandles record={item} />
              <div className="gyld-actions">{item.folder_counts?.map(count => <button
                type="button" key={count.label} onClick={event => intent({ kind: 'type', id: item.id, type: count.label, ...measure(event) })}>
                {count.count} {count.label}</button>)}</div>
            </div>
            {actions(item)}
          </li>)}
        </ul> : <ul className="gyld-list" aria-label={title} {...drops(pane === 'list' ? id : undefined)}>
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
