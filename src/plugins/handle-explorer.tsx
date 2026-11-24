import { DESKTOP_CURRENT } from '@grythjs/desktop';
import { useGrip } from '@owebeeone/grip-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { GraphMenu, type GraphMenuTarget } from '../graph-menu';
import { handleLinkPath, layoutHandles, type ProjectHandle } from '../handle-graph-layout';
import { TOOL, registerView } from '../links';
import { useGyldConnection } from '../live-connection';
import { Empty, View } from '../ui';
import { useWorkspaceMetadata, useWorkspaceRead } from '../workspace-views';
import { HandleForm, handleTypeLabels, projectHandleSaved } from './handle-form';
import '../handle-explorer.css';

interface HandlePage {
  handles: ProjectHandle[];
  cursor?: string | null;
}

function HandleExplorer() {
  const { activeHandleId, cacheAuthority, invoke, mount, selectHandle, selectingHandle } = useGyldConnection();
  const { metadata, error: metadataError } = useWorkspaceMetadata();
  const desktop = useGrip(DESKTOP_CURRENT) ?? 1;
  const menuId = useId();
  const arrowId = useId();
  const [graphElement, setGraphElement] = useState<HTMLElement | null>(null);
  const [graphSize, setGraphSize] = useState({ width: 17, height: 38 });
  useEffect(() => {
    if (!graphElement) {
      return;
    }
    function measure() {
      if (graphElement) {
        const fontSize = parseFloat(getComputedStyle(graphElement).fontSize) || 16;
        const pane = graphElement.closest<HTMLElement>('.gyld-view');
        const zoom = graphElement.currentCSSZoom || 1;
        const offset = pane ? (graphElement.getBoundingClientRect().top - pane.getBoundingClientRect().top) / zoom + pane.scrollTop : 0;
        const height = pane ? Math.max(160, pane.clientHeight - offset - 8) / fontSize : 38;
        const width = graphElement.clientWidth / fontSize;
        setGraphSize(previous => Math.abs(previous.width - width) < 0.1 && Math.abs(previous.height - height) < 0.1
          ? previous : { width, height });
      }
    }
    const observer = new ResizeObserver(measure);
    observer.observe(graphElement);
    const pane = graphElement.closest('.gyld-view');
    if (pane) {
      observer.observe(pane);
    }
    measure();
    return () => observer.disconnect();
  }, [graphElement]);
  const [menu, setMenu] = useState<GraphMenuTarget>();
  const [creation, setCreation] = useState<{ desktop: number; parent: ProjectHandle }>();
  const [notice, setNotice] = useState<string>();
  const [selectionError, setSelectionError] = useState<string>();
  const retained = useRef<{ authority: object; handles: ProjectHandle[] } | undefined>(undefined);
  const request = useCallback(async (signal: AbortSignal) => {
    const handles = new Map<string, ProjectHandle>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      signal.throwIfAborted();
      const page: HandlePage = await invoke({ v: 1, op: 'handle.list', args: cursor ? { after: cursor } : {} }, signal);
      for (const handle of page.handles) {
        handles.set(handle.id, handle);
      }
      cursor = page.cursor ?? undefined;
      if (cursor !== undefined) {
        if (cursors.has(cursor)) {
          throw new Error('The project handle list repeated a page.');
        }
        cursors.add(cursor);
      }
    } while (cursor !== undefined);
    return [...handles.values()];
  }, [invoke]);
  const { data, busy, error, load } = useWorkspaceRead(mount && `${mount.mountId}:handle-explorer`, request);
  useEffect(() => {
    const refresh = () => { void load(); };
    window.addEventListener(projectHandleSaved, refresh);
    return () => window.removeEventListener(projectHandleSaved, refresh);
  }, [load]);

  // The project graph is the same for every handle accessible to this connection.
  const handles = data ?? (mount && retained.current?.authority === cacheAuthority ? retained.current?.handles : undefined);
  useEffect(() => {
    if (data && cacheAuthority) {
      retained.current = { authority: cacheAuthority, handles: data };
    }
  }, [cacheAuthority, data]);
  const layout = useMemo(() => handles && layoutHandles(handles, graphSize.width, graphSize.height), [handles, graphSize]);

  const openMenu = menu && !selectingHandle && layout?.positions.has(menu.id) ? menu : undefined;
  const writable = !!mount && metadata?.read_only === false;
  const parent = creation?.parent;
  const readyToCreate = creation?.desktop === desktop && parent?.id === metadata?.handle.id && writable;
  useEffect(() => {
    if (menu && !openMenu) {
      setMenu(undefined);
    }
  }, [menu, openMenu]);
  useEffect(() => {
    if (creation && (creation.desktop !== desktop ||
      (mount && activeHandleId !== (creation.parent.mode === 'mounted' ? null : creation.parent.id)))) {
      setCreation(undefined);
    }
  }, [activeHandleId, creation, desktop, mount]);

  async function activate(handle: ProjectHandle, create = false) {
    setCreation(undefined);
    setNotice(undefined);
    setSelectionError(undefined);
    try {
      await selectHandle(handle.mode === 'mounted' ? null : handle.id);
      if (create) {
        setCreation({ desktop, parent: handle });
      }
    } catch (cause) {
      setSelectionError(cause instanceof Error ? cause.message : 'Unable to switch active handle.');
    }
  }

  function openNode(id: string, create = false) {
    const handle = layout?.positions.get(id)?.handle;
    if (handle) {
      void activate(handle, create);
    }
  }

  function showMenu(handle: ProjectHandle, button: HTMLButtonElement, x: number, y: number) {
    setMenu({ id: handle.id, label: handle.label, button, x, y });
  }

  return (
    <View title="Handle Explorer" subtitle={metadata?.project.title} actions={
      <button type="button" disabled={!mount || busy || selectingHandle} onClick={() => void load()}>Refresh</button>
    }>
      {error && <p role="alert">{error}</p>}
      {selectionError && <p role="alert">{selectionError}</p>}
      {notice && <p role="status">{notice}</p>}
      {creation && !readyToCreate && metadataError && <p role="alert">{metadataError}</p>}
      {readyToCreate && parent && mount && <div inert={selectingHandle}>
        <HandleForm key={mount.mountId} mountId={mount.mountId} parentLabel={parent.label} initiallyOpen
          onDismiss={() => setCreation(undefined)} onCreated={label => setNotice(label ? `Created ${label}.` : 'Handle created.')} />
      </div>}
      {busy && !handles && <p role="status">Loading handles from Gyldan…</p>}
      {handles?.length === 0 && <Empty>No project handles are available.</Empty>}
      {layout && layout.nodes.length > 0 && (
        <section ref={setGraphElement} className="gyld-handle-graph gyld-project-handle-graph" aria-label="Project handle graph" style={{ blockSize: `${graphSize.height}em` }} aria-busy={busy || selectingHandle} tabIndex={0}>
          <div className="gyld-handle-graph-canvas" style={{ width: `${layout.width}em`, height: `${layout.height}em` }}>
            <svg className="gyld-handle-graph-links" viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true">
              <defs>
                <marker id={arrowId} viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="0.55" markerHeight="0.55"
                  markerUnits="userSpaceOnUse" orient="auto">
                  <path className="gyld-handle-arrow" d="M0 0 6 3 0 6z" />
                </marker>
              </defs>
              {layout.nodes.map(node => {
                const path = handleLinkPath(layout, node.handle.id);
                if (!path) {
                  return null;
                }
                return <path key={node.handle.id} data-parent-id={node.handle.parent_id} data-child-id={node.handle.id}
                  d={path} markerEnd={`url(#${arrowId})`} style={{ d: `path('${path}')` } as CSSProperties} />;
              })}
            </svg>
            <ul className="gyld-handle-graph-nodes">
              {layout.nodes.map(({ handle, x, y }) => {
                const active = activeHandleId === null ? handle.mode === 'mounted' : handle.id === activeHandleId;
                const parent = handle.parent_id ? layout.positions.get(handle.parent_id)?.handle : undefined;
                const mode = handle.mode === 'ancestor' ? 'Ontology handle · read-only'
                  : handle.mode === 'mounted' ? 'Mounted handle' : handleTypeLabels[handle.mode];
                return <li key={handle.id} style={{ left: `${x}em`, top: `${y}em`, width: `${layout.cardWidth}em`, height: `${layout.cardHeight}em` }}>
                  <button type="button" aria-label={active ? handle.label : `Switch to ${handle.label}`} aria-current={active || undefined}
                    aria-description={parent ? `${mode}. Parent ${parent.label}.` : mode}
                    title={handle.label} data-handle-id={handle.id} disabled={selectingHandle} onClick={() => void activate(handle)}
                    aria-haspopup="menu" aria-expanded={openMenu?.id === handle.id}
                    aria-controls={openMenu?.id === handle.id ? menuId : undefined} aria-keyshortcuts="Shift+F10 ContextMenu"
                    onContextMenu={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      showMenu(handle, event.currentTarget, event.clientX, event.clientY);
                    }} onKeyDown={event => {
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        event.stopPropagation();
                        const { left, bottom } = event.currentTarget.getBoundingClientRect();
                        showMenu(handle, event.currentTarget, left, bottom);
                      }
                    }}>
                    <strong>{handle.label}</strong>
                    <span className="gyld-handle-graph-mode">{mode}</span>
                    {active && <span className="gyld-handle-graph-active" aria-hidden="true">Active</span>}
                    {parent && <span className="gyld-handle-graph-parent" title={`Parent: ${parent.label}`}>
                      Parent: {parent.label}
                    </span>}
                  </button>
                </li>;
              })}
            </ul>
          </div>
          {openMenu && <GraphMenu id={menuId} target={openMenu} onClose={() => setMenu(undefined)} actions={[
            { label: 'Open', run: openNode },
            ...(writable && layout.positions.get(openMenu.id)?.handle.mode !== 'ancestor'
              ? [{ label: 'Create child handle', run: (id: string) => openNode(id, true) }] : []),
          ]} />}
        </section>
      )}
    </View>
  );
}

registerView(TOOL.handleExplorer, 'Handle Explorer', 'navigation', HandleExplorer);
