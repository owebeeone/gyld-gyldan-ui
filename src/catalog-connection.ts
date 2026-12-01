import { defineGrip, grok, main } from '@grythjs/plugin-api';
import { DESKTOP_CURRENT } from '@grythjs/desktop';
import { createAtomValueTap } from '@owebeeone/grip-react';
import { GyldCommandError, type GyldRequest, type GyldSelection } from './live-stream';
import { viewerSessionLink } from './viewer-session';
import type { DirectCatalogSession } from './direct-catalog';

interface Mount {
  mountId: string;
  label: string;
  roles: Array<{ id: string; label: string }>;
  workspaceWatch?: boolean;
  conceptsWatch?: boolean;
  historySubscriptions?: boolean;
}
export interface Catalog {
  key: string;
  desktopId?: number;
  snapshotScope?: string;
  mount: Readonly<Mount>;
  handle: string | null;
  invoke<T>(request: GyldRequest, signal?: AbortSignal): Promise<T>;
  watch(view: 'workspace' | 'concepts', signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
  watchHistory?(recordId: string, signal: AbortSignal): AsyncIterable<Record<string, unknown>>;
}

/**
 * Send one command, retrying briefly while the supplier is busy with another command.
 * A busy reply means the command did not run, so a write with a request ID can retry too.
 */
export async function invokeWhenFree<T>(catalog: Catalog, request: GyldRequest, signal?: AbortSignal): Promise<T> {
  for (const delay of [150, 350, 850, 1600, undefined]) {
    try {
      return await catalog.invoke<T>(request, signal);
    } catch (error) {
      if (!(error instanceof GyldCommandError) || error.code !== 'busy' || delay === undefined) throw error;
      await new Promise<void>(resolve => setTimeout(resolve, delay));
      signal?.throwIfAborted();
    }
  }
  throw new Error('Gyldan is busy.');
}

export interface DirectCatalogConnection {
  catalog: DirectCatalogSession;
  ended: AbortSignal;
  close(): void;
}
export type OpenDirectCatalog = (session: string, signal: AbortSignal) => Promise<DirectCatalogConnection>;
export const CATALOG = defineGrip<Catalog | undefined>('Gyld.Catalog');
export const CATALOG_HANDLE_SCOPE = defineGrip<string | undefined>('Gyld.Catalog.HandleScope');
export const CONNECTION_STATUS = defineGrip<Readonly<{
  status: 'checking' | 'offline' | 'ready';
  mount?: Readonly<Mount>;
  selecting?: boolean;
  notice?: string;
  sessionLink?: string;
  error?: string;
}>>('Gyld.Connection.Status', { status: 'checking' });
export const REFRESH_CONNECTION = defineGrip<() => void>('Gyld.Connection.Refresh');
export const SELECT_HANDLE = defineGrip<(id: string | null) => Promise<void>>('Gyld.Connection.SelectHandle');
export const COPY_SESSION_LINK = defineGrip<() => void>('Gyld.Connection.CopySessionLink');

export function connectionTaps(session: string, openDirect: OpenDirectCatalog) {
  const catalog = createAtomValueTap(CATALOG);
  const handleScope = createAtomValueTap(CATALOG_HANDLE_SCOPE);
  const view = createAtomValueTap(CONNECTION_STATUS, { initial: { status: 'checking' } });
  const desktop = grok.query(DESKTOP_CURRENT, main);
  let mount: Mount | undefined;
  let selection: GyldSelection | undefined;
  let direct: DirectCatalogConnection | undefined;
  let desktopId = 1;
  let moving = false;
  let authorityGeneration = 0;
  let probe = new AbortController();
  let guard = new AbortController();
  let selectionWatch = new AbortController();

  function forgetScope() {
    guard.abort();
    guard = new AbortController();
    selection = undefined;
    catalog.set(undefined);
    handleScope.set(undefined);
  }

  function publish(next: GyldSelection) {
    if (!mount || !direct || (selection && next.revision <= selection.revision)) return;
    const destination = mount;
    const link = direct;
    forgetScope();
    selection = next;
    const authority = guard.signal;
    const activeDesktop = desktopId;
    const handle = next.handleId;
    handleScope.set(JSON.stringify([destination.mountId, handle]));
    catalog.set(Object.freeze({
      key: JSON.stringify([authorityGeneration, destination.mountId, activeDesktop, next.revision, handle]),
      desktopId: activeDesktop,
      snapshotScope: JSON.stringify(['direct', destination.mountId, activeDesktop, handle]),
      mount: destination,
      handle,
      async invoke<T>(request: GyldRequest, signal?: AbortSignal) {
        if (moving && request.request_id) throw new GyldCommandError('busy', 'Wait for the handle switch before saving.');
        const combined = signal ? AbortSignal.any([authority, signal]) : authority;
        combined.throwIfAborted();
        try {
          const command = { ...request, handle_id: handle ?? undefined };
          const result = await link.catalog.invoke<T>(activeDesktop, next.revision, command, combined);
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
        const combined = AbortSignal.any([authority, signal]);
        yield* link.catalog.watch(kind, activeDesktop, next.revision, combined);
        throw new Error(`The ${kind} stream closed.`);
      },
      watchHistory: destination.historySubscriptions ? async function* (recordId: string, signal: AbortSignal) {
        const combined = AbortSignal.any([authority, signal]);
        for await (const page of link.catalog.watchHistory(activeDesktop, next.revision, recordId, combined)) {
          combined.throwIfAborted();
          yield page;
        }
      } : undefined,
    }));
  }

  async function syncSelection(signal = probe.signal) {
    if (!mount || !direct || moving) return;
    const id = desktopId;
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const next = await direct.catalog.selection(id, lifetime);
    if (id === desktopId && !signal.aborted) publish(next);
  }

  function observeSelection() {
    selectionWatch.abort();
    selectionWatch = new AbortController();
    const link = direct;
    if (!link) return;
    const id = desktopId;
    const lifetime = AbortSignal.any([selectionWatch.signal, link.ended, probe.signal]);
    void (async () => {
      while (!lifetime.aborted) {
        try {
          if (!selection) await syncSelection(lifetime);
          if (selection) {
            for await (const next of link.catalog.watchSelection(id, selection.revision, lifetime)) {
              if (!lifetime.aborted) publish(next);
            }
          }
        } catch {
          if (lifetime.aborted) return;
          await syncSelection(lifetime).catch(() => {});
        }
        if (!lifetime.aborted) await new Promise(resolve => setTimeout(resolve, 250));
      }
    })();
  }

  async function refresh() {
    authorityGeneration++;
    moving = false;
    probe.abort();
    probe = new AbortController();
    const signal = probe.signal;
    forgetScope();
    direct?.close();
    direct = undefined;
    mount = undefined;
    view.set({ status: 'checking' });
    try {
      const link = await openDirect(session, signal);
      if (signal.aborted) { link.close(); return; }
      direct = link;
      const lifetime = AbortSignal.any([link.ended, signal, AbortSignal.timeout(8000)]);
      const config = await link.catalog.mount(desktopId, lifetime);
      lifetime.throwIfAborted();
      mount = Object.freeze(config);
      await syncSelection(lifetime);
      lifetime.throwIfAborted();
      link.ended.addEventListener('abort', () => {
        if (signal.aborted) return;
        probe.abort();
        moving = false;
        forgetScope();
        mount = undefined;
        view.set({ status: 'offline', error: 'The Glade connection closed.' });
      }, { once: true });
      observeSelection();
      view.set({ status: 'ready', mount });
    } catch (error) {
      if (!signal.aborted) {
        forgetScope();
        mount = undefined;
        direct?.close();
        direct = undefined;
        view.set({ status: 'offline', error: String(error) });
      }
    }
  }

  const changeHandle = async (handle: string | null) => {
    if (!mount || !direct || !selection || moving || handle === selection.handleId) return;
    const id = desktopId;
    const connection = probe.signal;
    moving = true;
    view.set({ status: 'ready', mount, selecting: true });
    try {
      const next = await direct.catalog.selectHandle(id, selection.revision, handle, connection);
      if (id === desktopId && !connection.aborted) {
        publish(next);
        view.set({ status: 'ready', mount });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (mount && id === desktopId && !connection.aborted) {
        view.set({ status: 'ready', mount, error: message });
      }
      throw error;
    } finally {
      if (id === desktopId && !connection.aborted) {
        moving = false;
        void syncSelection().catch(() => {});
      }
    }
  };
  for (const tap of [
    catalog, view, handleScope,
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
    selectionWatch.abort();
    forgetScope();
    observeSelection();
  });
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    probe.abort();
    guard.abort();
    selectionWatch.abort();
    direct?.close();
  });
  void refresh();
}
