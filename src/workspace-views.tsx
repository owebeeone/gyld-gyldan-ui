import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useGyldConnection, type GyldRequest } from './live-connection';
import type { WorkspaceView } from './live-stream';
import { WorkspaceReadCache } from './read-cache';
import { RecordHandles, type RecordPresence } from './record-handles';
import type { RequirementPriorityDefinition } from './requirement-priority';
import { Badge, Empty } from './ui';

export interface WorkspaceSummary {
  project: { id: string; title: string | null; purpose: string | null; scope: string | null };
  handle: { id: string; label: string };
  read_only: boolean;
  requirement_priority?: RequirementPriorityDefinition;
}

export interface WorkspaceItem extends RecordPresence {
  id: string;
  title: string | null;
  description?: string | null;
  status?: string | null;
  kind?: string | null;
  concept?: string | null;
  task_id?: string | null;
  document_id?: string | null;
  folder_id?: string | null;
  parent_ids?: string[];
  references?: { property: string; target_id: string }[];
}

export interface WorkspacePage {
  items: WorkspaceItem[];
  next_after: string | null;
  folder_title?: string | null;
}

interface RequestState<T> {
  key?: string;
  cache?: WorkspaceReadCache;
  data?: T;
  busy: boolean;
  error?: string;
}

const ReadCache = createContext<WorkspaceReadCache | null>(null);

export function useWorkspaceRead<T>(
  queryKey: string | undefined,
  request: (signal: AbortSignal, after?: string) => Promise<T>,
  append?: (previous: T, next: T) => T,
) {
  const { cacheRevision, viewerSessionId } = useGyldConnection();
  const key = queryKey && cacheRevision !== undefined ? `${viewerSessionId}:${cacheRevision}:${queryKey}` : undefined;
  const cache = useContext(ReadCache);
  if (!cache) {
    throw new Error('Workspace read cache provider is missing.');
  }
  const [state, setState] = useState<RequestState<T>>({ busy: false });
  const active = useRef<AbortController | null>(null);
  const lastPage = useRef<{ key: string; cache: WorkspaceReadCache; data: T } | null>(null);

  const load = useCallback(async (after?: string) => {
    if (!key) {
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const previous = lastPage.current;
    const retained = previous?.key === key && previous.cache === cache ? previous.data : cache.get<T>(key);
    setState({ key, cache, data: retained, busy: true });
    if (retained === undefined) {
      void cache.restore<T>(key).then(data => {
        if (data !== undefined && active.current === controller && !controller.signal.aborted) {
          setState({ key, cache, data, busy: true });
        }
      });
    }
    try {
      const next = await request(controller.signal, after);
      if (!controller.signal.aborted) {
        const data = after && append && retained !== undefined ? append(retained, next) : next;
        lastPage.current = { key, cache, data };
        cache.save(key, data);
        setState({ key, cache, data, busy: false });
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setState(previous => ({
          key, cache, busy: false,
          data: previous.key === key && previous.cache === cache ? previous.data : undefined,
          error: cause instanceof Error ? cause.message : 'Could not read from Gyldan.',
        }));
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
      }
    }
  }, [append, cache, key, request]);

  useEffect(() => {
    void load();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [load]);

  const current: RequestState<T> = state.key === key && state.cache === cache ? state : { busy: key !== undefined };
  return { ...current, data: current.data ?? (key ? cache.get<T>(key) : undefined), load };
}

interface WorkspaceMetadata {
  metadata?: WorkspaceSummary;
  busy: boolean;
  error?: string;
  refresh: () => void;
}

const Metadata = createContext<WorkspaceMetadata | null>(null);

function ReadWorkspaceMetadata({ children }: { children: ReactNode }) {
  const { invoke, mount } = useGyldConnection();
  const request = useCallback((signal: AbortSignal) =>
    invoke<WorkspaceSummary>({ v: 1, op: 'workspace.get', args: {} }, signal), [invoke]);
  const { data, busy, error, load } = useWorkspaceRead(mount && `${mount.mountId}:workspace.get`, request);
  return <Metadata.Provider value={{ metadata: data, busy, error, refresh: load }}>{children}</Metadata.Provider>;
}

export function WorkspaceMetadataProvider({ children }: { children: ReactNode }) {
  const { cacheAuthority } = useGyldConnection();
  const cache = useMemo(() => new WorkspaceReadCache(), [cacheAuthority]);
  return <ReadCache.Provider value={cache}>
    <ReadWorkspaceMetadata>{children}</ReadWorkspaceMetadata>
  </ReadCache.Provider>;
}

export function useWorkspaceMetadata() {
  const value = useContext(Metadata);
  if (!value) {
    throw new Error('Workspace metadata provider is missing.');
  }
  return value;
}

function appendPage(previous: WorkspacePage, next: WorkspacePage): WorkspacePage {
  return { ...next, items: [...previous.items, ...next.items] };
}

export function useWorkspaceList(view: WorkspaceView, folderId?: string, enabled = true) {
  const { invoke, mount } = useGyldConnection();
  const request = useCallback((signal: AbortSignal, after?: string) => {
    const args: GyldRequest['args'] = { view };
    if (after) {
      args.after = after;
    }
    if (folderId) {
      args.folder_id = folderId;
    }
    return invoke<WorkspacePage>({ v: 1, op: 'workspace.list', args }, signal);
  }, [folderId, invoke, view]);
  const key = enabled && mount ? `${mount.mountId}:workspace.list:${view}:${folderId ?? ''}` : undefined;
  const { data, busy, error, load } = useWorkspaceRead(key, request, appendPage);
  const cursor = data?.next_after;
  return {
    items: data?.items,
    folderTitle: data?.folder_title,
    busy,
    error,
    refresh: load,
    loadMore: cursor ? () => void load(cursor) : undefined,
  };
}

export function WorkspaceList({ result, empty, renderTitle, renderActions }: {
  result: Omit<ReturnType<typeof useWorkspaceList>, 'refresh'> & { refresh: () => void };
  empty: string;
  renderTitle?: (item: WorkspaceItem) => ReactNode;
  renderActions?: (item: WorkspaceItem) => ReactNode;
}) {
  const { items, busy, error, refresh, loadMore } = result;
  return (
    <section className="gyld-section gyld-record-load-error" aria-busy={busy}>
      <div className="gyld-actions">
        <button type="button" onClick={() => void refresh()} disabled={busy}>Refresh</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && !items && <p role="status">Loading from Gyldan…</p>}
      {items?.length === 0 && <Empty>{empty}</Empty>}
      {!!items?.length && (
        <ul className="gyld-list">
          {items.map(item => (
            <li className="gyld-row" key={item.id}>
              <div className="gyld-row-main">
                {renderTitle ? renderTitle(item) : <strong>{item.title || 'Untitled'}</strong>}
                <RecordHandles record={item} />
                {item.description && <p className="gyld-meta">{item.description}</p>}
                {renderActions?.(item)}
              </div>
              {item.kind && <span className="gyld-meta">{item.kind}</span>}
              {item.status && <Badge status={item.status} />}
            </li>
          ))}
        </ul>
      )}
      {loadMore && <div className="gyld-actions">
        <button type="button" onClick={loadMore} disabled={busy}>Load more</button>
      </div>}
    </section>
  );
}
