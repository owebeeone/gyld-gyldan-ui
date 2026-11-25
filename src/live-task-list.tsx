import { useCallback, useEffect, useId, useState } from 'react';
import { useGyldConnection, type GyldMount } from './live-connection';
import { writeFolderDrag } from './folder-drag';
import { Badge, Empty } from './ui';
import { useWorkspaceRead } from './workspace-views';
import { RecordHandles } from './record-handles';

export interface TaskHandlePresence {
  id: string;
  label: string;
  mounted: boolean;
}

interface TaskSummary {
  id: string;
  title: string | null;
  status: string | null;
  role_id: string | null;
  present_in: TaskHandlePresence[];
  differs_from_parent: boolean;
}

interface TaskPage {
  tasks: TaskSummary[];
  next_after: string | null;
}

export const projectTaskSaved = 'gyld-project-task-saved';

function appendTasks(previous: TaskPage, next: TaskPage): TaskPage {
  const seen = new Set(previous.tasks.map(task => task.id));
  return { tasks: [...previous.tasks, ...next.tasks.filter(task => !seen.has(task.id))], next_after: next.next_after };
}

export function LiveTaskList({ mount, invoke, onOpen, canFile }: {
  mount: GyldMount;
  invoke: ReturnType<typeof useGyldConnection>['invoke'];
  onOpen: (id: string) => void;
  canFile: boolean;
}) {
  const heading = useId();
  const { selectHandle, selectingHandle } = useGyldConnection();
  const [selectionError, setSelectionError] = useState<string>();
  const request = useCallback((signal: AbortSignal, after?: string) => invoke<TaskPage>({
    v: 1, op: 'task.list', args: { order: 'title', ...(after ? { after } : {}) },
  }, signal), [invoke]);
  const { data: page, busy, error, load } = useWorkspaceRead(`${mount.mountId}:task.list:title`, request, appendTasks);
  const cursor = page?.next_after;

  useEffect(() => {
    function onSaved(event: Event) {
      if (event instanceof CustomEvent && event.detail === mount.mountId) {
        void load();
      }
    }
    window.addEventListener(projectTaskSaved, onSaved);
    return () => window.removeEventListener(projectTaskSaved, onSaved);
  }, [load, mount.mountId]);

  async function activate(handle: TaskHandlePresence) {
    setSelectionError(undefined);
    try {
      await selectHandle(handle.mounted ? null : handle.id);
    } catch (cause) {
      setSelectionError(cause instanceof Error ? cause.message : 'Unable to switch active handle.');
    }
  }

  return (
    <section className="gyld-section gyld-record-load-error" aria-labelledby={heading} aria-busy={busy || selectingHandle}>
      <div className="gyld-row">
        <h2 className="gyld-row-main" id={heading}>Project tasks</h2>
        <button type="button" onClick={() => void load()} disabled={busy}>Refresh tasks</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {selectionError && <p role="alert">{selectionError}</p>}
      {busy && !page && <p role="status">Loading project tasks…</p>}
      {page && page.tasks.length === 0 && <Empty>This project has no tasks.</Empty>}
      {page && page.tasks.length > 0 && <ul className="gyld-list">
        {page.tasks.map(task => {
          const role = mount.roles.find(item => item.id === task.role_id);
          const ancestors = task.present_in?.slice(0, -1) ?? [];
          return <li key={task.id} className="gyld-row">
            <div className="gyld-row-main">
              <button type="button" onClick={() => onOpen(task.id)} draggable={canFile && !selectingHandle}
                onDragStart={event => writeFolderDrag(event, mount.mountId, task.id)}>{task.title || 'Untitled task'}</button>
              {role && <span className="gyld-meta"> {role.label}</span>}
              <RecordHandles record={task} />
            </div>
            {task.status && <Badge status={task.status} />}
            {ancestors.length > 0 && <div className="gyld-scope">
              {ancestors.map((handle, index) => {
                const modified = task.differs_from_parent && index === ancestors.length - 1;
                const description = modified ? 'This task differs from the version in this handle.' : undefined;
                return <button key={handle.id} type="button" className="gyld-task-ancestor"
                  aria-label={`Switch to ${handle.label}`} aria-description={description} title={description}
                  disabled={selectingHandle} onClick={() => void activate(handle)}>
                  {handle.label}{modified && <span aria-hidden="true">*</span>}
                </button>;
              })}
            </div>}
          </li>;
        })}
      </ul>}
      {cursor && <div className="gyld-actions">
        <button type="button" onClick={() => void load(cursor)} disabled={busy}>
          Load more tasks
        </button>
      </div>}
    </section>
  );
}
