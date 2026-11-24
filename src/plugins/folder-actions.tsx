import { useCallback, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { GyldCommandError, useGyldConnection, type GyldRequest } from '../live-connection';
import { useWorkspaceRead, type WorkspaceItem } from '../workspace-views';
import '../live-records.css';

export type FolderAction =
  | { op: 'folder.create'; args: { name: string; parent_id?: string } }
  | { op: 'folder.move'; args: { entry_id: string; folder_id: string; from_folder_id?: string } }
  | { op: 'folder.remove'; args: { folder_id: string } };

type Attempt = FolderAction & { request_id: string };

export const folderSavedEvent = 'gyld:folder-saved';

interface Receipt {
  request_id: string;
  status?: 'unresolved';
  records?: { folder?: string; removed?: boolean };
}

interface WorkspacePage {
  items: WorkspaceItem[];
  next_after: string | null;
}

const confirmedFailure = new Set([
  'busy', 'conflict', 'forbidden', 'invalid_request', 'request_too_large', 'selection_changed', 'unauthorized', 'unavailable',
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function readAttempt(key: string | undefined): Attempt | undefined {
  if (!key) {
    return;
  }
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) {
      return;
    }
    const value = JSON.parse(raw);
    if (typeof value?.request_id !== 'string' || !uuid.test(value.request_id)) {
      return;
    }
    if (value.op === 'folder.create' && typeof value.args?.name === 'string') {
      const { name, parent_id } = value.args;
      if (parent_id === undefined || (typeof parent_id === 'string' && uuid.test(parent_id))) {
        return { op: 'folder.create', args: { name, parent_id }, request_id: value.request_id };
      }
    }
    if (value.op === 'folder.move' && value.args) {
      const { entry_id, folder_id, from_folder_id } = value.args;
      if (typeof entry_id === 'string' && uuid.test(entry_id) && typeof folder_id === 'string' && uuid.test(folder_id) &&
          (from_folder_id === undefined || (typeof from_folder_id === 'string' && uuid.test(from_folder_id)))) {
        return { op: 'folder.move', args: { entry_id, folder_id, from_folder_id }, request_id: value.request_id };
      }
    }
    if (value.op === 'folder.remove' && typeof value.args?.folder_id === 'string' && uuid.test(value.args.folder_id)) {
      return { op: 'folder.remove', args: { folder_id: value.args.folder_id }, request_id: value.request_id };
    }
  } catch {
    // The in-memory attempt is still available if browser storage is disabled.
  }
}

function rememberAttempt(key: string | undefined, attempt: Attempt) {
  if (key) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(attempt));
    } catch {
      // Same-tab recovery can use the in-memory attempt.
    }
  }
}

function clearAttempt(key: string | undefined, attempt: Attempt) {
  if (key && readAttempt(key)?.request_id === attempt.request_id) {
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // The handle-scoped command receipt makes a repeated save safe.
    }
  }
}

export function useFolderWrites(mountId: string | undefined, enabled: boolean, onSaved: (action: FolderAction) => void) {
  const { invoke } = useGyldConnection();
  const key = mountId && `gyld.pending.${mountId}.folder`;
  const [pending, setPending] = useState(() => readAttempt(key));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);

  useLayoutEffect(() => {
    function saved(event: Event) {
      if (event instanceof CustomEvent && event.detail?.mountId === mountId) {
        const { requestId } = event.detail;
        setPending(current => current?.request_id === requestId ? undefined : current);
      }
    }
    window.addEventListener(folderSavedEvent, saved);
    return () => window.removeEventListener(folderSavedEvent, saved);
  }, [mountId]);

  async function save(attempt: Attempt, check: boolean) {
    if (!mountId || !key || active.current || (!check && !enabled)) {
      return;
    }
    active.current = true;
    setBusy(true);
    setError(undefined);
    rememberAttempt(key, attempt);
    try {
      const args: GyldRequest['args'] = Object.fromEntries(
        Object.entries(attempt.args).filter(([, value]) => value !== undefined),
      );
      const reply = await invoke<Receipt>(check
        ? { v: 1, op: 'command.status', args: { request_id: attempt.request_id } }
        : { v: 1, op: attempt.op, request_id: attempt.request_id, args });
      if (reply?.request_id === attempt.request_id && reply.status === 'unresolved') {
        setPending(attempt);
        setError('Gyldan has no receipt for this save yet.');
        return;
      }
      if (reply?.request_id !== attempt.request_id || typeof reply.records?.folder !== 'string' ||
          !uuid.test(reply.records.folder) || (attempt.op === 'folder.remove' &&
            (reply.records.folder !== attempt.args.folder_id || reply.records.removed !== true))) {
        throw new Error('Could not confirm the folder change.');
      }
      clearAttempt(key, attempt);
      setPending(undefined);
      window.dispatchEvent(new CustomEvent(folderSavedEvent, { detail: {
        mountId, requestId: attempt.request_id,
        removedFolderId: attempt.op === 'folder.remove' ? attempt.args.folder_id : undefined,
      } }));
      onSaved(attempt);
    } catch (cause) {
      if (!check && cause instanceof GyldCommandError && confirmedFailure.has(cause.code)) {
        clearAttempt(key, attempt);
        setPending(undefined);
      } else {
        setPending(attempt);
      }
      setError(cause instanceof Error ? cause.message : 'Could not confirm the folder change.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function submit(action: FolderAction) {
    const earlier = pending ?? readAttempt(key);
    if (earlier) {
      setPending(earlier);
      return;
    }
    void save({ ...action, request_id: crypto.randomUUID() }, false);
  }

  return {
    submit, busy, error, pending,
    clearError: () => setError(undefined),
    check: () => pending && void save(pending, true),
    retry: () => pending && void save(pending, false),
  };
}

export function FolderSaveStatus({ writes, writable, switching }: {
  writes: ReturnType<typeof useFolderWrites>;
  writable: boolean;
  switching: boolean;
}) {
  return <>
    {writes.error && <p className="gyld-folder-error" role="alert">{writes.error}</p>}
    {writes.pending && <section className="gyld-section" aria-label="Pending folder change">
      <p>Check the receipt or retry the same folder change.</p>
      <div className="gyld-actions">
        <button type="button" disabled={writes.busy || switching} onClick={writes.check}>Check save status</button>
        {writable && <button type="button" disabled={writes.busy || switching} onClick={writes.retry}>Retry save</button>}
      </div>
    </section>}
  </>;
}

export function NewFolderForm({ parentId, parentLabel, busy, onSubmit, onCancel }: {
  parentId?: string;
  parentLabel?: string;
  busy: boolean;
  onSubmit: (action: FolderAction) => void;
  onCancel: () => void;
}) {
  const [nameError, setNameError] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) {
      setNameError(true);
      return;
    }
    onSubmit({ op: 'folder.create', args: { name, parent_id: parentId } });
  }

  return <form className="gyld-section gyld-record-form" onSubmit={submit}>
    <h2>{parentLabel ? `New subfolder in ${parentLabel}` : 'New folder'}</h2>
    <fieldset disabled={busy}>
      <label>Folder name<input autoFocus required name="name" maxLength={120} autoComplete="off"
        onChange={() => setNameError(false)} /></label>
      {nameError && <p role="alert">Enter a folder name.</p>}
      <div className="gyld-actions">
        <button type="submit" className="gyld-record-primary">Create folder</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}

