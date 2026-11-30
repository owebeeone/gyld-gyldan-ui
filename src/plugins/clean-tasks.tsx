import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { GripInput, GripTextarea, useGrip } from '@owebeeone/grip-react';
import { TOOL, locationLink } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { tasksTabTaps, TASK, TASK_INTENT, TASK_REPORT, TASK_MORE, statuses, type Intent, type Task, type History } from './clean-tasks-taps';
import { READ_RESULT, READ_STATUS, READ_REFRESH } from '../catalog-reads';
import { CONNECTION_STATUS, SELECT_HANDLE } from '../catalog-connection';
import { RecordHandles } from '../record-handles';
import { writeFolderDrag } from '../folder-drag';
import { gripTextField } from '../grip-text-field';
import '../live-records.css';


export const TASKS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Tasks.Plugin');

export function registerCleanTasks(storage: IndexedViewer) {
  addEntry(TASKS_PLUGIN, { tools: {
    [TOOL.tasks]: { label: 'Task List', role: 'navigation', defaultSize: { w: 660, h: 560 },
      linkFields: [locationLink], windowComponent: TaskListWindow, tabTaps: tabId => tasksTabTaps(storage, tabId),
    },
    [TOOL.taskRecord]: { label: 'Task Viewer/Editor', role: 'detail', defaultSize: { w: 660, h: 560 },
      linkFields: [locationLink], windowComponent: TaskRecordWindow, tabTaps: tabId => tasksTabTaps(storage, tabId, true),
    },
  } });
}

function TaskListWindow() { return <Tasks offlineTitle="Task List" />; }
function TaskRecordWindow() { return <Tasks offlineTitle="Task Viewer/Editor" />; }

function Tasks({ offlineTitle }: { offlineTitle: string }) {
  const view = useGrip(TASK);
  const act = useGrip(TASK_INTENT);
  const report = useGrip(TASK_REPORT);
  const connection = useGrip(CONNECTION_STATUS);
  const data = useGrip(READ_RESULT);
  const readState = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const more = useGrip(TASK_MORE);
  const select = useGrip(SELECT_HANDLE);
  if (!view || !act) return <section className="gyld-view"><h2>{offlineTitle}</h2><p>Connect to Gyldan to view tasks.</p></section>;
  const disabled = report?.busy || connection?.selecting;
  const tasks = (data?.list?.tasks ?? []) as Task[];
  const task = view.task;
  return <section className="gyld-view">
    <header className="gyld-view-header"><div><h2>{view.recordView ? 'Task Viewer/Editor' : 'Task List'}</h2><p>{view.handleLabel ?? view.project}</p></div>
      {!view.draft && <div className="gyld-actions">
        {view.recordView && <button disabled={disabled} onClick={() => act({ kind: 'back' })}>Back to tasks</button>}
        {!view.recordView && view.writable && <button disabled={disabled} onClick={() => act({ kind: 'new' })}>New Task</button>}
      </div>}
    </header>
    {report?.message && <p role="status">{report.message}</p>}
    {report?.error && <p role="alert">{report.error}</p>}
    {readState?.type === 'error' && <p role="alert">{readState.error.message} <button onClick={() => refresh?.retry(true)}>Retry</button></p>}
    {!view.scopeMatches ? <section className="gyld-section"><p>This task is on another handle.</p>
      {view.originalMount === view.mountId && view.originalHandle !== undefined && <button disabled={disabled}
        onClick={() => { void select?.(view.originalHandle ?? null).catch(() => {}); }}>Switch to task handle</button>}
      </section> : view.draft ? <TaskEditor key={view.creating ? view.mountId : view.draft.id} />
      : view.selected ? task ? <section className="gyld-section" aria-label="Task details">
        <h3>{task.title ?? 'Untitled task'}</h3><RecordHandles record={task} />
        <p>{task.status}</p><p className="gyld-record-instructions">{task.instructions}</p>
        <dl className="gyld-fields"><dt>Role</dt><dd>{connection?.mount?.roles.find(role => role.id === task.role_id)?.label ?? task.role_id}</dd>
          <dt>Record ID</dt><dd><code>{task.id}</code></dd><dt>Revision</dt><dd>{task.revision}</dd>
          {task.review_required && <><dt>Review</dt><dd>Required</dd></>}</dl>
        <button disabled={disabled} onClick={() => act({ kind: 'edit' })}>Edit task</button>
      </section> : <p role="status">Opening task…</p>
      : view.recordView ? <section className="gyld-section" aria-label="Open task">
        <TaskLookup value={view.openId} act={act} />
      </section>
      : <section className="gyld-section" aria-label="Project tasks">
        <h3>Project tasks</h3>
        <div className="gyld-actions"><label><input type="checkbox" checked={view.hide}
          onChange={event => act({ kind: 'filter', value: event.currentTarget.checked })} /> Hide obsolete tasks</label>
          <button onClick={() => refresh?.refresh(true)}>Refresh tasks</button></div>
        {data?.list ? tasks.length ? <ul className="gyld-list">{tasks.map(row => <li className="gyld-row" key={row.id}>
          <div className="gyld-row-main"><button disabled={disabled} draggable={view.writable && !disabled}
            onDragStart={event => writeFolderDrag(event, view.mountId, row.id)} onClick={() => act({ kind: 'open', id: row.id })}>
            {row.title ?? 'Untitled task'}</button> <RecordHandles record={row} /></div>
          <span className="gyld-badge">{row.status}</span>
          {row.present_in?.slice(0, -1).map((handle, index) => <button key={handle.id} type="button"
            aria-label={`Switch to ${handle.label}`} disabled={disabled}
            onClick={() => { void select?.(handle.mounted ? null : handle.id).catch(() => {}); }}>
            {handle.label}{row.differs_from_parent && index === (row.present_in?.length ?? 0) - 2 ? '*' : ''}
          </button>)}
        </li>)}</ul> : <p>{view.hide && data.list.next_after ? 'No matching tasks on this page.'
          : view.hide ? 'No tasks match the filter.' : 'This project has no tasks.'}</p>
          : <p role="status">Loading project tasks…</p>}
        {Boolean(data?.list?.next_after) && <button onClick={more}>Load more tasks</button>}
        <TaskLookup value={view.openId} act={act} />
      </section>}
  </section>;
}

