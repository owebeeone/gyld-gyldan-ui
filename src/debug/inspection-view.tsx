import { useGrip } from '@owebeeone/grip-react';
import { INSPECTION, INSPECTION_INTENT } from './inspection-taps';

export function InspectionView() {
  const current = useGrip(INSPECTION);
  const intent = useGrip(INSPECTION_INTENT);
  const status = current?.status;
  return <div className="gyld-assistance" role="group" aria-label="Viewer assistance">
    {status ? <>
      <span>{status.label}</span>
      {status.writeActions && <span>This pairing can change zoom and open concept record views.</span>}
      <span role="status">{status.paired ? 'Sharing viewer state' : status.offers.length ? 'Pairing requested' : 'Waiting for pairing'}</span>
      {status.offers.map(offer => <span key={offer.token}>
        <span>Agent {offer.consumer.slice(0, 48)}</span>
        <button onClick={() => intent?.({ type: 'accept', token: offer.token })}>
          {status.writeActions ? 'Accept write pairing' : 'Accept pairing'}</button>
        <button onClick={() => intent?.({ type: 'decline', token: offer.token })}>Decline pairing</button>
      </span>)}
      <button onClick={() => intent?.({ type: 'stop' })}>Stop sharing</button>
      <details className="gyld-assistance-snapshot" onToggle={event => {
        if (event.currentTarget.open) intent?.({ type: 'read' });
      }}><summary>View shared state</summary>
        <button onClick={() => intent?.({ type: 'read' })}>Refresh state</button>
        {current?.snapshot && <pre aria-label="Shared viewer state" tabIndex={0}>{current.snapshot}</pre>}
      </details>
    </> : current?.starting ? <><span role="status">Starting inspection…</span>
      <button onClick={() => intent?.({ type: 'stop' })}>Cancel inspection</button></> : <>
        <button onClick={() => intent?.({ type: 'start', writeActions: false })}>Enable inspection</button>
        <button onClick={() => intent?.({ type: 'start', writeActions: true })}>Enable read/write inspection</button>
      </>}
    {current?.error && <span role="alert">{current.error}</span>}
  </div>;
}
