import { DESKTOP_CURRENT } from '@grythjs/desktop';
import { useGrip } from '@owebeeone/grip-react';
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode,
} from 'react';
import { GyldCommandError, GyldStream, selectionReply, type GyldRequest, type GyldSelection } from './live-stream';
import { readConceptWatch, type WatchConcepts } from './concept-watch';
import { VIEWER_SESSION_HEADER } from './viewer-session';

export { GyldCommandError, type GyldRequest } from './live-stream';

export const LIVE_HANDLE_ID = 'gyld-live';
const TOKEN_KEY = 'gyld.viewer.access-token';
const busyRetryDelays = [120, 300, 650];
const readBusyRetryDelays = [...busyRetryDelays, 1000, 1600, 2500];
const selectionPollInterval = 1000;

export type GyldMount = {
  mountId: string;
  label: string;
  roles: { id: string; label: string }[];
  conceptsWatch?: boolean;
};

type Unready = { status: 'checking' | 'unconfigured' | 'locked' | 'offline'; mount?: undefined };
type Ready = { status: 'ready'; mount: GyldMount; requiresToken: boolean };
type Configuration = Unready | Ready;
type Authority = { mountId: string; token: string | null; cacheAuthority: object };
type State = Unready | (Ready & { authority: Authority });
type ActiveScope = {
  authority: Authority;
  desktopId: number;
  selection: GyldSelection;
  guard: AbortController;
  verified: boolean;
};

type Connection = Configuration & {
  connect: (token: string) => Promise<void>;
  disconnect: () => void;
  refresh: () => Promise<void>;
  invoke: <T>(request: GyldRequest, signal?: AbortSignal) => Promise<T>;
  watchConcepts?: WatchConcepts;
  activeHandleId: string | null;
  cacheAuthority?: object;
  cacheRevision?: number;
  desktopVisible: boolean;
  selectingHandle: boolean;
  selectHandle: (handleId: string | null) => Promise<void>;
  viewerSessionId: string;
};

const GyldConnection = createContext<Connection | undefined>(undefined);

function savedToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function rememberToken(token: string | null) {
  try {
    if (token === null) {
      sessionStorage.removeItem(TOKEN_KEY);
    } else {
      sessionStorage.setItem(TOKEN_KEY, token);
    }
  } catch {
    // The active connection also works when browser storage is disabled.
  }
}

async function configuration(token: string | null, signal?: AbortSignal): Promise<Configuration> {
  const response = await fetch('/api/gyld/config', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    cache: 'no-store',
    signal,
  });
  if (response.status === 404 || (response.ok && !response.headers.get('content-type')?.includes('application/json'))) {
    return { status: 'unconfigured' };
  }
  if (!response.ok) {
    throw new GyldCommandError('unavailable', 'The Gyldan gateway is unavailable.');
  }
  const config = await response.json();
  if (config.available === false) {
    return { status: 'unconfigured' };
  }
  if (config.available === true && config.authorized === false) {
    return { status: 'locked' };
  }
  const requiresToken = config.requiresToken !== false;
  if (config.available === true && config.authorized === true && (!requiresToken || token !== null)
      && typeof config.mountId === 'string' && typeof config.label === 'string'
      && Array.isArray(config.roles) && config.roles.every((role: unknown) => (
        !!role && typeof role === 'object' && 'id' in role && 'label' in role
        && typeof role.id === 'string' && typeof role.label === 'string'
      ))) {
    return {
      status: 'ready',
      mount: { mountId: config.mountId, label: config.label, roles: config.roles, conceptsWatch: config.conceptsWatch === true },
      requiresToken,
    };
  }
  throw new GyldCommandError('unavailable', 'The Gyldan gateway returned an invalid configuration.');
}

async function sharedSelection(token: string | null, viewerSessionId: string, desktopId: number, signal?: AbortSignal) {
  try {
    return await selectionReply(await fetch(`/api/gyld/selection?desktopId=${desktopId}`, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), [VIEWER_SESSION_HEADER]: viewerSessionId },
      cache: 'no-store',
      signal,
    }));
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof GyldCommandError) {
      throw cause;
    }
    throw new GyldCommandError('unavailable', 'Could not verify the desktop’s active handle.');
  }
}

