import { defineGrip, grok } from '@grythjs/plugin-api';
import { createAtomValueTap, createAsyncStreamMultiTap, createAsyncValueTap, createFunctionTap, type AsyncRequestState, type AsyncTapController, type DestinationParams } from '@owebeeone/grip-react';
import { CATALOG, invokeWhenFree, type Catalog } from './catalog-connection';
import { CatalogChannelUnavailable } from './catalog-command-error';
import { CATALOG_COMMIT } from './catalog-writes';
import { GyldCommandError, type GyldRequest } from './live-stream';
import { currentSnapshot, openReadSnapshots, type ReadSnapshot } from './catalog-snapshots';

export type ReadPlan = Record<string, {
  request: Omit<GyldRequest, 'v' | 'request_id'>;
  bindingRevision?: string;
  pages?: number | 'all';
  rows?: string;
  when?: { result: string; field: string; value: string | boolean };
  argsFrom?: Record<string, { result: string; field: string }>;
}>;
export type CatalogData = Readonly<Record<string, Record<string, unknown>>>;
export const READ_PLAN = defineGrip<ReadPlan>('Gyld.Catalog.ReadPlan');
export const READ_RESULT = defineGrip<CatalogData | undefined>('Gyld.Catalog.ReadResult');
const READ_PAYLOAD = defineGrip<Readonly<{ key: string; data: CatalogData }>>('Gyld.Catalog.ReadPayload');
const REQUEST_STATUS = defineGrip<AsyncRequestState>('Gyld.Catalog.RequestStatus');
const REQUEST_REFRESH = defineGrip<AsyncTapController>('Gyld.Catalog.RequestRefresh');
type HistoryRead = Readonly<{ key: string } & (
  { page: Record<string, unknown> } | { error: Error; failedAt: number }
)>;
const HISTORY_READ = defineGrip<HistoryRead>('Gyld.Catalog.HistoryRead');
const HISTORY_RESTART = defineGrip<number>('Gyld.Catalog.HistoryRestart', 0);
const SAVED_READS = defineGrip<readonly ReadSnapshot<CatalogData>[]>('Gyld.Catalog.SavedReads', []);
export const READ_STATUS = defineGrip<AsyncRequestState>('Gyld.Catalog.ReadStatus');
export const READ_REFRESH = defineGrip<AsyncTapController>('Gyld.Catalog.Refresh');
export const CHANGED = defineGrip<Readonly<{ scope: string; sequence: number; handles: number; sessions: number }>>('Gyld.Catalog.Changed');

const inspectsSession = (plan: ReadPlan) => Object.values(plan).some(spec => spec.request.op === 'session.inspect');

function historyRead(catalog: Catalog, plan: ReadPlan) {
  if (!catalog.watchHistory) return undefined;
  for (const [name, spec] of Object.entries(plan)) {
    const record = spec.request.args.record_id;
    if (spec.request.op === 'task.history' && typeof record === 'string' && !spec.request.args.after
        && !spec.when && !spec.argsFrom && (spec.pages === undefined || spec.pages === 1)
        && !Object.values(plan).some(other => other.when?.result === name
          || Object.values(other.argsFrom ?? {}).some(source => source.result === name))) {
      return { name, record };
    }
  }
}

const terminalHistoryError = (error: unknown): error is GyldCommandError => error instanceof GyldCommandError
  && !(error instanceof CatalogChannelUnavailable) && error.code !== 'busy';

function waitToReconnect(delay: number, signal: AbortSignal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const wake = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', wake);
      resolve();
    };
    const timer = setTimeout(wake, delay);
    signal.addEventListener('abort', wake, { once: true });
  });
}

export const CONCEPTS_ENABLED = defineGrip<boolean>('Gyld.Concepts.Watch', false);
export const CONCEPTS_RESTART = defineGrip<number>('Gyld.Concepts.Restart', 0);
export const CONCEPTS_RECONNECT = defineGrip<() => void>('Gyld.Concepts.Reconnect');
export const CONCEPTS_RESULT = defineGrip<ReadonlyArray<Record<string, unknown>>>('Gyld.Concepts.Live');
export const CONCEPTS_PROBLEM = defineGrip<string>('Gyld.Concepts.StreamProblem');

