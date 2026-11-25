import { DESKTOP_CURRENT, DESKTOP_WINDOWS } from '@grythjs/desktop';
import { DESKTOP_RETARGET_TAB } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { lazy, Suspense, useState, type FormEvent } from 'react';
import { LIVE_HANDLE_ID, useGyldConnection } from './live-connection';
import { TOOL, useOpenView, type Location } from './links';
import { useWorkspaceMetadata } from './workspace-views';
import { viewerSessionLink } from './viewer-session';

const AssistancePanel = import.meta.env.DEV && __GYLD_ASSISTANCE__
  ? lazy(() => import('./debug/assistance-panel'))
  : null;

export function ConnectionBar() {
  const connection = useGyldConnection();
  const open = useOpenView();
  const desktop = useGrip(DESKTOP_CURRENT) ?? 1;
  const windows = useGrip(DESKTOP_WINDOWS);
  const retarget = useGrip(DESKTOP_RETARGET_TAB);
  const { metadata, error: metadataError, refresh: reloadMetadata } = useWorkspaceMetadata();
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [sessionLink, setSessionLink] = useState<string>();

  async function copySessionLink() {
    const link = viewerSessionLink(connection.viewerSessionId);
    try {
      await navigator.clipboard.writeText(link);
      setSessionLink('copied');
    } catch {
      setSessionLink(link);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setConnecting(true);
    setError('');
    try {
      await connection.connect(token.trim());
      setToken('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to connect to Gyldan.');
    } finally {
      setConnecting(false);
    }
  }

  function showHandles(location: Location) {
    const frame = windows?.find(window => window.desktop === desktop &&
      window.tabs.some(tab => tab.facet === TOOL.handles));
    const tab = frame?.tabs.find(item => item.facet === TOOL.handles);
    if (tab && retarget) {
      retarget(tab.id, tab.params ?? {});
      return;
    }
    open?.(TOOL.handles, location);
  }

  if (connection.status === 'checking') {
    return connection.desktopVisible ? <section className="gyld-connection" aria-label="Gyldan connection">
      <span role="status">Loading the handle for Desktop {desktop}…</span>
    </section> : null;
  }
  if (connection.status === 'ready') {
    const location = { handleId: connection.activeHandleId ?? LIVE_HANDLE_ID, mountId: connection.mount.mountId };
    const actionsDisabled = !open || connection.selectingHandle;
    return <section className="gyld-connection" aria-label="Gyldan connection">
      <div className="gyld-connection-source">
        <strong>Live Gyldan</strong>
        <span>{metadata?.project.title || 'Loading project…'}</span>
      </div>
      <button type="button" data-gyld-active-handle disabled={actionsDisabled}
        title={`Choose the handle for Desktop ${desktop}`} onClick={() => showHandles(location)}>
        Desktop {desktop} · {connection.selectingHandle ? 'Switching handle…' : metadata
          ? <>Handle <strong>{metadata.handle.label}</strong></>
          : 'Choose handle'}
      </button>
      {metadataError && <button type="button" disabled={connection.selectingHandle}
        onClick={() => void reloadMetadata()}>Retry project details</button>}
      <button type="button" disabled={actionsDisabled}
        onClick={() => open?.(TOOL.tasks, location)}>Open live Tasks</button>
      <button type="button" disabled={actionsDisabled}
        onClick={() => open?.(TOOL.documents, location)}>Open live Documents</button>
      <button type="button" onClick={() => void copySessionLink()}>Copy session link</button>
      {sessionLink === 'copied' ? <span role="status">Session link copied</span>
        : sessionLink && <input aria-label="Session link" readOnly value={sessionLink} onFocus={event => event.currentTarget.select()} />}
      {metadata?.read_only === false && <>
        <button className="gyld-live-action" type="button" disabled={actionsDisabled}
          onClick={() => open?.(TOOL.tasks, { ...location, create: true })}>New live task</button>
        <button className="gyld-live-action" type="button" disabled={actionsDisabled}
          onClick={() => open?.(TOOL.documents, { ...location, create: true })}>New live document</button>
      </>}
      {AssistancePanel && <Suspense fallback={null}><AssistancePanel /></Suspense>}
      {connection.requiresToken &&
        <button className="gyld-disconnect" type="button" onClick={connection.disconnect}>Disconnect</button>}
    </section>;
  }
  if (connection.status === 'offline' || connection.status === 'unconfigured') {
    return <section className="gyld-connection" aria-label="Gyldan connection">
      <span role="status">{connection.status === 'unconfigured'
        ? 'No Gyldan project is configured.'
        : 'Gyldan gateway unavailable'}</span>
      <button type="button" onClick={() => void connection.refresh()}>Retry connection</button>
    </section>;
  }
  return <section className="gyld-connection" aria-label="Gyldan connection">
    <strong>Connect to Gyldan</strong>
    <form onSubmit={submit}>
      <label>Access token
        <input type="password" autoComplete="off" required value={token}
          onChange={(event) => setToken(event.currentTarget.value)} />
      </label>
      <button type="submit" disabled={connecting}>{connecting ? 'Connecting…' : 'Connect'}</button>
    </form>
    {error && <span role="alert">{error}</span>}
  </section>;
}