function sameSelection(previous: GyldSelection, next: GyldSelection) {
  return previous.handleId === next.handleId && previous.revision === next.revision;
}

function selectionChanged() {
  return new GyldCommandError('selection_changed', 'The active handle changed. Review the current handle and try again.');
}

function desktopScope(authority: Authority, desktopId: number, selection: GyldSelection, verified: boolean): ActiveScope {
  return { authority, desktopId, selection, guard: new AbortController(), verified };
}

async function retryBusy<T>(signal: AbortSignal, submit: () => Promise<T>, delays = busyRetryDelays): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await submit();
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !(error instanceof GyldCommandError) || error.code !== 'busy') {
        throw error;
      }
      const stagger = Math.floor(Math.random() * 80);
      await new Promise(resolve => window.setTimeout(resolve, delay + stagger));
    }
  }
}

export function GyldConnectionProvider({ children, viewerSessionId }: { children: ReactNode; viewerSessionId: string }) {
  const desktopId = useGrip(DESKTOP_CURRENT) ?? 1;
  const activeDesktop = useRef(desktopId);
  const authority = useRef<Authority | null>(null);
  const knownSelections = useRef(new Map<number, GyldSelection>());
  const active = useRef<ActiveScope | null>(null);
  const stream = useRef<GyldStream | null>(null);
  const probe = useRef<AbortController | null>(null);
  const switching = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>({ status: 'checking' });
  const [loadedScope, setScope] = useState<ActiveScope | null>(null);
  const [failedDesktop, setFailedDesktop] = useState<number>();
  const [selectingHandle, setSelectingHandle] = useState(false);
  const authorized = state.status === 'ready' ? state.authority : null;
  const scope = loadedScope?.authority === authorized && loadedScope.desktopId === desktopId ? loadedScope : null;

  const retireScope = useCallback(() => {
    active.current?.guard.abort(selectionChanged());
    active.current = null;
    setScope(null);
    switching.current?.abort();
    switching.current = null;
    setSelectingHandle(false);
    setFailedDesktop(undefined);
  }, []);

  const resetStream = useCallback(() => {
    retireScope();
    knownSelections.current.clear();
    stream.current?.close();
    stream.current = null;
  }, [retireScope]);

  useLayoutEffect(() => {
    if (activeDesktop.current !== desktopId) {
      activeDesktop.current = desktopId;
      retireScope();
      const auth = authority.current;
      const selection = knownSelections.current.get(desktopId);
      if (auth && selection) {
        // Hydrate before the browser paints, then confirm the revision in the
        // normal selection read. Every command still carries that revision.
        const next = desktopScope(auth, desktopId, selection, false);
        active.current = next;
        setScope(next);
      }
    }
  }, [desktopId, retireScope]);

  const leave = useCallback((next: Unready) => {
    resetStream();
    authority.current = null;
    if (next.status !== 'offline') {
      rememberToken(null);
    }
    setState(next);
  }, [resetStream]);

  const update = useCallback((next: Configuration, token: string | null) => {
    if (next.status !== 'ready') {
      leave(next);
      return;
    }
    const mountId = next.mount.mountId;
    const accessToken = next.requiresToken ? token : null;
    let current = authority.current;
    if (current?.mountId !== mountId || current.token !== accessToken) {
      resetStream();
      current = { mountId, token: accessToken, cacheAuthority: {} };
      authority.current = current;
    }
    rememberToken(accessToken);
    setState({ ...next, authority: current });
  }, [leave, resetStream]);

  const beginProbe = useCallback(() => {
    probe.current?.abort();
    const controller = new AbortController();
    probe.current = controller;
    return controller.signal;
  }, []);

  const refresh = useCallback(async () => {
    const signal = beginProbe();
    const token = authority.current?.token ?? savedToken();
    try {
      let next = await configuration(null, signal);
      if (next.status === 'locked' && token && !signal.aborted) {
        next = await configuration(token, signal);
      }
      if (!signal.aborted) {
        update(next, token);
      }
    } catch {
      if (!signal.aborted) {
        leave({ status: 'offline' });
      }
    }
  }, [beginProbe, leave, update]);

  useEffect(() => {
    void refresh();
    return () => {
      probe.current?.abort();
      switching.current?.abort();
      active.current?.guard.abort(selectionChanged());
      stream.current?.close();
    };
  }, [refresh]);

  const connect = useCallback(async (token: string) => {
    const signal = beginProbe();
    try {
      const next = await configuration(token, signal);
      if (!signal.aborted) {
        update(next, token);
        if (next.status === 'locked') {
          throw new GyldCommandError('unauthorized', 'The access token was rejected.');
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    }
  }, [beginProbe, update]);

  const disconnect = useCallback(() => {
    probe.current?.abort();
    leave({ status: 'locked' });
  }, [leave]);

  const applySelection = useCallback((current: ActiveScope | null, auth: Authority, id: number, selection: GyldSelection) => {
    if (authority.current !== auth || activeDesktop.current !== id || active.current !== current) {
      return;
    }
    knownSelections.current.set(id, selection);
    if (current && sameSelection(current.selection, selection)) {
      current.verified = true;
      return;
    }
    const next = desktopScope(auth, id, selection, true);
    current?.guard.abort(selectionChanged());
    active.current = next;
    setScope(next);
  }, []);

  useEffect(() => {
    if (state.status !== 'ready') {
      return;
    }
    const auth = state.authority;
    const id = desktopId;
    const controller = new AbortController();
    const current = active.current;
    setFailedDesktop(undefined);
    void sharedSelection(auth.token, viewerSessionId, id, controller.signal).then(selection => {
      if (!controller.signal.aborted) {
        applySelection(current, auth, id, selection);
      }
    }).catch(() => {
      if (!controller.signal.aborted && activeDesktop.current === id && authority.current === auth) {
        setFailedDesktop(id);
      }
    });
    return () => controller.abort();
  }, [applySelection, desktopId, state, viewerSessionId]);

  const syncSelection = useCallback(async (current: ActiveScope, signal?: AbortSignal) => {
    const selection = await sharedSelection(current.authority.token, viewerSessionId, current.desktopId, signal);
    if (!signal?.aborted) {
      applySelection(current, current.authority, current.desktopId, selection);
    }
  }, [applySelection, viewerSessionId]);

  const verifyWriteScope = useCallback(async (current: ActiveScope, signal: AbortSignal) => {
    if (!current.verified) {
      await syncSelection(current, signal);
      signal.throwIfAborted();
      if (active.current !== current || !current.verified) {
        throw selectionChanged();
      }
    }
  }, [syncSelection]);

  useEffect(() => {
    if (!scope) {
      return;
    }
    const controller = new AbortController();
    let polling = false;
    async function poll(current: ActiveScope) {
      if (polling || controller.signal.aborted || active.current !== current) {
        return;
      }
      polling = true;
      try {
        await syncSelection(current, controller.signal);
      } catch {
        // A command with a stale selection is rejected by the gateway. Keep polling.
      } finally {
        polling = false;
      }
    }
    const interval = window.setInterval(() => { void poll(scope); }, selectionPollInterval);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [scope, syncSelection]);

  const getStream = useCallback((current: ActiveScope) => {
    if (stream.current === null || stream.current.closed) {
      stream.current = new GyldStream(current.authority.token, viewerSessionId);
    }
    return stream.current;
  }, [viewerSessionId]);

  const selectHandle = useCallback(async (handleId: string | null) => {
    if (!scope || active.current !== scope) {
      throw selectionChanged();
    }
    if (scope.selection.handleId === handleId) {
      return;
    }
    if (switching.current) {
      throw new GyldCommandError('busy', 'A handle switch is already in progress.');
    }
    const controller = new AbortController();
    switching.current = controller;
    setSelectingHandle(true);
    try {
      await verifyWriteScope(scope, controller.signal);
      const next = await retryBusy(controller.signal, () =>
        getStream(scope).selectHandle(handleId, scope.desktopId, scope.selection.revision, controller.signal));
      controller.signal.throwIfAborted();
      const current = active.current;
      if (current && current.authority === scope.authority && current.desktopId === scope.desktopId
          && next.revision >= current.selection.revision) {
        applySelection(current, scope.authority, scope.desktopId, next);
      }
    } catch (error) {
      if (error instanceof GyldCommandError && error.code === 'selection_changed' && active.current === scope) {
        await syncSelection(scope, controller.signal).catch(() => {});
      }
      throw error;
    } finally {
      if (switching.current === controller) {
        switching.current = null;
        setSelectingHandle(false);
      }
    }
  }, [applySelection, getStream, scope, syncSelection, verifyWriteScope]);

  const invoke = useCallback(async <T,>(request: GyldRequest, signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted();
    if (scope === null) {
      throw new GyldCommandError('unavailable', 'The desktop’s active handle is unavailable.');
    }
    if (switching.current && request.request_id !== undefined) {
      throw new GyldCommandError('busy', 'Wait for the handle switch to finish before saving.');
    }
    const target = { ...request, handle_id: scope.selection.handleId ?? undefined };
    const guard = signal ? AbortSignal.any([signal, scope.guard.signal]) : scope.guard.signal;
    try {
      if (request.request_id !== undefined) {
        await verifyWriteScope(scope, guard);
      }
      const delays = request.request_id === undefined ? readBusyRetryDelays : busyRetryDelays;
      const result = await retryBusy(guard, () =>
        getStream(scope).invoke<T>(target, scope.desktopId, scope.selection.revision, guard), delays);
      if (active.current !== scope) {
        if (request.request_id !== undefined) {
          throw new GyldCommandError('outcome_unknown', 'Check the save status on the handle where it was submitted.');
        }
        throw selectionChanged();
      }
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof GyldCommandError && active.current === scope) {
        if (error.code === 'unauthorized') {
          if (scope.authority.token === null) {
            await refresh();
          } else {
            disconnect();
          }
        } else if (error.code === 'selection_changed') {
          await syncSelection(scope, signal).catch(() => {});
        }
      }
      throw error;
    }
  }, [disconnect, getStream, refresh, scope, syncSelection, verifyWriteScope]);

  const watchConcepts = useCallback<WatchConcepts>(async (consume, signal) => {
    if (scope === null || active.current !== scope) throw selectionChanged();
    const guard = AbortSignal.any([signal, scope.guard.signal]);
    const { authority, desktopId: watchDesktop, selection } = scope;
    const query = new URLSearchParams({ desktopId: String(watchDesktop), selectionRevision: String(selection.revision) });
    try {
      const response = await fetch(`/api/gyld/concepts/stream?${query}`, {
        headers: { ...(authority.token ? { Authorization: `Bearer ${authority.token}` } : {}),
          [VIEWER_SESSION_HEADER]: viewerSessionId },
        cache: 'no-store', signal: guard,
      });
      await readConceptWatch(response, selection.revision, frame => {
        guard.throwIfAborted();
        if (active.current !== scope) throw selectionChanged();
        consume(frame);
      });
    } catch (error) {
      if (error instanceof GyldCommandError && active.current === scope && !guard.aborted) {
        if (error.code === 'selection_changed') await syncSelection(scope, signal).catch(() => {});
        if (error.code === 'unauthorized') {
          if (authority.token === null) await refresh();
          else disconnect();
        }
      }
      throw error;
    }
  }, [disconnect, refresh, scope, syncSelection, viewerSessionId]);

  const desktopVisible = state.status === 'ready';
  const activeHandleId = scope?.selection.handleId ?? null;
  let connection: Configuration;
  if (state.status === 'ready') {
    if (scope) {
      // Desktop 1 on the configured handle keeps its existing pending-receipt namespace.
      const desktopKey = desktopId === 1 ? state.mount.mountId : `${state.mount.mountId}:desktop-${desktopId}`;
      const mountId = activeHandleId === null ? desktopKey : `${desktopKey}:${activeHandleId}`;
      connection = { status: 'ready', mount: { ...state.mount, mountId }, requiresToken: state.requiresToken };
    } else {
      connection = { status: failedDesktop === desktopId ? 'offline' : 'checking' };
    }
  } else {
    connection = state;
  }
  return <GyldConnection.Provider value={{
    ...connection, connect, disconnect, refresh, invoke, activeHandleId, cacheAuthority: authorized?.cacheAuthority,
    watchConcepts: connection.mount?.conceptsWatch ? watchConcepts : undefined,
    cacheRevision: scope?.selection.revision, desktopVisible, selectHandle, selectingHandle, viewerSessionId,
  }}>
    {children}
  </GyldConnection.Provider>;
}

export function useGyldConnection() {
  const connection = useContext(GyldConnection);
  if (!connection) {
    throw new Error('GyldConnectionProvider is required.');
  }
  return connection;
}