export async function catalogReadTaps(pageId: string) {
  const snapshots = await openReadSnapshots<CatalogData>(pageId);
  const saved = createAtomValueTap(SAVED_READS, { initial: snapshots?.entries ?? [] });
  grok.registerTap(saved);
  const historyRestart = createAtomValueTap(HISTORY_RESTART, { initial: 0 });
  const historyRetries = new WeakMap<Catalog, Map<string, number>>();
  const historyKey = (catalog: Catalog, key: string) => key + '\n' + (historyRetries.get(catalog)?.get(key) ?? 0);
  grok.registerTap(historyRestart);
  let catalogVersion = 0;
  const restart = createAtomValueTap(CONCEPTS_RESTART, { initial: 0 });
  grok.registerTap(restart);
  grok.registerTap(createAtomValueTap(CONCEPTS_RECONNECT, { initial: () => restart.update(value => value + 1) }));
  grok.registerTap(createAsyncStreamMultiTap({
    provides: [CHANGED],
    destinationParamGrips: [CATALOG],
    requestKeyOf: p => p.get(CATALOG)?.mount.workspaceWatch ? p.get(CATALOG)?.key : undefined,
    async *subscribe(p, signal) {
      const catalog = p.get(CATALOG)!;
      let handles = 0;
      let sequence = 0;
      let sessions = 0;
      for await (const event of catalog.watch('workspace', signal)) {
        if (event.type !== 'change') continue;
        if (event.handles === true) handles++;
        if (event.data === true) sequence = ++catalogVersion;
        if (event.sessions === true) sessions = ++catalogVersion;
        yield { scope: catalog.key, sequence, handles, sessions };
      }
    },
    mapEvent: (_p, event) => new Map([[CHANGED, Object.freeze(event)]]),
    cleanupDelayMs: 150, cacheLatest: true, retry: { initialDelayMs: 250, maxDelayMs: 4000 },
  }));

  const readKey = (p: DestinationParams) => {
    const plan = p.get(READ_PLAN);
    const catalog = p.get(CATALOG);
    const change = p.get(CHANGED);
    const commit = p.get(CATALOG_COMMIT);
    if (!catalog || !plan) return undefined;
    const current = change?.scope === catalog.key ? change : undefined;
    const includesHandles = Object.values(plan).some(spec => spec.request.op === 'handle.list');
    return planKey(catalog.key, plan) + '\n' + JSON.stringify([current?.sequence ?? 0, includesHandles ? current?.handles ?? 0 : null,
      commit?.scope === catalog.key ? commit.sequence : 0, inspectsSession(plan) ? current?.sessions ?? 0 : null]);
  };
  grok.registerTap(createAsyncValueTap({
    provides: READ_PAYLOAD, stateGrip: REQUEST_STATUS, controllerGrip: REQUEST_REFRESH,
    cacheTtlMs: 60_000, keepStaleDataOnTransition: true,
    destinationParamGrips: [READ_PLAN, CATALOG, CHANGED, CATALOG_COMMIT],
    requestKeyOf: readKey,
    async fetcher(p, signal) {
      const catalog = p.get(CATALOG)!;
      const plan = p.get(READ_PLAN)!;
      const history = historyRead(catalog, plan);
      const ordinary = history ? Object.fromEntries(Object.entries(plan).filter(([name]) => name !== history.name)) : plan;
      const data = await readCatalogPlan(catalog, ordinary, signal);
      signal.throwIfAborted();
      if (snapshots && catalog.snapshotScope !== undefined && !inspectsSession(plan)) {
        const key = planKey(catalog.snapshotScope, plan);
        saved.set(snapshots.save({ key, data, savedAt: Date.now() }));
      }
      return Object.freeze({ key: planKey(catalog.key, plan), data });
    },
  }));

  grok.registerTap(createAsyncStreamMultiTap({
    provides: [HISTORY_READ],
    destinationParamGrips: [CATALOG, READ_PLAN, HISTORY_RESTART],
    requestKeyOf(p) {
      const catalog = p.get(CATALOG);
      const plan = p.get(READ_PLAN);
      return catalog && plan && historyRead(catalog, plan) ? historyKey(catalog, planKey(catalog.key, plan)) : undefined;
    },
    subscribe(p, signal): AsyncIterable<HistoryRead> {
      const catalog = p.get(CATALOG)!;
      const plan = p.get(READ_PLAN)!;
      const { record } = historyRead(catalog, plan)!;
      const key = historyKey(catalog, planKey(catalog.key, plan));
      return (async function* () {
        let delay = 250;
        while (!signal.aborted) {
          try {
            for await (const result of catalog.watchHistory!(record, signal)) {
              signal.throwIfAborted();
              delay = 250;
              yield { key, page: freeze({ events: result.events, next_after: result.next_after }) };
            }
            signal.throwIfAborted();
            throw new CatalogChannelUnavailable();
          } catch (error) {
            if (signal.aborted) return;
            const terminal = terminalHistoryError(error);
            yield {
              key, failedAt: Date.now(),
              error: terminal ? error : new Error('Connection to task history was interrupted. Reconnecting…'),
            };
            if (terminal) return;
          }
          await waitToReconnect(delay, signal);
          delay = Math.min(delay * 2, 4000);
        }
      })();
    },
    mapEvent: (_p, result) => new Map([[HISTORY_READ, result]]),
    cleanupDelayMs: 0, cacheLatest: true, retry: false,
  }));

  grok.registerTap(createFunctionTap<{ result: typeof READ_RESULT; status: typeof READ_STATUS; refresh: typeof READ_REFRESH }, {}, {
    payload: typeof READ_PAYLOAD; plan: typeof READ_PLAN; catalog: typeof CATALOG;
    saved: typeof SAVED_READS; status: typeof REQUEST_STATUS; refresh: typeof REQUEST_REFRESH;
    history: typeof HISTORY_READ; restart: typeof HISTORY_RESTART;
  }>({
    provides: [READ_RESULT, READ_STATUS, READ_REFRESH],
    destinationParamGrips: [READ_PAYLOAD, READ_PLAN, CATALOG, SAVED_READS, REQUEST_STATUS,
      REQUEST_REFRESH, HISTORY_READ, HISTORY_RESTART],
    compute({ getDestParam: get }) {
      const catalog = get<'catalog'>(CATALOG);
      const plan = get<'plan'>(READ_PLAN);
      const state = get<'status'>(REQUEST_STATUS);
      const controller = get<'refresh'>(REQUEST_REFRESH);
      type Outputs = Map<typeof READ_RESULT | typeof READ_STATUS | typeof READ_REFRESH,
        CatalogData | AsyncRequestState | AsyncTapController | undefined>;
      const output = (data: CatalogData | undefined, status: AsyncRequestState | undefined,
        refresh: AsyncTapController | undefined): Outputs => {
        const values: Outputs = new Map();
        values.set(READ_RESULT, data);
        values.set(READ_STATUS, status);
        values.set(READ_REFRESH, refresh);
        return values;
      };
      if (!catalog || !plan) return output(undefined, undefined, controller);
      const key = planKey(catalog.key, plan);
      const ordinary = state?.requestKey?.startsWith(key + '\n') ? state : undefined;
      const ordinaryState = ordinary?.state;
      const failure = ordinaryState?.type === 'error' || ordinaryState?.type === 'stale-with-error' ? ordinaryState.error : undefined;
      if (failure instanceof GyldCommandError &&
          ['unauthorized', 'forbidden', 'selection_changed', 'session_unavailable', 'metadata_changed'].includes(failure.code)) {
        return output(undefined, ordinary, controller);
      }
      const payload = get<'payload'>(READ_PAYLOAD);
      const cacheKey = catalog.snapshotScope === undefined || inspectsSession(plan) ? undefined : planKey(catalog.snapshotScope, plan);
      const entry = payload?.key === key ? undefined :
        get<'saved'>(SAVED_READS)?.find(row => row.key === cacheKey && currentSnapshot(row));
      const data = payload?.key === key ? payload.data : entry && freeze(entry.data);
      const subscribed = historyRead(catalog, plan);
      if (!subscribed) return output(data, state, controller);

      const scopedKey = historyKey(catalog, key);
      const received = get<'history'>(HISTORY_READ);
      const history = received?.key === scopedKey ? received : undefined;
      const refresh = controller && {
        ...controller,
        retry(forceRefetch?: boolean) {
          const active = get<'catalog'>(CATALOG);
          const activePlan = get<'plan'>(READ_PLAN);
          if (active !== catalog || !activePlan || planKey(catalog.key, activePlan) !== key) return;
          let retries = historyRetries.get(catalog);
          if (!retries) historyRetries.set(catalog, retries = new Map());
          retries.set(key, (retries.get(key) ?? 0) + 1);
          historyRestart.update(version => version + 1);
          controller.retry(forceRefetch);
        },
      };
      const scopedStatus = (next: AsyncRequestState['state']): AsyncRequestState =>
        ({ requestKey: scopedKey, hasListeners: ordinary?.hasListeners ?? true, history: ordinary?.history ?? [], state: next });
      if (!history && !failure) {
        return output(undefined, scopedStatus({ type: 'loading', initiatedAt: Date.now(), retryAt: null }), refresh);
      }
      const current = data && { ...data };
      if (current) {
        delete current[subscribed.name];
        if (history && 'page' in history) current[subscribed.name] = history.page;
      }
      if (history && 'error' in history) {
        return output(current && Object.freeze(current), scopedStatus({
          type: 'error', error: history.error, failedAt: history.failedAt, retryAt: null,
        }), refresh);
      }
      return output(current && Object.freeze(current), ordinary, refresh);
    },
  }));

  grok.registerTap(createAsyncStreamMultiTap({
    provides: [CONCEPTS_RESULT, CONCEPTS_PROBLEM],
    destinationParamGrips: [CATALOG, CONCEPTS_ENABLED, CONCEPTS_RESTART],
    requestKeyOf: p => p.get(CONCEPTS_ENABLED) && p.get(CATALOG)?.mount.conceptsWatch ? JSON.stringify([p.get(CATALOG)?.key, p.get(CONCEPTS_RESTART)]) : undefined,
    async *subscribe(p, signal) {
      const catalog = p.get(CATALOG)!;
      const graph = new Map<string, Record<string, unknown>>();
      let version: string | undefined;
      try {
        for await (const frame of catalog.watch('concepts', signal)) {
          if (frame.type === 'heartbeat') continue;
          const rows = frame.items as Array<Record<string, unknown>>;
          if (!Array.isArray(rows) || typeof frame.version !== 'string'
            || rows.some(row => typeof row?.id !== 'string')) throw new Error('Invalid Concepts stream update.');
          if (frame.type === 'snapshot') {
            graph.clear();
            for (const row of rows) graph.set(row.id as string, row);
            version = frame.version;
          } else if (frame.type === 'delta' && version !== undefined && frame.fromVersion === version) {
            for (const id of frame.removed as string[]) graph.delete(id);
            for (const row of rows) graph.set(row.id as string, row);
            version = frame.version;
          } else if (frame.type === 'provenance') {
            if (frame.version !== version) continue;
            for (const row of rows) {
              const id = row.id as string;
              if (graph.has(id)) graph.set(id, { ...graph.get(id), ...row });
            }
          } else {
            throw new Error('The Concepts stream needs a new snapshot.');
          }
          yield { rows: freeze([...graph.values()]) };
        }
      } catch (error) {
        if (!signal.aborted) yield { rows: freeze([...graph.values()]), error: 'Reconnecting to the Concepts stream…' };
        throw error;
      }
    },
    mapEvent: (_p, event) => new Map<typeof CONCEPTS_RESULT | typeof CONCEPTS_PROBLEM, readonly Record<string, unknown>[] | string | undefined>([[CONCEPTS_RESULT, event.rows], [CONCEPTS_PROBLEM, 'error' in event ? event.error : undefined]]),
    cleanupDelayMs: 150, cacheLatest: true, retry: { initialDelayMs: 250, maxDelayMs: 4000 },
  }));
  return () => snapshots?.flush();
}