function useFilingOptions(view: 'folders' | 'folder-entries', enabled: boolean) {
  const { invoke, mount } = useGyldConnection();
  const request = useCallback(async (signal: AbortSignal) => {
    const items = new Map<string, WorkspaceItem>();
    const cursors = new Set<string>();
    let after: string | null = null;
    do {
      const args: GyldRequest['args'] = after ? { view, after } : { view };
      const page = await invoke<WorkspacePage>({ v: 1, op: 'workspace.list', args }, signal);
      for (const item of page.items) {
        items.set(item.id, item);
      }
      after = page.next_after;
      if (after) {
        if (cursors.has(after)) {
          throw new Error('Gyldan repeated a page while opening the folder picker.');
        }
        cursors.add(after);
      }
    } while (after);
    return [...items.values()].sort((left, right) => (left.title ?? '').localeCompare(right.title ?? ''));
  }, [invoke, view]);
  return useWorkspaceRead(enabled && mount ? `${mount.mountId}:filing:${view}` : undefined, request);
}

export function FileEntryForm({ entry, fromFolderId, currentFolderId, busy, onSubmit, onCancel }: {
  entry?: WorkspaceItem;
  fromFolderId?: string;
  currentFolderId?: string;
  busy: boolean;
  onSubmit: (action: FolderAction) => void;
  onCancel: () => void;
}) {
  const entries = useFilingOptions('folder-entries', !entry);
  const folders = useFilingOptions('folders', true);
  const [selectedEntry, setSelectedEntry] = useState(entry?.id ?? '');
  const moving = Boolean(fromFolderId);
  const [selectedFolder, setSelectedFolder] = useState(moving ? '' : currentFolderId ?? '');
  const destinations = folders.data?.filter(folder => folder.id !== fromFolderId && folder.id !== selectedEntry);
  const destination = destinations?.some(folder => folder.id === selectedFolder) ? selectedFolder : '';
  const error = entries.error || folders.error;
  const loading = (entries.busy && !entries.data) || (folders.busy && !folders.data);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedEntry && destination) {
      onSubmit({ op: 'folder.move', args: { entry_id: selectedEntry, folder_id: destination, from_folder_id: fromFolderId } });
    }
  }

  return <form className="gyld-section gyld-record-form" onSubmit={submit}>
    <h2>{moving ? 'Move to folder' : 'Add to folder'}</h2>
    {loading && <p role="status">Loading folder choices…</p>}
    {error && <p role="alert">{error}</p>}
    <fieldset disabled={busy}>
      {entry ? <p>{entry.title || 'Untitled'}</p> : <label>Item
        <select value={selectedEntry} required onChange={event => setSelectedEntry(event.currentTarget.value)}>
          <option value="">Choose an entry</option>
          {entries.data?.map(item => <option key={item.id} value={item.id}>
            {item.title || 'Untitled'}{item.kind ? ` (${item.kind})` : ''}
          </option>)}
        </select>
      </label>}
      <label>Destination folder
        <select required value={destination} onChange={event => setSelectedFolder(event.currentTarget.value)}>
          <option value="">Choose a folder</option>
          {destinations?.map(folder => <option key={folder.id} value={folder.id}>{folder.title || 'Untitled folder'}</option>)}
        </select>
      </label>
      <div className="gyld-actions">
        <button type="submit" className="gyld-record-primary" disabled={!selectedEntry || !destination}>
          {moving ? 'Move entry' : 'Add entry'}
        </button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </fieldset>
  </form>;
}
