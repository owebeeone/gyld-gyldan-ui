import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  GyldCommandError, LIVE_HANDLE_ID, useGyldConnection, type GyldRequest,
} from './live-connection';
import { documentArgs, DocumentFormFields } from './document-form-fields';
import { DocumentSections } from './document-sections';
import { knownFailure, message, pendingEvent, pendingIds, pendingKey, savedRecordId, updatePending, uuid, type Attempt, type Receipt } from './record-save';
import { RequirementsEditForm } from './requirements-edit-form';
import { RecordHandles, type RecordPresence } from './record-handles';
import { LiveTaskList, projectTaskSaved } from './live-task-list';
import { writeFolderDrag } from './folder-drag';
import type { Location } from './links';
import { RequirementsDocument } from './requirements-document';
import { TaskActivity, type TaskActivityRecord, type TaskTransition } from './task-activity';
import { Badge, Empty, View } from './ui';
import { useWorkspaceList, useWorkspaceMetadata, useWorkspaceRead, WorkspaceList } from './workspace-views';
import './live-records.css';

type RecordKind = 'task' | 'document';
type Connection = ReturnType<typeof useGyldConnection>;
type Mount = NonNullable<Connection['mount']>;

interface LiveRecord extends RecordPresence, TaskActivityRecord {
  title: string | null;
  editable: boolean;
  instructions?: string;
  role_id?: string;
  review_required?: boolean;
  description?: string | null;
  body?: string | null;
  concept?: string;
  sectioned?: boolean;
}

const names = {
  task: { singular: 'Task', plural: 'Tasks' },
  document: { singular: 'Document', plural: 'Documents' },
} as const;

function OpenRecord({ kind, onOpen }: { kind: RecordKind; onOpen: (id: string) => void }) {
  const [error, setError] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = String(new FormData(event.currentTarget).get('id') ?? '').trim().toLowerCase();
    if (!uuid.test(id)) {
      setError('Enter a record UUID.');
      return;
    }
    onOpen(id);
  }

  return (
    <form className="gyld-section gyld-record-form" onSubmit={submit}>
      <label>Record ID<input name="id" autoComplete="off" required /></label>
      {error && <p role="alert">{error}</p>}
      <div className="gyld-actions">
        <button type="submit">Open {kind}</button>
      </div>
    </form>
  );
}

function recordArgs(kind: RecordKind, form: HTMLFormElement, record?: LiveRecord): GyldRequest['args'] {
  const data = new FormData(form);
  const title = String(data.get('title') ?? '').trim();
  if (!title) {
    throw new Error('Enter a title.');
  }
  const attrs: GyldRequest['args'] = { title };
  if (record) {
    attrs.record_id = record.id;
    attrs.expected_revision = record.revision;
  }
  if (kind === 'task') {
    const instructions = String(data.get('instructions') ?? '');
    if (!instructions.trim()) {
      throw new Error('Enter instructions for the task.');
    }
    if (record) {
      return { ...attrs, instructions };
    }
    const roleId = String(data.get('role_id') ?? '').trim().toLowerCase();
    if (!uuid.test(roleId)) {
      throw new Error('Choose a role or enter its UUID.');
    }
    return { title, instructions, role_id: roleId, review_required: data.has('review_required') };
  }
  return { ...attrs, ...documentArgs(data, record) };
}