function planKey(scope: string, plan: ReadPlan) {
  return JSON.stringify([scope, Object.entries(plan).map(([name, spec]) => [name, spec.request.op,
    Object.entries(spec.request.args).sort(([a], [b]) => a.localeCompare(b)), spec.pages, spec.rows, spec.when, spec.bindingRevision,
    ...(spec.argsFrom ? [Object.entries(spec.argsFrom).sort(([a], [b]) => a.localeCompare(b))] : [])])]);
}

export async function readCatalogPlan(catalog: Catalog, plan: ReadPlan, signal = new AbortController().signal): Promise<CatalogData> {
  const result: Record<string, Record<string, unknown>> = {};
  for (const [name, spec] of Object.entries(plan)) {
    signal.throwIfAborted();
    const gate = spec.when;
    if (gate && result[gate.result]?.[gate.field] !== gate.value) continue;
    const args = { ...spec.request.args };
    for (const [arg, source] of Object.entries(spec.argsFrom ?? {})) {
      const value = result[source.result]?.[source.field];
      if (typeof value !== 'string' || !value.trim()) throw new Error('Gyldan omitted a document revision.');
      args[arg] = value;
    }
    result[name] = await readPages(catalog, { ...spec, request: { ...spec.request, args } }, signal);
  }
  signal.throwIfAborted();
  return freeze(result);
}

