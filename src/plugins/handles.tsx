import { useCallback, useState } from 'react';
import { registerView, TOOL, useLocation } from '../links';
import { useGyldConnection } from '../live-connection';
import { Badge, Empty, LinkButton, View } from '../ui';
import { useWorkspaceMetadata, useWorkspaceRead } from '../workspace-views';
import { HandleForm, handleTypeLabels } from './handle-form';
import type { ProjectHandle as HandleEntry } from '../handle-graph-layout';

interface HandlePage {
  handles: HandleEntry[];
  cursor?: string | null;
}

function appendHandles(previous: HandlePage, next: HandlePage): HandlePage {
  return { ...next, handles: [...previous.handles, ...next.handles] };
}

function MountedHandles({ mountId }: { mountId?: string }) {
  const { location } = useLocation();
  const { metadata, busy, error, refresh } = useWorkspaceMetadata();
  const { activeHandleId, invoke, selectHandle, selectingHandle } = useGyldConnection();
  const [notice, setNotice] = useState<string>();
  const [selectionError, setSelectionError] = useState<string>();
  const listHandles = useCallback((signal: AbortSignal, after?: string) =>
    invoke<HandlePage>({ v: 1, op: 'handle.list', args: after ? { after } : {} }, signal), [invoke]);
  const handles = useWorkspaceRead(mountId && `${mountId}:handle.list`, listHandles, appendHandles);
  const projectHandles = handles.data?.handles;
  const cursor = handles.data?.cursor;
  const destination = { ...location, recordId: undefined, create: false };

  function reload() {
    refresh();
    void handles.load();
  }

  function created(label?: string) {
    setNotice(label ? `Created ${label}.` : 'Handle created.');
    void handles.load();
  }

  async function activate(handle: HandleEntry) {
    setSelectionError(undefined);
    try {
      await selectHandle(handle.mode === 'mounted' ? null : handle.id);
    } catch (cause) {
      setSelectionError(cause instanceof Error ? cause.message : 'Unable to switch active handle.');
    }
  }

  return (
    <View title="Handles" subtitle={metadata?.project.title} actions={
      <button type="button" disabled={busy || handles.busy || selectingHandle} onClick={reload}>Refresh</button>
    }>
      {busy && !metadata && <p role="status">Loading workspace from Gyldan…</p>}
      {error && <p role="alert">{error}</p>}
      {metadata?.read_only === false && mountId && (
        <div inert={selectingHandle}>
          <HandleForm mountId={mountId} parentLabel={metadata.handle.label}
            onCreated={created} onOpen={() => setNotice(undefined)} />
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {metadata && (
        <section className="gyld-section" aria-label="Mounted handle">
          <h2>{metadata.handle.label}</h2>
          <dl className="gyld-fields">
            <dt>Handle ID</dt><dd>{metadata.handle.id}</dd>
            {metadata.project.purpose && <><dt>Purpose</dt><dd>{metadata.project.purpose}</dd></>}
            {metadata.project.scope && <><dt>Scope</dt><dd>{metadata.project.scope}</dd></>}
            {metadata.read_only && <><dt>Access</dt><dd>Read-only</dd></>}
          </dl>
          <div className="gyld-actions">
            <LinkButton tool={TOOL.concepts} location={destination}>Open concepts</LinkButton>
            <LinkButton tool={TOOL.folders} location={destination}>Open folders</LinkButton>
            <LinkButton tool={TOOL.sessions} location={destination}>Open sessions</LinkButton>
            <LinkButton tool={TOOL.tasks} location={destination}>Open tasks</LinkButton>
            <LinkButton tool={TOOL.documents} location={destination}>Open documents</LinkButton>
          </div>
        </section>
      )}
      {mountId && <section className="gyld-section gyld-record-load-error" aria-label="Project handles"
        aria-busy={handles.busy || selectingHandle}>
        <h2>Project handles</h2>
        {handles.error && <p role="alert">{handles.error}</p>}
        {selectionError && <p role="alert">{selectionError}</p>}
        {handles.busy && !projectHandles && <p role="status">Loading handles from Gyldan…</p>}
        {projectHandles?.length === 0 && !cursor && <Empty>No project handles are available.</Empty>}
        {!!projectHandles?.length && <ul className="gyld-list">
          {projectHandles.map(handle => {
            const active = activeHandleId === null ? handle.mode === 'mounted' : handle.id === activeHandleId;
            return <li className="gyld-row" key={handle.id} aria-current={active || undefined}>
              <div className="gyld-row-main">
                {active ? <strong>{handle.label}</strong> :
                  <button type="button" className="gyld-link" disabled={selectingHandle}
                    onClick={() => void activate(handle)}>{handle.label}</button>}
              </div>
              {active && <Badge status="Active" />}
              {handle.mode === 'ancestor' ? <span className="gyld-meta">Ontology handle · read-only</span>
                : handle.mode !== 'mounted' && <span className="gyld-meta">{handleTypeLabels[handle.mode]}</span>}
              <code className="gyld-meta">{handle.id}</code>
            </li>;
          })}
        </ul>}
        {cursor && <div className="gyld-actions">
          <button type="button" disabled={handles.busy || selectingHandle}
            onClick={() => void handles.load(cursor)}>Load more handles</button>
        </div>}
      </section>}
    </View>
  );
}

function Handles() {
  const { mount } = useGyldConnection();
  return <MountedHandles key={mount?.mountId} mountId={mount?.mountId} />;
}

registerView(TOOL.handles, 'Handles', 'navigation', Handles);
