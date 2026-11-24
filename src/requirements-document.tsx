import { useCallback } from 'react';
import { useGyldConnection } from './live-connection';
import { Badge, Empty } from './ui';
import { RecordHandles, type RecordPresence } from './record-handles';
import { useWorkspaceRead } from './workspace-views';
import './requirements-document.css';

interface Requirement extends RecordPresence {
  id: string;
  statement: string | null;
  acceptance_criteria: string | null;
  priority: string | null;
  status: string | null;
}

interface RequirementPage {
  items: Requirement[];
  next_after: string | null;
}

function appendRequirements(previous: RequirementPage, next: RequirementPage): RequirementPage {
  return { ...next, items: [...previous.items, ...next.items] };
}

export function RequirementsDocument({ mountId, recordId, revision }: {
  mountId: string;
  recordId: string;
  revision: string;
}) {
  const { invoke } = useGyldConnection();
  const request = useCallback((signal: AbortSignal, after?: string) => invoke<RequirementPage>({
    v: 1, op: 'document.requirements', args: after ? { record_id: recordId, after } : { record_id: recordId },
  }, signal), [invoke, recordId]);
  const key = `${mountId}:document.requirements:${recordId}:${revision}`;
  const { data, busy, error, load } = useWorkspaceRead(key, request, appendRequirements);
  const cursor = data?.next_after;

  return (
    <section className="gyld-linked-requirements gyld-record-load-error" aria-label="Linked requirements" aria-busy={busy}>
      <header className="gyld-actions gyld-linked-requirements-heading">
        <h3>Linked requirements</h3>
        <button type="button" disabled={busy} onClick={() => void load()}>Refresh requirements</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {busy && !data && <p role="status">Loading requirements…</p>}
      {data?.items.length === 0 && <Empty>No requirements are linked to this document.</Empty>}
      {!!data?.items.length && <ul className="gyld-list">
        {data.items.map(requirement => (
          <li className="gyld-requirement" key={requirement.id}>
            <h4>{requirement.statement || 'Untitled requirement'}</h4>
            <RecordHandles record={requirement} />
            {(requirement.priority || requirement.status) && <div className="gyld-actions">
              {requirement.priority && <span className="gyld-meta">Priority {requirement.priority}</span>}
              {requirement.status && <Badge status={requirement.status} />}
            </div>}
            {requirement.acceptance_criteria && <dl>
              <dt>Acceptance criteria</dt>
              <dd>{requirement.acceptance_criteria}</dd>
            </dl>}
          </li>
        ))}
      </ul>}
      {cursor && <div className="gyld-actions">
        <button type="button" disabled={busy} onClick={() => void load(cursor)}>Load more requirements</button>
      </div>}
    </section>
  );
}
