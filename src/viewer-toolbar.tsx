import { DESKTOP_OPEN_TOOL } from '@grythjs/plugin-api';
import { DESKTOP_CURRENT } from '@grythjs/desktop';
import { GripInput, useGrip } from '@owebeeone/grip-react';
import type { ComponentType } from 'react';
import { CONNECTION_STATUS, CONNECT, DISCONNECT, REFRESH_CONNECTION, COPY_SESSION_LINK } from './catalog-connection';
import { READ_RESULT, READ_STATUS, READ_REFRESH } from './catalog-reads';
import { OPEN_RECOVERED, PENDING, RECOVER, RECOVERY_MESSAGE } from './catalog-writes';
import { ACCESS, ACCESS_MODIFIER, SHOW_HANDLES } from './viewer-toolbar-taps';
import { TOOL } from './tool-links';
import { OPEN_RECORD_LINK } from './record-navigation-taps';
import { gripTextField } from './grip-text-field';

export function ViewerToolbar({ Inspection }: { Inspection?: ComponentType }) {
  const service = useGrip(CONNECTION_STATUS);
  const data = useGrip(READ_RESULT);
  const state = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const open = useGrip(DESKTOP_OPEN_TOOL);
  const openRecord = useGrip(OPEN_RECORD_LINK);
  const desk = useGrip(DESKTOP_CURRENT) ?? 1;
  const handles = useGrip(SHOW_HANDLES);
  const tokenInput = useGrip(ACCESS_MODIFIER);
  const connect = useGrip(CONNECT);
  const disconnect = useGrip(DISCONNECT);
  const retry = useGrip(REFRESH_CONNECTION);
  const sessionLink = useGrip(COPY_SESSION_LINK);
  const metadata = data?.summary;
  const project = metadata?.project as { title?: string } | undefined;
  const handle = metadata?.handle as { label?: string } | undefined;
  const mount = service?.mount;
  const params = mount ? { mountId: mount.mountId } : undefined;
  return <>
    <section className="gyld-connection" aria-label="Gyldan connection">
      {service?.status === 'ready' ? <>
        <span className="gyld-connection-source"><strong>Live Gyldan</strong><span>{project?.title ?? mount?.label}</span></span>
        <button data-gyld-active-handle onClick={handles} disabled={service.selecting}>
          Desktop {desk} · {service.selecting ? 'Switching handle…' : handle ? `Handle ${handle.label}` : 'Choose handle'}
        </button>
        {state?.type === 'error' && <button onClick={() => refresh?.retry(true)}>Retry project details</button>}
        <button disabled={service.selecting} onClick={() => open?.({ toolId: TOOL.tasks, params })}>Open live Tasks</button>
        <button disabled={service.selecting} onClick={() => open?.({ toolId: TOOL.documents, params })}>Open live Documents</button>
        <button onClick={sessionLink}>Copy session link</button>
        {metadata?.read_only === false && <>
          <button disabled={service.selecting} onClick={() => openRecord?.({ toolId: TOOL.taskRecord })}>New live task</button>
          <button disabled={service.selecting} onClick={() => openRecord?.({ toolId: TOOL.documentRecord })}>New live document</button>
        </>}
        {service.requiresToken && <button onClick={disconnect}>Disconnect</button>}
        {Inspection && <Inspection />}
      </> : service?.status === 'locked' ? <>
        <strong>Connect to Gyldan</strong>
        <form onSubmit={event => {
          event.preventDefault();
          connect?.(tokenInput?.get() ?? '');
          tokenInput?.set('');
        }}>
          <label>Access token<GripInput grip={ACCESS} tapGrip={ACCESS_MODIFIER} type="password" autoComplete="off" required /></label>
          <button type="submit">Connect</button>
        </form>
      </> : service?.status === 'checking' ? <span role="status">Connecting to Gyldan…</span> : <>
        <span role="status">{service?.status === 'unconfigured' ? 'No Gyldan project is configured.' : 'Gyldan gateway unavailable.'}</span>
        <button onClick={retry}>Retry connection</button>
      </>}
      {service?.error && <span role="alert">{service.error}</span>}
      {service?.notice && <span role="status">{service.notice}</span>}
      {service?.sessionLink && <GripInput {...gripTextField(CONNECTION_STATUS, service.sessionLink)}
        aria-label="Session link" readOnly onFocus={event => event.currentTarget.select()} />}
    </section>
    {service?.status === 'ready' && <PendingSaves />}
  </>;
}

function PendingSaves() {
  const saves = useGrip(PENDING);
  const action = useGrip(RECOVER);
  const open = useGrip(OPEN_RECOVERED);
  const message = useGrip(RECOVERY_MESSAGE);
  if (!saves?.length && !message) return null;
  return <section className="gyld-connection" aria-label="Pending saves">
    <strong>Pending saves</strong>
    {saves?.map(item => <div key={item.requestId} className="gyld-actions">
      <span>{item.operation}</span>
      {item.confirmed ? <span>Confirmed</span> : <button onClick={() => action?.(item.requestId, false)}>Check receipt</button>}
      {item.retry && <button onClick={() => action?.(item.requestId, true)}>Retry same save</button>}
      {item.open && <button onClick={() => open?.(item.requestId)}>Open saved {item.open}</button>}
    </div>)}
    {message && <span role="status">{message}</span>}
  </section>;
}