async function readPages(catalog: Catalog, spec: ReadPlan[string], signal: AbortSignal) {
  const { request, rows, pages } = spec;
  const key = request.op === 'handle.list' ? 'cursor' : 'next_after';
  const first = await read(catalog, { v: 1, ...request }, signal);
  const revisionField = request.op === 'document.sections' ? 'revision' : request.op === 'document.requirements' ? 'document_revision' : undefined;
  const revision = revisionField === undefined ? undefined : first[revisionField];
  if (request.args.expected_revision !== undefined && revisionField && revision !== request.args.expected_revision) {
    throw new Error('The document changed while loading.');
  }
  const requirementIds = new Set<string>();
  if (request.op === 'document.requirements') validateRequirementPage(first, requirementIds);
  let cursor = first[key];
  if (!rows || typeof cursor !== 'string' || pages === undefined || pages === 1) return first;
  const records = [...(first[rows] as Array<unknown> ?? [])];
  const seen = new Set<string>();
  for (let page = 1; cursor && typeof cursor === 'string' && (pages === 'all' || page < pages); page++) {
    if (seen.has(cursor)) throw new Error('Gyldan repeated a page.');
    seen.add(cursor);
    const args = { ...request.args, after: cursor, ...(typeof revision === 'string' ? { expected_revision: revision } : {}) };
    const next = await read(catalog, { v: 1, op: request.op, args }, signal);
    if (revisionField && revision !== next[revisionField]) throw new Error('The document changed while loading.');
    if (request.op === 'document.requirements') validateRequirementPage(next, requirementIds);
    records.push(...(next[rows] as Array<unknown> ?? []));
    cursor = next[key];
  }
  return { ...first, [rows]: records, [key]: cursor };
}

function validateRequirementPage(page: Record<string, unknown>, ids: Set<string>) {
  const { document_revision: revision, items, next_after: cursor } = page;
  const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
  if (typeof revision !== 'string' || !revision.trim() || !Array.isArray(items)
      || (cursor !== null && !isId(cursor))) {
    throw new Error('Gyldan returned an incomplete requirements page.');
  }
  for (const item of items) {
    if (!isId(item?.id) || ids.has(item.id.toLowerCase()) || typeof item.revision !== 'string' || !item.revision.trim()
        || ['statement', 'acceptance_criteria', 'priority'].some(field => item[field] !== null && typeof item[field] !== 'string')) {
      throw new Error('Gyldan returned an incomplete requirement revision.');
    }
    ids.add(item.id.toLowerCase());
  }
}

/** Read once, retrying briefly while the supplier is busy with another command. */
export function read<T = Record<string, unknown>>(catalog: Catalog, request: GyldRequest, signal?: AbortSignal) {
  return invokeWhenFree<T>(catalog, request, signal);
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
