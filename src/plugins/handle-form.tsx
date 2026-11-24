import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { GyldCommandError, useGyldConnection } from '../live-connection';
import '../live-records.css';

interface HandleReceipt {
  request_id: string;
  records?: { handle?: string };
  handle?: { label: string };
  status?: 'unresolved';
}

export const handleTypeLabels = {
  overlay: 'Overlay',
  cow: 'Copy-on-write (COW)',
} as const;

export type HandleMode = keyof typeof handleTypeLabels;
export const projectHandleSaved = 'gyld-project-handle-saved';

interface HandleFields {
  label: string;
  mode: HandleMode;
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const knownFailure = new Set([
  'busy', 'conflict', 'forbidden', 'invalid_request', 'request_too_large', 'selection_changed', 'unauthorized', 'unavailable',
]);

function pendingRequest(key: string) {
  try {
    const id = sessionStorage.getItem(key);
    return id && uuid.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function rememberRequest(key: string, id: string) {
  try {
    sessionStorage.setItem(key, id);
  } catch {
    // The open form tracks the request if browser storage is disabled.
  }
}

function forgetRequest(key: string, id: string) {
  try {
    if (sessionStorage.getItem(key) === id) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Browser storage can be disabled.
  }
}

export function HandleForm({ mountId, parentLabel, initiallyOpen = false, onOpen, onDismiss, onCreated }: {
  mountId: string;
  parentLabel: string;
  initiallyOpen?: boolean;
  onOpen?: () => void;
  onDismiss?: () => void;
  onCreated: (label?: string) => void;
}) {
  const { invoke } = useGyldConnection();
  const storageKey = `gyld.pending.${mountId}.handle`;
  const [pending, setPending] = useState(() => pendingRequest(storageKey));
  const [open, setOpen] = useState(initiallyOpen);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const attempt = useRef<{ id: string; fields: HandleFields } | undefined>(undefined);
  const nameInput = useRef<HTMLInputElement>(null);
  const statusButton = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const typeDescription = useId();

  useEffect(() => {
    if (open) {
      const target = pending ? statusButton : nameInput;
      target.current?.focus();
    }
  }, [open, pending]);

  function close() {
    setOpen(false);
    onDismiss?.();
  }

  async function save(requestId: string, fields?: HandleFields) {
    if (active.current) {
      return;
    }
    active.current = true;
    setBusy(true);
    setError(undefined);
    if (fields) {
      rememberRequest(storageKey, requestId);
    }
    try {
      const receipt = await invoke<HandleReceipt>(fields
        ? { v: 1, op: 'handle.create', args: { ...fields }, request_id: requestId }
        : { v: 1, op: 'command.status', args: { request_id: requestId } });
      if (receipt?.request_id === requestId && receipt.status === 'unresolved') {
        setPending(requestId);
        setError('Gyldan has not confirmed this handle creation.');
        return;
      }
      const handleId = receipt?.records?.handle;
      if (receipt?.request_id !== requestId || typeof handleId !== 'string' || !uuid.test(handleId)) {
        throw new Error('The handle creation could not be confirmed.');
      }
      forgetRequest(storageKey, requestId);
      setPending(undefined);
      close();
      attempt.current = undefined;
      window.dispatchEvent(new Event(projectHandleSaved));
      onCreated(receipt.handle?.label ?? fields?.label);
    } catch (cause) {
      const confirmedFailure = cause instanceof GyldCommandError && knownFailure.has(cause.code);
      if (fields && confirmedFailure) {
        forgetRequest(storageKey, requestId);
      } else {
        setPending(requestId);
      }
      setError(cause instanceof Error ? cause.message : 'Could not confirm handle creation.');
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) {
      return;
    }
    const saved = pending ?? pendingRequest(storageKey);
    if (saved) {
      setPending(saved);
      void save(saved);
      return;
    }
    const data = new FormData(event.currentTarget);
    const label = String(data.get('label') ?? '').trim();
    const mode = data.get('mode');
    if (!label) {
      setError('Enter a handle name.');
      return;
    }
    if (mode !== 'overlay' && mode !== 'cow') {
      setError('Choose a handle type.');
      return;
    }
    const fields: HandleFields = { label, mode };
    const previous = attempt.current;
    const current = previous?.fields.label === label && previous.fields.mode === mode
      ? previous
      : { id: crypto.randomUUID(), fields };
    attempt.current = current;
    void save(current.id, current.fields);
  }

  if (!open) {
    return <div className="gyld-actions">
      <button type="button" onClick={() => {
        setPending(pending ?? pendingRequest(storageKey));
        setOpen(true);
        setError(undefined);
        onOpen?.();
      }}>{pending ? 'Check handle creation' : 'New handle'}</button>
    </div>;
  }

  return (
    <form className="gyld-section gyld-record-form" aria-labelledby={heading} onSubmit={submit}>
      <h2 id={heading}>{pending ? 'Handle creation status' : 'New handle'}</h2>
      {pending ? <p className="gyld-meta">Check whether Gyldan created the handle.</p> : <>
        <p className="gyld-meta">Parent handle {parentLabel}</p>
        <fieldset disabled={busy}>
          <label>Handle name<input ref={nameInput} name="label" maxLength={120} required autoComplete="off" /></label>
          <label>Handle type
            <select name="mode" defaultValue="overlay" aria-describedby={typeDescription}>
              <option value="overlay">{handleTypeLabels.overlay}</option>
              <option value="cow">{handleTypeLabels.cow}</option>
            </select>
          </label>
          <p id={typeDescription} className="gyld-meta">
            Overlay follows later parent changes. Copy-on-write uses the parent view at creation.
          </p>
        </fieldset>
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="gyld-actions">
        <button ref={statusButton} type="submit" className="gyld-record-primary" disabled={busy}>
          {pending ? (busy ? 'Checking…' : 'Check save status') : (busy ? 'Creating…' : 'Create handle')}
        </button>
        <button type="button" disabled={busy} onClick={close}>{pending ? 'Close' : 'Cancel'}</button>
      </div>
    </form>
  );
}
