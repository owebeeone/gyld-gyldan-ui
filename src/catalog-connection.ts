import { defineGrip, grok, main } from '@grythjs/plugin-api';
import { DESKTOP_CURRENT } from '@grythjs/desktop';
import { createAtomValueTap } from '@owebeeone/grip-react';
import { GyldCommandError, GyldStream, selectionReply, type GyldRequest, type GyldSelection } from './live-stream';
import { VIEWER_SESSION_HEADER, viewerSessionLink } from './viewer-session';
import { frames } from './ndjson';

interface Mount {
  mountId: string;
  label: string;
  roles: Array<{ id: string; label: string }>;
  workspaceWatch?: boolean;
  requiresToken?: boolean;
  conceptsWatch?: boolean;
}
export interface Catalog {
  key: string;
  snapshotScope?: string;
  mount: Readonly<Mount>;
  handle: string | null;
  invoke<T>(request: GyldRequest, signal?: AbortSignal): Promise<T>;
  watch(view: 'workspace' | 'concepts', signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
}
export const CATALOG = defineGrip<Catalog | undefined>('Gyld.Catalog');
export const CATALOG_HANDLE_SCOPE = defineGrip<string | undefined>('Gyld.Catalog.HandleScope');
export const CONNECTION_STATUS = defineGrip<Readonly<{
  status: 'checking' | 'locked' | 'unconfigured' | 'offline' | 'ready';
  mount?: Readonly<Mount>;
  selecting?: boolean;
  requiresToken?: boolean;
  notice?: string;
  sessionLink?: string;
  error?: string;
}>>('Gyld.Connection.Status', { status: 'checking' });
export const CONNECT = defineGrip<(access: string) => void>('Gyld.Connection.Connect');
export const DISCONNECT = defineGrip<() => void>('Gyld.Connection.Disconnect');
export const REFRESH_CONNECTION = defineGrip<() => void>('Gyld.Connection.Refresh');
export const SELECT_HANDLE = defineGrip<(id: string | null) => Promise<void>>('Gyld.Connection.SelectHandle');
export const COPY_SESSION_LINK = defineGrip<() => void>('Gyld.Connection.CopySessionLink');

export function connectionTaps(session: string, pageId: string) {
  const catalog = createAtomValueTap(CATALOG);
  const handleScope = createAtomValueTap(CATALOG_HANDLE_SCOPE);
  const view = createAtomValueTap(CONNECTION_STATUS, { initial: { status: 'checking' } });
  const desktop = grok.query(DESKTOP_CURRENT, main);
  const tokenKey = 'gyld.viewer.access-token';
  let token: string | null;
  try { token = sessionStorage.getItem(tokenKey); } catch { token = null; }
  let mount: Mount | undefined;
  let selection: GyldSelection | undefined;
  let port: GyldStream | undefined;
  let desktopId = 1;
  let moving = false;
  let authorityGeneration = 0;
  let snapshotAuthority: string | undefined;
  let probe = new AbortController();
  let guard = new AbortController();

  function headers(access = token) {
    return { ...(access ? { Authorization: `Bearer ${access}` } : {}), [VIEWER_SESSION_HEADER]: session };
  }

  function forgetScope() {
    guard.abort();
    guard = new AbortController();
    selection = undefined;
    catalog.set(undefined);
    handleScope.set(undefined);
  }

  function stream() {
    if (!port || port.closed) port = new GyldStream(token, session);
    return port;
  }

  function publish(next: GyldSelection) {
    if (!mount || (selection && next.revision <= selection.revision)) return;
    const destination = mount;
    forgetScope();
    selection = next;
    const authority = guard.signal;
    const activeDesktop = desktopId;
    const access = token;
    const handle = next.handleId;
    handleScope.set(JSON.stringify([destination.mountId, handle]));
    catalog.set(Object.freeze({
      key: JSON.stringify([authorityGeneration, destination.mountId, activeDesktop, next.revision, handle]),
      snapshotScope: snapshotAuthority === undefined ? undefined
        : JSON.stringify([snapshotAuthority, destination.mountId, activeDesktop, handle]),
      mount: destination,
      handle,
      async invoke<T>(request: GyldRequest, signal?: AbortSignal) {
        if (moving && request.request_id) throw new GyldCommandError('busy', 'Wait for the handle switch before saving.');
        const combined = signal ? AbortSignal.any([authority, signal]) : authority;
        combined.throwIfAborted();
        try {
          const result = await stream().invoke<T>(
            { ...request, handle_id: handle ?? undefined }, activeDesktop, next.revision, combined,
          );
          if (authority.aborted && request.request_id) {
            throw new GyldCommandError('outcome_unknown', 'Check the save on its original handle.');
          }
          combined.throwIfAborted();
          return result;
        } catch (error) {
          if (error instanceof GyldCommandError && !authority.aborted) {
            if (error.code === 'selection_changed') void syncSelection().catch(() => {});
            if (error.code === 'unauthorized') void refresh();
          }
          throw error;
        }
      },
      async *watch(kind: 'workspace' | 'concepts', signal: AbortSignal) {
        const url = `/api/gyld/${kind}/stream?desktopId=${activeDesktop}&selectionRevision=${next.revision}`;
        const combined = AbortSignal.any([authority, signal]);
        const response = await fetch(url, { headers: headers(access), cache: 'no-store', signal: combined });
        if (!response.ok || !response.body) throw new Error(`The ${kind} stream is unavailable.`);
        for await (const line of frames(response.body, 2 * 1024 * 1024 + 4096)) {
          combined.throwIfAborted();
          const update = JSON.parse(line);
          if (update.selectionRevision !== next.revision || update.type === 'error') {
            throw new Error(update.message ?? 'The live destination changed.');
          }
          yield update;
        }
        throw new Error(`The ${kind} stream closed.`);
      },
    }));
  }

  async function syncSelection(signal = probe.signal) {
    if (!mount || moving) return;
    const id = desktopId;
    const next = await selectionReply(await fetch(`/api/gyld/selection?desktopId=${id}`, {
      headers: headers(), cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    }));
    if (id === desktopId && !signal.aborted) publish(next);
  }

  async function refresh() {
    authorityGeneration++;
    probe.abort();
    probe = new AbortController();
    const signal = probe.signal;
    forgetScope();
    port?.close();
    port = undefined;
    mount = undefined;
    snapshotAuthority = undefined;
    view.set({ status: 'checking' });
    try {
      const response = await fetch('/api/gyld/config', {
        headers: headers(), cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (signal.aborted) return;
      if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) {
        view.set({ status: 'unconfigured' });
        return;
      }
      if (!response.ok) throw new Error('The Gyldan gateway is unavailable.');
      const cfg = await response.json();
      if (signal.aborted) return;
      if (!cfg.available || !cfg.authorized) {
        view.set({ status: cfg.available ? 'locked' : 'unconfigured' });
        return;
      }
      if (typeof cfg.mountId !== 'string' || typeof cfg.label !== 'string' || !Array.isArray(cfg.roles)) {
        throw new Error('The Gyldan gateway returned an invalid mount.');
      }
      const identity = cfg.requiresToken === false ? 'local' : token === null ? undefined
        : await snapshotCredential(pageId, token).catch(() => undefined);
      if (signal.aborted) return;
      snapshotAuthority = identity;
      mount = Object.freeze(cfg);
      await syncSelection(signal);
      if (!signal.aborted) view.set({ status: 'ready', requiresToken: mount?.requiresToken !== false, mount });
    } catch (error) {
      if (!signal.aborted) view.set({ status: 'offline', error: String(error) });
    }
  }

  const applyToken = (next: string | null) => {
    token = next;
    try {
      if (token === null) sessionStorage.removeItem(tokenKey);
      else sessionStorage.setItem(tokenKey, token);
    } catch { /* The connection still works without session storage. */ }
    void refresh();
  };
  const changeHandle = async (handle: string | null) => {
    if (!mount || !selection || moving || handle === selection.handleId) return;
    moving = true;
    view.set({ status: 'ready', requiresToken: mount?.requiresToken !== false, mount, selecting: true });
    try {
      const next = await stream().selectHandle(handle, desktopId, selection.revision, guard.signal);
      publish(next);
      view.set({ status: 'ready', requiresToken: mount?.requiresToken !== false, mount });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mount) view.set({ status: 'ready', requiresToken: mount?.requiresToken !== false, mount, error: message });
      throw error;
    } finally {
      moving = false;
      void syncSelection().catch(() => {});
    }
  };
  for (const tap of [
    catalog, view, handleScope,
    createAtomValueTap(CONNECT, { initial: access => applyToken(access.trim()) }),
    createAtomValueTap(DISCONNECT, { initial: () => applyToken(null) }),
    createAtomValueTap(REFRESH_CONNECTION, { initial: () => { void refresh(); } }),
    createAtomValueTap(SELECT_HANDLE, { initial: changeHandle }),
    createAtomValueTap(COPY_SESSION_LINK, { initial: () => {
      const link = viewerSessionLink(session);
      void Promise.resolve().then(() => navigator.clipboard.writeText(link)).then(() => {
        const state = view.get();
        if (state) view.set({ ...state, notice: 'Session link copied', sessionLink: undefined });
      }).catch(() => {
        const state = view.get();
        if (state) view.set({ ...state, notice: undefined, sessionLink: link });
      });
    } }),
  ]) grok.registerTap(tap);
  desktopId = desktop.get() ?? 1;
  desktop.subscribe(next => {
    if (next === undefined || next === desktopId) return;
    desktopId = next;
    moving = false;
    forgetScope();
    void syncSelection().catch(() => {});
  });
  const poll = () => { void syncSelection().catch(() => {}); };
  const timer = setInterval(poll, 1000);
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    clearInterval(timer);
    probe.abort();
    guard.abort();
    port?.close();
  });
  void refresh();
}

async function snapshotCredential(pageId: string, token: string) {
  const input = new TextEncoder().encode(JSON.stringify([pageId, token]));
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
