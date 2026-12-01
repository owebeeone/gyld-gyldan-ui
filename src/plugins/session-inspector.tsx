import { useGrip } from '@owebeeone/grip-react';
import { INSPECTOR_VIEW, type Context, type InspectorData, type Message, type RecordValue, type SessionRecord } from './session-inspector-taps';
import './session-inspector.css';

export function SessionInspector() {
  const { scope, data, busy, error, refresh, older } = useGrip(INSPECTOR_VIEW) ?? {};
  return <article className="gyld-view gyld-session-inspector">
    <header className="gyld-view-header">
      <div><h1>Session Inspector</h1>{scope === 'selected' && data && <p>{data.title}</p>}</div>
      {scope === 'selected' && <button type="button" disabled={!refresh || busy} onClick={refresh}>Refresh</button>}
    </header>
    <div className="gyld-view-body" aria-busy={scope === 'selected' && busy}>
      {scope === 'offline' && <p>Connect to Gyldan to inspect a session.</p>}
      {scope === 'choose' && <p>Open a session from the Sessions list.</p>}
      {scope === 'different-handle' && <p>Return to the session’s original project and handle to inspect it.</p>}
      {scope === 'selected' && <>
        {error && <p role="alert">{error}</p>}
        {!data && !error && <p role="status">Loading session context…</p>}
        {data && <InspectionContents data={data} />}
        {data?.next_after && <button type="button" disabled={!older || busy} onClick={older}>Load older session activity</button>}
      </>}
    </div>
  </article>;
}

function InspectionContents({ data }: { data: InspectorData }) {
  const { acknowledged, awaiting, pending, deliveries: traffic, activity: replies } = data;
  return <>
    <section className="gyld-section" aria-label="Agent context">
      <h2>Agent context</h2>
      {acknowledged ? <>
        <p className="gyld-meta">Acknowledged delivery {acknowledged.sequence}</p>
        <ContextRecords context={acknowledged} empty="The acknowledged context contains no records." snapshot />
      </> : <p className="gyld-empty">The agent hasn’t acknowledged a delivery yet.</p>}
    </section>
    <section className="gyld-section" aria-label="Awaiting confirmation">
      <h2>Awaiting confirmation</h2>
      {awaiting ? <>
        <p className="gyld-meta">Delivery {awaiting.sequence} · {awaiting.mode === 'full' ? 'Full context' : 'Changes only'}</p>
        <ContextRecords context={awaiting} empty="This delivery contains no record changes." />
      </> : <p className="gyld-empty">There’s no delivery awaiting confirmation.</p>}
      {traffic.length > 0 && <details>
        <summary>Delivery history</summary>
        <ul className="gyld-inspector-list">{traffic.map(message => <li key={message.sequence}>
          {message.kind === 'ack' ? `Agent acknowledged delivery ${message.payload}` : `Prepared delivery ${message.sequence}`}
        </li>)}</ul>
      </details>}
    </section>
    <section className="gyld-section" aria-label="Pending delivery">
      <h2>Pending delivery</h2>
      <ContextRecords context={pending} empty={pending.changed ? 'Context has changed without further record changes.'
        : 'The session’s lens has no further record changes.'} />
    </section>
    <section className="gyld-section" aria-label="From the agent">
      <h2>From the agent</h2>
      {replies.length ? <ul className="gyld-inspector-list">{replies.map(message => <li key={message.sequence}>
        <details>
          <summary>{activityLabel(message)} · {message.sequence}</summary>
          <Payload value={message.payload} />
        </details>
      </li>)}</ul> : <p className="gyld-empty">No agent submissions or commands in the loaded activity.</p>}
    </section>
  </>;
}

function activityLabel(message: Message) {
  if (message.direction === 'out') {
    const receipt = (message.payload as { result?: { action?: string; status?: string } } | null)?.result;
    if (receipt?.action === 'complete' && receipt.status === 'completed') return 'Task completion receipt';
    if (receipt?.action === 'claim' && receipt.status === 'current') return 'Task claim receipt';
    return 'Gyld reply';
  }
  return message.kind === 'submission' ? 'Agent submission' : 'Agent command';
}

function ContextRecords({ context, empty, snapshot }: { context: Context; empty: string; snapshot?: boolean }) {
  return <>
    {context.coverage?.partial && <p className="gyld-meta">Partial lens coverage · {context.coverage.limits.join(', ')}</p>}
    {context.records.length ? <ul className="gyld-inspector-list">
      {context.records.map(record => <li key={JSON.stringify([record.kind, record.source, record.id])}>
        <RecordDetails record={record} snapshot={snapshot} />
      </li>)}
    </ul> : <p className="gyld-empty">{empty}</p>}
  </>;
}

function RecordDetails({ record, snapshot }: { record: SessionRecord; snapshot?: boolean }) {
  const { before, after } = record;
  const value = after ?? before;
  const title = value?.fields?.title ?? value?.title ?? value?.fields?.name;
  const label = typeof title === 'string' && title ? title : record.id;
  const kind = record.kind === 'task' ? 'Task' : value?.concept ?? 'Record';
  const changes = { included: 'Included', added: 'Added', changed: 'Changed', removed: 'Removed' };
  return <details>
    <summary><strong>{label}</strong> <span className="gyld-meta">{kind}{snapshot ? '' : ` · ${changes[record.change]}`}</span></summary>
    <p className="gyld-meta">{record.id}{record.source ? ` · ${record.source}` : ''}</p>
    {snapshot ? <Payload value={value?.fields ?? value} /> : <div className="gyld-inspector-values">
      <div><h3>Before</h3>{before ? <Payload value={before.fields ?? before} /> : <p>Absent</p>}</div>
      <div><h3>After</h3>{after ? <Payload value={after.fields ?? after} /> : <p>Absent</p>}</div>
    </div>}
  </details>;
}

function Payload({ value }: { value: unknown }) {
  return <pre>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>;
}