function RecordForm({ kind, mount, invoke, record, onSaved, onCancel, onReload,
  embedded = false, blocked = false, onDirtyChange, onLockChange }: {
  kind: RecordKind;
  mount: Mount;
  invoke: Connection['invoke'];
  record?: LiveRecord;
  onSaved: (id: string) => void;
  onCancel: () => void;
  onReload?: () => void;
  embedded?: boolean;
  blocked?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onLockChange?: (locked: boolean) => void;
}) {
  const [attempt, setAttempt] = useState<Attempt>();
  const [busy, setBusy] = useState<'save' | 'check'>();
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const active = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const heading = useId();
  const uncertain = attempt?.uncertain ?? false;

  useEffect(() => {
    titleInput.current?.focus();
  }, []);
  useEffect(() => onLockChange?.(Boolean(busy) || uncertain), [busy, onLockChange, uncertain]);

  async function send(current: Attempt, action: 'save' | 'check') {
    if (blocked || active.current) {
      return;
    }
    active.current = true;
    setBusy(action);
    setError('');
    const requestId = current.request.request_id;
    const key = pendingKey(mount, kind);
    if (action === 'save') {
      updatePending(key, requestId, true);
    }
    try {
      const receipt = await invoke<Receipt>(action === 'save'
        ? current.request
        : { v: 1, op: 'command.status', args: { request_id: requestId } });
      const id = savedRecordId(receipt, requestId, kind);
      if (!id) {
        if (action === 'check') {
          setError('No receipt is available yet. Retrying will use the same request ID.');
          return;
        }
        throw new Error('The save receipt could not be verified.');
      }
      if (record && id !== record.id) {
        throw new Error('The save receipt could not be verified.');
      }
      onSaved(id);
      updatePending(key, requestId, false);
    } catch (cause) {
      const confirmedFailure = cause instanceof GyldCommandError && knownFailure.has(cause.code);
      if (confirmedFailure && !current.uncertain && action === 'save') {
        updatePending(key, requestId, false);
      }
      setAttempt({ ...current, uncertain: current.uncertain || !confirmedFailure });
      const stale = Boolean(record) && !current.uncertain && action === 'save'
        && cause instanceof GyldCommandError && cause.code === 'conflict';
      setConflict(stale);
      setError(stale ? 'This record changed since you opened it. Reload the latest revision to edit it.' :
        message(cause, 'Could not save the record.'));
    } finally {
      active.current = false;
      setBusy(undefined);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || active.current) {
      return;
    }
    if (attempt?.uncertain) {
      void send(attempt, 'save');
      return;
    }
    try {
      const args = recordArgs(kind, event.currentTarget, record);
      const current: Attempt = attempt && JSON.stringify(attempt.request.args) === JSON.stringify(args)
        ? attempt
        : {
            request: {
              v: 1,
              op: `${kind}.${record ? 'update' : 'create'}`,
              request_id: crypto.randomUUID(),
              args,
            },
            uncertain: false,
          };
      setAttempt(current);
      void send(current, 'save');
    } catch (cause) {
      setError(message(cause, 'Check the form and try again.'));
    }
  }

  return (
    <form className={embedded ? 'gyld-task-editor-section gyld-record-form' : 'gyld-section gyld-record-form'}
      aria-label={embedded ? 'Task title and instructions' : undefined} aria-labelledby={embedded ? undefined : heading}
      onSubmit={submit} onChange={onDirtyChange && (event => {
        const data = new FormData(event.currentTarget);
        onDirtyChange(data.get('title') !== (record?.title ?? '') || data.get('instructions') !== (record?.instructions ?? ''));
      })}>
      {!embedded && <h2 id={heading}>{record ? 'Edit' : 'New'} {names[kind].singular}</h2>}
      <fieldset disabled={blocked || Boolean(busy) || uncertain}>
        <label>Title<input ref={titleInput} name="title" required defaultValue={record?.title ?? ''} /></label>
        {kind === 'task' ? <>
          <label>Instructions<textarea name="instructions" rows={5} required defaultValue={record?.instructions} /></label>
          {!record && <>
            <label>Role
              {mount.roles.length > 0
                ? <select name="role_id" required defaultValue={mount.roles.length === 1 ? mount.roles[0].id : ''}>
                    <option value="" disabled>Select a role</option>
                    {mount.roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
                  </select>
                : <input name="role_id" placeholder="Role UUID" autoComplete="off" required />}
            </label>
            <label className="gyld-record-check"><input name="review_required" type="checkbox" />Review required</label>
          </>}
        </> : <DocumentFormFields record={record} />}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {uncertain && <p className="gyld-meta">
        The save outcome is unknown. Check its status or retry the same request.
        {' '}Request ID <code>{attempt?.request.request_id}</code>
      </p>}
      <div className="gyld-actions">
        <button type="submit" className="gyld-record-primary" disabled={blocked || Boolean(busy) || conflict}>
          {busy === 'save' ? 'Saving…' : uncertain ? 'Retry save' : record ? 'Save changes' : `Create ${kind}`}
        </button>
        {conflict && <button type="button" disabled={blocked} onClick={onReload}>Discard edits and reload</button>}
        {uncertain && attempt
          ? <button type="button" disabled={blocked || Boolean(busy)} onClick={() => { void send(attempt, 'check'); }}>
              {busy === 'check' ? 'Checking…' : 'Check save status'}
            </button>
          : !embedded && <button type="button" disabled={Boolean(busy)} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function PendingSaves({ kind, mount, invoke, onSaved }: {
  kind: RecordKind;
  mount: Mount;
  invoke: Connection['invoke'];
  onSaved: (id: string) => void;
}) {
  const key = pendingKey(mount, kind);
  const [requests, setRequests] = useState(() => pendingIds(key));
  const [checking, setChecking] = useState<string>();
  const [notice, setNotice] = useState<{ requestId: string; text: string; error?: boolean }>();
  const active = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    function sync(event: Event) {
      if (event instanceof CustomEvent && event.detail === key) {
        setRequests(pendingIds(key));
      }
    }
    window.addEventListener(pendingEvent, sync);
    return () => {
      window.removeEventListener(pendingEvent, sync);
      active.current?.abort();
    };
  }, [key]);

  async function check(requestId: string) {
    if (active.current) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setChecking(requestId);
    setNotice(undefined);
    try {
      const receipt = await invoke<Receipt>({
        v: 1, op: 'command.status', args: { request_id: requestId },
      }, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      const id = savedRecordId(receipt, requestId, kind);
      if (id) {
        onSaved(id);
        updatePending(key, requestId, false);
      } else {
        setNotice({ requestId, text: 'No receipt is available yet.' });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setNotice({ requestId, text: message(cause, 'Could not check the save.'), error: true });
      }
    } finally {
      active.current = undefined;
      if (!controller.signal.aborted) {
        setChecking(undefined);
      }
    }
  }

  if (requests.length === 0) {
    return null;
  }
  return <section className="gyld-section gyld-record-load-error" aria-label="Pending saves">
    <h2>Pending saves</h2>
    <ul className="gyld-list">{requests.map(requestId =>
      <li key={requestId} className="gyld-row">
        <div className="gyld-row-main">
          <code>{requestId}</code>
          {notice?.requestId === requestId && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
        </div>
        <button type="button" disabled={checking !== undefined} onClick={() => { void check(requestId); }}>
          {checking === requestId ? 'Checking…' : 'Check save status'}
        </button>
      </li>,
    )}</ul>
  </section>;
}

function TaskEditor({ record, mount, invoke, busy, onSaved, onClose, onReload }: {
  record: LiveRecord;
  mount: Mount;
  invoke: Connection['invoke'];
  busy: boolean;
  onSaved: (id: string) => void;
  onClose: () => void;
  onReload: () => void;
}) {
  const heading = useId();
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [detailsLocked, setDetailsLocked] = useState(false);
  const [activityLocked, setActivityLocked] = useState(false);
  const [transition, setTransition] = useState<TaskTransition>();
  return <section className="gyld-section" aria-labelledby={heading}>
    <h2 id={heading}>Edit task</h2>
    {record.editable
      ? <RecordForm key={record.revision} kind="task" {...{ mount, invoke, record, onSaved }} onCancel={onClose}
          onReload={() => { setDetailsDirty(false); onReload(); }} embedded blocked={busy || activityLocked || Boolean(transition)}
          onDirtyChange={setDetailsDirty} onLockChange={setDetailsLocked} />
      : <div className="gyld-record-form gyld-task-editor-section">
          <label>Title<input value={record.title ?? ''} readOnly /></label>
          <label>Instructions<textarea rows={5} value={record.instructions ?? ''} readOnly /></label>
          <p className="gyld-meta">Title and instructions are read-only.</p>
        </div>}
    <TaskActivity task={record} mountId={mount.mountId} disabled={busy || detailsLocked} detailsDirty={detailsDirty}
      closingBlocked={detailsLocked} {...{ transition, setTransition, onClose }}
      onLockChange={setActivityLocked} onReload={onReload} onStatusChange={() => {
        onReload();
        window.dispatchEvent(new CustomEvent(projectTaskSaved, { detail: mount.mountId }));
      }} />
  </section>;
}

function RecordDetails({ kind, recordId, mount, invoke, onSaved }: {
  kind: RecordKind;
  recordId: string;
  mount: Mount;
  invoke: Connection['invoke'];
  onSaved: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { selectingHandle } = useGyldConnection();
  const request = useCallback((signal: AbortSignal) => invoke<LiveRecord>(
    { v: 1, op: kind === 'task' ? 'task.get' : 'document.get', args: { record_id: recordId } }, signal,
  ), [invoke, kind, recordId]);
  const { data: record, busy, error, load } = useWorkspaceRead(`${mount.mountId}:${kind}.get:${recordId}`, request);

  if (!record && busy) {
    return <p role="status">Opening {kind}…</p>;
  }
  if (error || !record) {
    return <div className="gyld-section gyld-record-load-error">
      <p role="alert">{error ?? 'The record could not be opened.'}</p>
      <div className="gyld-actions">
        <button type="button" onClick={() => void load()}>Retry opening {kind}</button>
      </div>
    </div>;
  }
  function reload(edit: boolean) {
    setEditing(edit);
    void load();
  }
  if (editing && kind === 'task') {
    return <TaskEditor {...{ record, mount, invoke }} busy={busy || selectingHandle}
      onSaved={id => { reload(false); onSaved(id); }} onClose={() => setEditing(false)} onReload={() => reload(true)} />;
  }
  if (editing && record.editable && !busy && record.concept === 'RequirementsDocument') {
    return <RequirementsEditForm record={record} mount={mount} invoke={invoke} onClose={() => reload(false)} />;
  }
  if (editing && record.editable && !busy) {
    return <RecordForm kind={kind} mount={mount} invoke={invoke} record={record}
      onSaved={id => { reload(false); onSaved(id); }}
      onCancel={() => setEditing(false)} onReload={() => reload(true)} />;
  }
  const role = mount.roles.find(item => item.id === record.role_id);
  return (
    <section className="gyld-section" aria-label={`${names[kind].singular} details`}>
      <h2>{record.title ?? `Untitled ${kind}`}</h2>
      <RecordHandles record={record} />
      {kind === 'task' && record.status && <Badge status={record.status} />}
      {kind === 'task'
        ? <p className="gyld-record-instructions">{record.instructions}</p>
        : <>
            {record.description && <p>{record.description}</p>}
            <pre className="gyld-document-body">{record.body ?? ''}</pre>
            {record.concept === 'RequirementsDocument' && <RequirementsDocument mountId={mount.mountId}
              recordId={record.id} revision={record.revision} />}
            {record.sectioned && <DocumentSections recordId={record.id} />}
          </>}
      <dl className="gyld-fields">
        {kind === 'task' && <>
          <dt>Role</dt><dd>{role?.label ?? record.role_id}</dd>
          {!!record.present_in?.length && <>
            <dt>Present in</dt><dd>{record.present_in.map(handle => handle.label).join(', ')}</dd>
          </>}
          {record.review_required && <><dt>Review</dt><dd>Required</dd></>}
        </>}
        <dt>Record ID</dt><dd><code>{record.id}</code></dd>
        <dt>Revision</dt><dd>{record.revision}</dd>
      </dl>
      {(kind === 'task' || record.editable) && <div className="gyld-actions">
        <button type="button" disabled={busy || selectingHandle} onClick={() => setEditing(true)}>Edit {kind}</button>
      </div>}
    </section>
  );
}

function LiveDocumentList({ onOpen, mount, canFile }: { onOpen: (id: string) => void; mount: Mount; canFile: boolean }) {
  const result = useWorkspaceList('documents');
  const { selectingHandle } = useGyldConnection();
  return <section className="gyld-section" aria-label="Project documents">
    <h2>Project documents</h2>
    <WorkspaceList result={result} empty="This project has no documents."
      renderTitle={item => <button type="button" draggable={canFile && !selectingHandle}
        onDragStart={event => writeFolderDrag(event, mount.mountId, item.id)}
        onClick={() => onOpen(item.id)}>{item.title || 'Untitled document'}</button>} />
  </section>;
}

function MountedRecords({ kind, mount, invoke, location, select, label, canCreate }: {
  kind: RecordKind;
  mount: Mount;
  invoke: Connection['invoke'];
  location: Location;
  select: (location: Location) => void;
  label?: string;
  canCreate: boolean;
}) {
  const { cacheRevision } = useGyldConnection();
  const [creating, setCreating] = useState(false);
  const [savedId, setSavedId] = useState<string>();
  const mounted = useRef(false);
  const showForm = canCreate && (creating || location.create);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function open(id?: string) {
    setSavedId(undefined);
    select({ handleId: LIVE_HANDLE_ID, mountId: mount.mountId, recordId: id });
  }

  function saved(id: string) {
    if (kind === 'task') {
      window.dispatchEvent(new CustomEvent(projectTaskSaved, { detail: mount.mountId }));
    }
    if (!mounted.current) {
      return;
    }
    setSavedId(id);
    setCreating(false);
    select({ handleId: LIVE_HANDLE_ID, mountId: mount.mountId, recordId: id });
  }

  const { singular, plural } = names[kind];
  return (
    <View title={plural} subtitle={showForm && kind === 'document' && label ? `Create in ${label}` : label}
      actions={!showForm && <div className="gyld-actions">
      {location.recordId && <button type="button" onClick={() => open()}>Back to {plural.toLowerCase()}</button>}
      {canCreate && <button type="button" className="gyld-record-primary" onClick={() => setCreating(true)}>New {singular}</button>}
    </div>}>
      {showForm
        ? <RecordForm kind={kind} mount={mount} invoke={invoke} onSaved={saved} onCancel={() => {
            setCreating(false);
            if (location.create) {
              open(location.recordId);
            }
          }} />
        : location.recordId
          ? <>
              {savedId === location.recordId && <p role="status">Saved to Gyldan.</p>}
              <RecordDetails key={`${location.recordId}:${cacheRevision}`} kind={kind} recordId={location.recordId}
                mount={mount} invoke={invoke} onSaved={saved} />
            </>
          : <>
              {kind === 'task'
                ? <LiveTaskList mount={mount} invoke={invoke} onOpen={open} canFile={canCreate} />
                : <LiveDocumentList mount={mount} onOpen={open} canFile={canCreate} />}
              <OpenRecord kind={kind} onOpen={open} />
              <PendingSaves kind={kind} mount={mount} invoke={invoke} onSaved={saved} />
            </>}
    </View>
  );
}

export function LiveRecords({ kind, location, select }: {
  kind: RecordKind;
  location: Location;
  select: (location: Location) => void;
}) {
  const { mount, invoke } = useGyldConnection();
  const { metadata } = useWorkspaceMetadata();
  const label = (kind === 'document' ? metadata?.handle.label : metadata?.project.title) ?? undefined;
  if (!mount) {
    return <View title={names[kind].plural}>
      <Empty>Connect to Gyldan to open this tab.</Empty>
    </View>;
  }
  if (location.mountId !== mount.mountId) {
    return <View title={names[kind].plural} subtitle={label}>
      <Empty>Open a new live tab to view this mount.</Empty>
    </View>;
  }
  return <MountedRecords key={`${mount.mountId}:${kind}`}
    {...{ kind, mount, invoke, location, select, label }} canCreate={metadata?.read_only === false} />;
}
