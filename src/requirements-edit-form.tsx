import { useEffect, useRef, useState, type FormEvent } from 'react';
import { GyldCommandError, type GyldMount, type GyldRequest, type useGyldConnection } from './live-connection';
import { knownFailure, message, pendingKey, savedRecordId, updatePending, type Attempt, type Receipt } from './record-save';
import { documentValues, readEditableRequirements, requirementValues, type EditableDocument, type EditableRequirement, type RequirementValues } from './requirements-edit-model';
import { Badge } from './ui';
import { RecordHandles } from './record-handles';
import { isRequirementPriority, priorityLabel } from './requirement-priority';
import './requirements-document.css';

type Invoke = ReturnType<typeof useGyldConnection>['invoke'];
type Row = { base: EditableRequirement; draft: RequirementValues };
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function RequirementsEditForm({ record, mount, invoke, onClose }: {
  record: EditableDocument;
  mount: GyldMount;
  invoke: Invoke;
  onClose: () => void;
}) {
  const [base, setBase] = useState(record);
  const [document, setDocument] = useState(documentValues(record));
  const [rows, setRows] = useState<Row[]>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [errorTarget, setErrorTarget] = useState<string>();
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const [attempt, setAttempt] = useState<Attempt>();
  const [confirmed, setConfirmed] = useState<Attempt>();
  const [conflict, setConflict] = useState<Attempt>();
  const active = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    setBusy(true);
    setError('');
    void (async () => {
      try {
        const latest = await invoke<EditableDocument>({ v: 1, op: 'document.get', args: { record_id: record.id } }, controller.signal);
        const requirements = await readEditableRequirements(invoke, record.id, latest.revision, controller.signal);
        if (!controller.signal.aborted) {
          setBase(latest);
          setDocument(documentValues(latest));
          setRows(requirements.map(row => ({ base: row, draft: requirementValues(row) })));
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(message(cause, 'Could not load the full document.'));
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
        }
      }
    })();
    return () => { alive.current = false; controller.abort(); };
  }, [invoke, record.id, reload]);

  async function adopt(current: Attempt, overwrite: boolean) {
    const args = current.request.args;
    const target = args.requirement_update as { record_id: string } | undefined;
    const latest = await invoke<EditableDocument>({ v: 1, op: 'document.get', args: { record_id: record.id } });
    const requirements = await readEditableRequirements(invoke, record.id, latest.revision);
    const requirement = target && requirements.find(row => row.id === target.record_id);
    if (target && !requirement) {
      throw new Error('The edited requirement is no longer linked. Your other drafts have been retained.');
    }
    if (!overwrite && (!equal(documentValues(latest), { title: args.title, body: args.body, description: args.description })
      || (requirement && !equal(requirementValues(requirement), {
        statement: (args.requirement_update as RequirementValues).statement,
        acceptance_criteria: (args.requirement_update as RequirementValues).acceptance_criteria,
        priority: (args.requirement_update as RequirementValues).priority,
      })))) {
      throw new Error('The save succeeded, but these values changed again. Reload the saved values to continue; other requirement drafts will stay.');
    }
    if (alive.current) {
      setBase(latest);
      setDocument(documentValues(latest));
      if (requirement) {
        setRows(previous => previous?.map(row => row.base.id === requirement.id
          ? { base: requirement, draft: requirementValues(requirement) } : row));
      }
    }
  }

  async function send(current: Attempt, check = false) {
    if (active.current) {
      return;
    }
    active.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setErrorTarget((current.request.args.requirement_update as { record_id: string } | undefined)?.record_id);
    const key = pendingKey(mount, 'document');
    const id = current.request.request_id;
    if (!check) {
      updatePending(key, id, true);
    }
    let committed = false;
    try {
      const receipt = await invoke<Receipt>(check ? { v: 1, op: 'command.status', args: { request_id: id } } : current.request);
      const saved = savedRecordId(receipt, id, 'document');
      if (!saved) {
        if (!check) {
          throw new Error('The save receipt could not be verified.');
        }
        setError('No receipt is available yet. Retrying uses the same request and request ID.');
        return;
      }
      const target = current.request.args.requirement_update as { record_id: string } | undefined;
      if (saved !== record.id || (target && receipt.records?.requirement !== target.record_id)) {
        throw new Error('The save receipt could not be verified.');
      }
      committed = true;
      updatePending(key, id, false);
      if (alive.current) {
        setAttempt(undefined);
        setConfirmed(current);
      }
      await adopt(current, false);
      if (alive.current) {
        setConfirmed(undefined);
        setConflict(undefined);
        setNotice(target ? 'Requirement and document saved together.' : 'Document saved.');
      }
    } catch (cause) {
      if (alive.current) {
        if (!committed) {
          const known = cause instanceof GyldCommandError && knownFailure.has(cause.code);
          if (known && !current.uncertain && !check) {
            updatePending(key, id, false);
          }
          setAttempt(known && !current.uncertain ? undefined : { ...current, uncertain: true });
          if (known && cause.code === 'conflict' && !current.uncertain) {
            setConflict(current);
          }
        }
        setError(committed ? `Save confirmed. ${message(cause, 'Current values could not be loaded.')}`
          : message(cause, 'Could not save.'));
      }
    } finally {
      active.current = false;
      if (alive.current) {
        setBusy(false);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || confirmed || attempt?.uncertain) {
      return;
    }
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const target = rows?.find(row => row.base.id === button?.dataset.requirementId);
    setErrorTarget(target?.base.id);
    if (target && !isRequirementPriority(target.draft.priority, base.requirement_priority)) {
      setError('Choose a priority accepted by the current concept. Nothing was saved.');
      return;
    }
    if (!document.title.trim() || !document.description.trim()
      || (target && (!target.draft.statement.trim() || !target.draft.acceptance_criteria.trim()))) {
      setError('Enter a title, document description, and the requirement statement and acceptance criteria.');
      return;
    }
    const args: GyldRequest['args'] = { ...document, record_id: record.id, expected_revision: base.revision };
    if (target) {
      args.requirement_update = { ...target.draft, record_id: target.base.id, expected_revision: target.base.revision };
    }
    const current: Attempt = { request: { v: 1, op: 'document.update', request_id: crypto.randomUUID(), args }, uncertain: false };
    setAttempt(current);
    void send(current);
  }

  async function reloadValues(current: Attempt) {
    if (active.current) {
      return;
    }
    active.current = true;
    setBusy(true);
    setError('');
    try {
      await adopt(current, true);
      if (alive.current) {
        setConflict(undefined);
        setConfirmed(undefined);
        setAttempt(undefined);
        setErrorTarget(undefined);
        setNotice('Latest document and selected requirement loaded. Other requirement drafts were retained.');
      }
    } catch (cause) {
      if (alive.current) {
        setError(message(cause, 'Could not reload the values.'));
      }
    } finally {
      active.current = false;
      if (alive.current) {
        setBusy(false);
      }
    }
  }

  const documentDirty = !equal(document, documentValues(base));
  const dirty = documentDirty || rows?.some(row => !equal(row.draft, requirementValues(row.base)));
  const frozen = busy || !!attempt?.uncertain || !!confirmed;
  return <form className="gyld-section gyld-record-form" aria-label="Edit requirements document" noValidate onSubmit={submit}>
    <h2>Edit document</h2>
    {busy && !rows && <p role="status">Loading the full document and all requirements…</p>}
    {error && !errorTarget && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {rows ? <fieldset disabled={frozen}>
      <label>Title<input name="title" required value={document.title} onChange={event => setDocument(previous => ({ ...previous, title: event.target.value }))} /></label>
      <label>Description<input name="description" required value={document.description} onChange={event => setDocument(previous => ({ ...previous, description: event.target.value }))} /></label>
      <label>Body<textarea name="body" rows={8} value={document.body} onChange={event => setDocument(previous => ({ ...previous, body: event.target.value }))} /></label>
      <button type="submit" disabled={!documentDirty}>Save document</button>
      <h3>Requirements</h3>
      {rows.length === 0 && <p>No requirements are linked to this document.</p>}
      {rows.map((row, index) => <fieldset key={row.base.id} className="gyld-requirement-input" data-requirement-id={row.base.id}>
        <legend>Requirement {index + 1}</legend>
        <RecordHandles record={row.base} />
        {error && errorTarget === row.base.id && <p role="alert">{error}</p>}
        {row.base.status && <Badge status={row.base.status} />}
        {(['statement', 'acceptance_criteria', 'priority'] as const).map(field => {
          const label = field === 'statement' ? 'Statement' : field === 'acceptance_criteria' ? 'Acceptance criteria' : 'Priority';
          const update = (value: string) => setRows(previous => previous?.map(item => item.base.id === row.base.id
            ? { ...item, draft: { ...item.draft, [field]: value } } : item));
          return <label key={field}>{label}{field === 'priority'
            ? <>
                {base.requirement_priority?.choices ? <select name={field} value={row.draft[field]} aria-invalid={!isRequirementPriority(row.draft.priority, base.requirement_priority)}
                  aria-describedby={!isRequirementPriority(row.draft.priority, base.requirement_priority) ? `priority-error-${row.base.id}` : undefined}
                  onChange={event => update(event.target.value)}>
                  <option value="" disabled={base.requirement_priority.required}>{base.requirement_priority.required ? 'Choose priority' : 'Unspecified'}</option>
                  {!isRequirementPriority(row.draft.priority, base.requirement_priority) && <option value={row.draft.priority} disabled>Invalid stored value: {row.draft.priority}</option>}
                  {base.requirement_priority.choices.map(value => <option key={value} value={value}>{priorityLabel(value)}</option>)}
                </select> : <input name={field} value={row.draft[field]} onChange={event => update(event.target.value)} />}
                {!isRequirementPriority(row.draft.priority, base.requirement_priority) && <span role="alert" id={`priority-error-${row.base.id}`}>
                  Invalid stored priority “{row.draft.priority}”. Choose a valid priority before saving this requirement.
                </span>}
              </>
            : <textarea name={field} required rows={field === 'statement' ? 2 : 3} value={row.draft[field]} onChange={event => update(event.target.value)} />}</label>;
        })}
        <button type="submit" data-requirement-id={row.base.id} aria-label={`Save requirement ${index + 1} and document`}
          disabled={!documentDirty && equal(row.draft, requirementValues(row.base))}>Save requirement and document</button>
      </fieldset>)}
    </fieldset> : !busy && <button type="button" onClick={() => setReload(value => value + 1)}>Retry loading full document</button>}
    {attempt?.uncertain && <div className="gyld-actions">
      <p>The save outcome is unknown. Request ID <code>{attempt.request.request_id}</code></p>
      <button type="button" disabled={busy} onClick={() => void send(attempt)}>Retry same save</button>
      <button type="button" disabled={busy} onClick={() => void send(attempt, true)}>Check save status</button>
    </div>}
    {(confirmed || conflict) && <button type="button" disabled={busy} onClick={() => void reloadValues((confirmed ?? conflict)!)}>
      Reload document and selected requirement; keep other drafts
    </button>}
    <div className="gyld-actions"><button type="button" disabled={frozen} onClick={onClose}>
      {dirty ? 'Discard remaining edits' : 'Done editing'}
    </button></div>
  </form>;
}
