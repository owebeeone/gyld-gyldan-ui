import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { GripInput, GripTextarea, useGrip } from '@owebeeone/grip-react';
import { TOOL, locationLink } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { tasksTabTaps, TASK, TASK_INTENT, TASK_REPORT, TASK_MORE, statuses, type Intent } from './clean-tasks-taps';
import { CONNECTION_STATUS, SELECT_HANDLE } from '../catalog-connection';
import { RecordHandles } from '../record-handles';
import { RecordFields } from '../record-fields';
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
  const more = useGrip(TASK_MORE);
  const select = useGrip(SELECT_HANDLE);
  if (!view || !act) return <section className="gyld-view"><h2>{offlineTitle}</h2><p>Connect to Gyldan to view tasks.</p></section>;
  const disabled = report?.busy || connection?.selecting;
  const tasks = view.tasks;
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
    {view.loadError && <p role="alert">{view.loadError} <button onClick={view.retry}>Retry</button></p>}
    {!view.scopeMatches ? <section className="gyld-section"><p>This task is on another handle.</p>
      {view.originalMount === view.mountId && view.originalHandle !== undefined && <button disabled={disabled}
        onClick={() => { void select?.(view.originalHandle ?? null).catch(() => {}); }}>Switch to task handle</button>}
      </section> : view.draft ? <TaskEditor key={view.creating ? view.mountId : view.draft.id} />
      : view.selected ? task ? <section className="gyld-section" aria-label="Task details">
        <h3>{task.title ?? 'Untitled task'}</h3><RecordHandles record={task} />
        {view.presentation ? <RecordFields presentation={view.presentation} />
          : <><p>{task.status}</p><p className="gyld-record-instructions">{task.instructions}</p></>}
        <dl className="gyld-fields"><dt>Role</dt><dd>{connection?.mount?.roles.find(role => role.id === task.role_id)?.label ?? task.role_id}</dd>
          <dt>Record ID</dt><dd><code>{task.id}</code></dd><dt>Revision</dt><dd>{task.revision}</dd>
          {!view.presentation && task.review_required && <><dt>Review</dt><dd>Required</dd></>}</dl>
        <button disabled={disabled} onClick={() => act({ kind: 'edit' })}>Edit task</button>
      </section> : <p role="status">Opening task…</p>
      : view.recordView ? <section className="gyld-section" aria-label="Open task">
        <TaskLookup value={view.openId} act={act} />
      </section>
      : <section className="gyld-section" aria-label="Project tasks">
        <h3>Project tasks</h3>
        <div className="gyld-actions"><label><input type="checkbox" checked={view.hide}
          onChange={event => act({ kind: 'filter', value: event.currentTarget.checked })} /> Hide obsolete tasks</label>
          <button onClick={view.refresh}>Refresh tasks</button></div>
        {tasks ? tasks.length ? <ul className="gyld-list">{tasks.map(row => <li className="gyld-row" key={row.id}>
          <div className="gyld-row-main"><button disabled={disabled} draggable={view.writable && !disabled}
            onDragStart={event => writeFolderDrag(event, view.mountId, row.id)} onClick={() => act({ kind: 'open', id: row.id })}>
            {row.title ?? 'Untitled task'}</button> <RecordHandles record={row} /></div>
          <span className="gyld-badge">{row.status}</span>
          {row.present_in?.slice(0, -1).map((handle, index) => <button key={handle.id} type="button"
            aria-label={`Switch to ${handle.label}`} disabled={disabled}
            onClick={() => { void select?.(handle.mounted ? null : handle.id).catch(() => {}); }}>
            {handle.label}{row.differs_from_parent && index === (row.present_in?.length ?? 0) - 2 ? '*' : ''}
          </button>)}
        </li>)}</ul> : <p>{view.hide && view.moreTasks ? 'No matching tasks on this page.'
          : view.hide ? 'No tasks match the filter.' : 'This project has no tasks.'}</p>
          : <p role="status">Loading project tasks…</p>}
        {view.moreTasks && <button onClick={more}>Load more tasks</button>}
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
  const more = useGrip(TASK_MORE);
  const draft = view?.draft;
  if (!draft || !act) return null;
  const { task, detailsDirty } = view;
  const disabled = report?.busy || connection?.selecting;
  const roles = connection?.mount?.roles ?? [];
  const history = view.history;
  const creating = !draft.baseline;
  const canEdit = creating || task?.editable === true;
  const change = (field: 'title' | 'instructions' | 'role' | 'note' | 'reason', value: string) => act({ kind: 'input', field, value });
  return <section className="gyld-section" aria-label={creating ? 'New task' : 'Edit task'}>
    <h3>{creating ? 'New Task' : `Edit ${task?.title ?? 'task'}`}</h3>
    <form className="gyld-record-form" onSubmit={event => {
      event.preventDefault();
      act({ kind: draft.transition ? 'save-status' : canEdit ? 'save' : 'done' });
    }}>
      <fieldset disabled={disabled}><label>Title<GripInput readOnly={!canEdit} required={creating}
        {...gripTextField(TASK, draft.title, value => change('title', value))} /></label>
        <label>Instructions<GripTextarea readOnly={!canEdit} required={creating}
          {...gripTextField(TASK, draft.instructions, value => change('instructions', value))} /></label>
        {creating && <><label>Role<select value={draft.role} onChange={event => change('role', event.currentTarget.value)}>
          {roles.map(role => <option value={role.id} key={role.id}>{role.label}</option>)}</select></label>
          <label className="gyld-record-check"><input type="checkbox" checked={draft.review}
            onChange={event => act({ kind: 'review', value: event.currentTarget.checked })} /> Require review</label></>}
        {canEdit && view.editFields.map(field => {
          const name = field.name;
          const picker = view.picker?.field === name ? view.picker : undefined;
          if (typeof field.value === 'string') return <label key={name}>{field.label}<GripTextarea
            {...gripTextField(TASK, field.value, value => act({ kind: 'field-text', field: name, value }))} /></label>;
          const selected = field.value;
          const history = field.target === 'WorkItemEvent';
          return <fieldset className="gyld-task-references" key={name} aria-label={field.label}>
            <legend>{field.label}</legend>
            {field.blocked ? <p>This list contains a reference unavailable on this handle.</p> : <>
              {selected.length > 0 && <ol>{selected.map((item, index) => <li key={item.id}>
                <span>{item.label}</span>{item.detail && <small>{item.detail}</small>}
                <div className="gyld-actions">
                  <button type="button" disabled={index === 0} aria-label={`Move ${item.label} up`}
                    onClick={() => act({ kind: 'reference-move', field: name, id: item.id, direction: -1 })}>Up</button>
                  <button type="button" disabled={index === selected.length - 1} aria-label={`Move ${item.label} down`}
                    onClick={() => act({ kind: 'reference-move', field: name, id: item.id, direction: 1 })}>Down</button>
                  <button type="button" aria-label={`Remove ${item.label}`}
                    onClick={() => act({ kind: 'reference-remove', field: name, id: item.id })}>Remove</button>
                </div>
              </li>)}</ol>}
              <div><button type="button" aria-expanded={Boolean(picker)} onClick={() => act({ kind: 'reference-picker', field: name })}>
                {picker ? 'Close choices' : `Add ${history ? 'history entry' : 'task'}`}
              </button></div>
              {picker && <div className="gyld-task-reference-picker">
                <label>{history ? 'Search task history' : 'Search tasks'}<GripInput type="search" maxLength={100}
                  onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
                  {...gripTextField(TASK, picker.search, value => act({ kind: 'reference-search', field: name, value }))} /></label>
                {!picker.choices ? <p role="status">Loading choices…</p> : picker.choices.error ? <p role="alert">{picker.choices.error}</p>
                  : picker.choices.items.length ? <ul>{picker.choices.items.map(item => <li key={item.id}>
                    <button type="button" disabled={selected.some(entry => entry.id === item.id)}
                      onClick={() => act({ kind: 'reference-add', field: name, id: item.id })}>{item.label}</button>
                    {item.detail && <small>{item.detail}</small>}
                  </li>)}</ul> : <p>No matching records.</p>}
                <div className="gyld-actions">
                  {picker.previous && <button type="button" onClick={() => act({ kind: 'reference-previous', field: name })}>Previous choices</button>}
                  {picker.choices?.next && <button type="button" onClick={() => act({ kind: 'reference-next', field: name })}>Next choices</button>}
                </div>
              </div>}
            </>}
          </fieldset>;
        })}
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
      {view.moreHistory && <button onClick={more}>Load more history</button>}
      {task?.can_add_note && <form className="gyld-record-form" onSubmit={event => {
        event.preventDefault(); act({ kind: 'add-note' });
      }}><label>History note<GripTextarea disabled={disabled}
        {...gripTextField(TASK, draft.note, value => change('note', value))} /></label>
        <button disabled={disabled || !draft.note.trim()} type="submit">Add note</button>
      </form>}
    </section>}
  </section>;
}