function TaskLookup({ value, act }: { value: string; act: (intent: Intent) => void }) {
  return <form className="gyld-record-form" onSubmit={event => { event.preventDefault(); act({ kind: 'open-id' }); }}>
    <label>Record ID<GripInput {...gripTextField(TASK, value, value => act({ kind: 'uuid', value }))} /></label>
    <button type="submit">Open task</button>
  </form>;
}

function TaskEditor() {
  const view = useGrip(TASK);
  const act = useGrip(TASK_INTENT);
  const report = useGrip(TASK_REPORT);
  const connection = useGrip(CONNECTION_STATUS);
  const data = useGrip(READ_RESULT);
  const more = useGrip(TASK_MORE);
  const draft = view?.draft;
  if (!draft || !act) return null;
  const { task, detailsDirty } = view;
  const disabled = report?.busy || connection?.selecting;
  const roles = connection?.mount?.roles ?? [];
  const history = (data?.history?.events ?? []) as History[];
  const creating = !draft.baseline;
  const canEdit = creating || task?.editable === true;
  const change = (field: 'title' | 'instructions' | 'role' | 'note' | 'reason', value: string) => act({ kind: 'input', field, value });
  return <section className="gyld-section" aria-label={creating ? 'New task' : 'Edit task'}>
    <h3>{creating ? 'New Task' : `Edit ${task?.title ?? 'task'}`}</h3>
    <form className="gyld-record-form" onSubmit={event => {
      event.preventDefault();
      act({ kind: draft.transition ? 'save-status' : canEdit ? 'save' : 'done' });
    }}>
      <fieldset disabled={disabled}><label>Title<GripInput readOnly={!canEdit} required
        {...gripTextField(TASK, draft.title, value => change('title', value))} /></label>
        <label>Instructions<GripTextarea readOnly={!canEdit} required
          {...gripTextField(TASK, draft.instructions, value => change('instructions', value))} /></label>
        {creating && <><label>Role<select value={draft.role} onChange={event => change('role', event.currentTarget.value)}>
          {roles.map(role => <option value={role.id} key={role.id}>{role.label}</option>)}</select></label>
          <label className="gyld-record-check"><input type="checkbox" checked={draft.review}
            onChange={event => act({ kind: 'review', value: event.currentTarget.checked })} /> Require review</label></>}
        {!creating && <section aria-label="Task status">
          <h4>Status</h4><p>{task?.status}</p>
          {task?.review_required && !task.status_actions?.includes('completed') && <p>Completion requires review.</p>}
          {task?.status_actions?.map(status => <button type="button" disabled={detailsDirty}
            key={status} onClick={() => act({ kind: 'status', value: status })}>{statuses[status]}</button>)}
          {draft.transition && <><label>Reason (optional)<GripTextarea
            {...gripTextField(TASK, draft.reason, value => change('reason', value))} /></label>
            <button type="button" onClick={() => act({ kind: 'status' })}>Cancel status change</button></>}
        </section>}
        <div className="gyld-actions">
          {(canEdit || draft.transition) && <button type="submit">{draft.transition ? 'Save status' : creating ? 'Create task' : 'Save task'}</button>}
          {!creating && <button type="button" onClick={() => act({ kind: 'reload' })}>Reload task</button>}
          <button type="button" onClick={() => act({ kind: 'cancel' })}>Cancel</button>
          {!creating && !draft.transition && <button type="button" onClick={() => act({ kind: 'done' })}>Done</button>}
        </div>
      </fieldset>
    </form>
    {!creating && <section aria-label="Task history"><h4>History</h4>
      {view.historyLoading ? <p role="status">Loading history…</p>
        : view.historyFailed ? null
        : !task?.history_available ? <p>Task history is unavailable on this handle.</p>
        : history.length ? <ul className="gyld-list">{history.map(item => <li key={item.id}>
          <time>{item.recorded_at}</time> · {item.author}{item.status && <p>{item.previous_status} → {item.status}</p>}
          {item.note && <p>{item.note}</p>}</li>)}</ul> : <p>No history yet.</p>}
      {Boolean(data?.history?.next_after) && <button onClick={more}>Load more history</button>}
      {task?.can_add_note && <form className="gyld-record-form" onSubmit={event => {
        event.preventDefault(); act({ kind: 'add-note' });
      }}><label>History note<GripTextarea disabled={disabled}
        {...gripTextField(TASK, draft.note, value => change('note', value))} /></label>
        <button disabled={disabled || !draft.note.trim()} type="submit">Add note</button>
      </form>}
    </section>}
  </section>;
}
