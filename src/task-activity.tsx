import { useCallback, useId, useRef, useState, type FormEvent } from 'react';
import { GyldCommandError, useGyldConnection } from './live-connection';
import { knownFailure, message, pendingKey, savedRecordId, updatePending, uuid, type Attempt, type Receipt } from './record-save';
import { Badge } from './ui';
import { useWorkspaceRead } from './workspace-views';

type TaskStatusAction = 'completed' | 'obsolete';

export interface TaskTransition {
  status: TaskStatusAction;
  revision: string;
}

export interface TaskActivityRecord {
  id: string;
  revision: string;
  status?: string;
  history_available?: boolean;
  can_add_note?: boolean;
  status_actions?: TaskStatusAction[];
}

interface TaskEvent {
  id: string;
  author: string;
  recorded_at: string;
  note: string | null;
  previous_status: string | null;
  status: string | null;
}

interface HistoryPage {
  events: TaskEvent[];
  next_after: string | null;
}

const actions = { completed: 'Mark complete', obsolete: 'No longer needed' } as const;
const noteLimit = 1000;

function appendHistory(previous: HistoryPage, next: HistoryPage): HistoryPage {
  const seen = new Set(previous.events.map(event => event.id));
  return { ...next, events: [...previous.events, ...next.events.filter(event => !seen.has(event.id))] };
}

