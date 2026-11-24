import { useEffect, useRef, useState } from 'react';
import { openInspection, type InspectionSession, type InspectionStatus } from './assistance';

interface Attempt {
  controller: AbortController;
  session?: InspectionSession;
}

export default function AssistancePanel() {
  const active = useRef<Attempt | null>(null);
  const [status, setStatus] = useState<InspectionStatus | null>(null);
  const [snapshot, setSnapshot] = useState('');
  const [snapshotError, setSnapshotError] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => {
    const attempt = active.current;
    active.current = null;
    attempt?.controller.abort();
  }, []);

  function stop() {
    const attempt = active.current;
    active.current = null;
    attempt?.controller.abort();
    setStatus(null);
    setSnapshot('');
    setSnapshotError('');
    setStarting(false);
    setError('');
  }

  function refreshSnapshot() {
    const session = active.current?.session;
    if (!session) {
      return;
    }
    try {
      setSnapshot(JSON.stringify(session.read(), null, 2));
      setSnapshotError('');
    } catch {
      setSnapshot('');
      setSnapshotError('Could not read the viewer state.');
    }
  }

  async function start(zoomWrites: boolean) {
    if (active.current) {
      return;
    }
    const attempt: Attempt = { controller: new AbortController() };
    active.current = attempt;
    setStarting(true);
    setError('');

    function failed(message: string) {
      if (active.current === attempt) {
        stop();
        setError(message);
      }
    }

    try {
      attempt.session = await openInspection(attempt.controller.signal, zoomWrites, next => {
        if (active.current === attempt) {
          setStatus(next);
          setStarting(false);
        }
      }, () => failed('The inspection connection closed.'));
    } catch (cause) {
      failed(cause instanceof Error ? cause.message : 'Could not start inspection.');
    }
  }

  return (
    <div className="gyld-assistance" role="group" aria-label="Viewer assistance">
      {status ? (
        <>
          <span>{status.label}</span>
          {status.zoomWrites && <span>Zoom is the only editable setting.</span>}
          <span role="status">
            {status.paired ? 'Sharing viewer state' : status.offers.length > 0 ? 'Pairing requested' : 'Waiting for pairing'}
          </span>
          {status.offers.map(offer => (
            <span className="gyld-assistance" key={offer.token}>
              <span>Agent {offer.consumer.slice(0, 48)}</span>
              <button type="button" onClick={() => active.current?.session?.accept(offer.token)}>
                {status.zoomWrites ? 'Accept write pairing' : 'Accept pairing'}
              </button>
              <button type="button" onClick={() => active.current?.session?.decline(offer.token)}>Decline pairing</button>
            </span>
          ))}
          <button type="button" onClick={stop}>Stop sharing</button>
          <details className="gyld-assistance-snapshot" onToggle={event => {
            if (event.currentTarget.open) {
              refreshSnapshot();
            }
          }}>
            <summary>View shared state</summary>
            <button type="button" onClick={refreshSnapshot}>Refresh state</button>
            {snapshotError && <span role="alert">{snapshotError}</span>}
            {snapshot && <pre aria-label="Shared viewer state" tabIndex={0}>{snapshot}</pre>}
          </details>
        </>
      ) : starting ? (
        <>
          <span role="status">Starting inspection…</span>
          <button type="button" onClick={stop}>Cancel inspection</button>
        </>
      ) : (
        <>
          <button type="button" onClick={() => { void start(false); }}>Enable inspection</button>
          <button type="button" onClick={() => { void start(true); }}>Enable zoom writes</button>
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