function statusName(status: string) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function TaskActivity({ task, mountId, disabled, detailsDirty, closingBlocked,
  transition, setTransition, onLockChange, onStatusChange, onReload, onClose }: {
  task: TaskActivityRecord;
  mountId: string;
  disabled: boolean;
  detailsDirty: boolean;
  closingBlocked: boolean;
  transition?: TaskTransition;
  setTransition: (transition?: TaskTransition) => void;
  onLockChange: (locked: boolean) => void;
  onStatusChange: () => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const { invoke } = useGyldConnection();
  const [note, setNote] = useState('');
  const [attempt, setAttempt] = useState<Attempt>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const active = useRef(false);
  const statusHeading = useId();
  const historyHeading = useId();
  const transitionForm = useId();
  const request = useCallback((signal: AbortSignal, after?: string) => invoke<HistoryPage>(
    { v: 1, op: 'task.history', args: { record_id: task.id, ...(after ? { after } : {}) } }, signal,
  ), [invoke, task.id]);
  const history = useWorkspaceRead(task.history_available ? `${mountId}:task.history:${task.id}` : undefined,
    request, appendHistory);
  const locked = disabled || busy || Boolean(attempt);
  const canTransition = transition && task.status_actions?.includes(transition.status);

  async function send(current: Attempt, check = false) {
    if (active.current) return;
    active.current = true;
    onLockChange(true);
    setBusy(true);
    setFeedback(undefined);
    const requestId = current.request.request_id;
    const key = pendingKey({ mountId }, 'task');
    if (!check) updatePending(key, requestId, true);
    let uncertain = current.uncertain;
    try {
      const receipt = await invoke<Receipt>(check
        ? { v: 1, op: 'command.status', args: { request_id: requestId } }
        : current.request);
      const id = savedRecordId(receipt, requestId, 'task');
      if (check && !id) {
        setFeedback({ error: true, text: 'No receipt is available yet. Retrying uses the same request ID.' });
        return;
      }
      if (id !== task.id || typeof receipt.records?.event !== 'string' || !uuid.test(receipt.records.event)) {
        throw new Error('The task history receipt could not be verified.');
      }
      uncertain = false;
      setAttempt(undefined);
      updatePending(key, requestId, false);
      if (current.request.op === 'task.transition') {
        setTransition(undefined);
        onStatusChange();
        setFeedback({ error: false, text: 'Status changed and added to history.' });
      } else {
        setNote('');
        setFeedback({ error: false, text: 'Note added to history.' });
      }
      void history.load();
    } catch (cause) {
      const rejected = cause instanceof GyldCommandError && knownFailure.has(cause.code);
      uncertain = uncertain || !rejected;
      if (!uncertain) {
        updatePending(key, requestId, false);
        setAttempt(undefined);
      } else {
        setAttempt({ ...current, uncertain: true });
      }
      if (!uncertain && cause instanceof GyldCommandError && (cause.code === 'conflict' || cause.code === 'forbidden')) {
        setTransition(undefined);
        onReload();
      }
      setFeedback({ error: true, text: message(cause, 'Could not save task history.') });
    } finally {
      setBusy(false);
      onLockChange(uncertain);
      active.current = false;
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const isTransition = event.currentTarget.dataset.action === 'transition';
    const text = String(new FormData(event.currentTarget).get('note') ?? '').trim();
    if (isTransition ? !canTransition || detailsDirty : !task.can_add_note || !text) return;
    void send({
      request: {
        v: 1, op: isTransition ? 'task.transition' : 'task.note', request_id: crypto.randomUUID(),
        args: {
          record_id: task.id,
          ...(isTransition && transition ? { status: transition.status, expected_revision: transition.revision } : {}),
          ...(text ? { note: text } : {}),
        },
      },
      uncertain: false,
    });
  }

  return <>
    <section className="gyld-task-editor-section" aria-labelledby={statusHeading}>
      <div className="gyld-actions"><h3 id={statusHeading}>Status</h3>{task.status && <Badge status={task.status} />}</div>
      {canTransition ? <form id={transitionForm} className="gyld-record-form gyld-task-editor-section"
        data-action="transition" onSubmit={save}>
        <p className="gyld-meta">New status <Badge status={transition.status} /></p>
        <label>Reason (optional)<textarea name="note" rows={2} maxLength={noteLimit} disabled={locked} autoFocus /></label>
      </form> : Boolean(task.status_actions?.length) && <div className="gyld-actions">
        {task.status_actions?.map(status => <button key={status} type="button" disabled={locked || detailsDirty}
          onClick={() => { setFeedback(undefined); setTransition({ status, revision: task.revision }); }}>
          {actions[status]}
        </button>)}
      </div>}
      {detailsDirty && Boolean(task.status_actions?.length) && <p className="gyld-meta">Save your edits before changing status.</p>}
      {task.can_add_note && !task.status_actions?.includes('completed') &&
        (task.status === 'pending' || task.status === 'current') && <p className="gyld-meta">This task completes through its review gate.</p>}
    </section>
    <section className="gyld-task-editor-section" aria-labelledby={historyHeading}>
      <h3 id={historyHeading}>History</h3>
      {!task.history_available && <p className="gyld-meta">Task history is unavailable on this handle.</p>}
      {history.busy && !history.data && <p role="status">Loading task history…</p>}
      {history.error && <div className="gyld-actions">
        <p role="alert">{history.error}</p><button type="button" onClick={() => void history.load()}>Retry history</button>
      </div>}
      {history.data && (history.data.events.length ? <ol className="gyld-task-history">
        {history.data.events.map(event => <li key={event.id}>
          {event.status && <p>{event.previous_status
            ? `Changed status from ${statusName(event.previous_status)} to ${statusName(event.status)}.`
            : `Set status to ${statusName(event.status)}.`}</p>}
          {event.note && <p className="gyld-record-instructions">{event.note}</p>}
          <p className="gyld-meta">{event.author} · <time dateTime={event.recorded_at}>
            {new Date(event.recorded_at).toLocaleString()}
          </time></p>
        </li>)}
      </ol> : <p className="gyld-meta">No history entries yet.</p>)}
      {history.data?.next_after && <div className="gyld-actions">
        <button type="button" disabled={history.busy} onClick={() => void history.load(history.data?.next_after ?? undefined)}>
          Load earlier entries
        </button>
      </div>}
      {task.can_add_note && <form className="gyld-record-form gyld-task-editor-section" onSubmit={save}>
        <label>History note<textarea name="note" rows={2} required maxLength={noteLimit} value={note}
          disabled={locked} onChange={event => setNote(event.target.value)} /></label>
        <div className="gyld-actions"><button type="submit" disabled={locked || !note.trim()}>Add note</button></div>
      </form>}
    </section>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {attempt && <div className="gyld-actions">
      <button type="button" disabled={busy || disabled} onClick={() => void send(attempt)}>Retry same save</button>
      <button type="button" disabled={busy || disabled} onClick={() => void send(attempt, true)}>Check save status</button>
    </div>}
    <div className="gyld-actions">
      {canTransition ? <>
        <button type="submit" form={transitionForm} className="gyld-record-primary" disabled={locked || detailsDirty}>
          Save status
        </button>
        <button type="button" disabled={locked} onClick={() => setTransition(undefined)}>Cancel status change</button>
      </> : <button type="button" disabled={closingBlocked || busy || Boolean(attempt)} onClick={onClose}>
        {detailsDirty ? 'Cancel' : 'Done'}
      </button>}
    </div>
  </>;
}
