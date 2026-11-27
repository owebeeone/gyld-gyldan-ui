import { defineGrip, grok } from '@grythjs/plugin-api';
import { createAtomValueTap, createAsyncStreamMultiTap, createAsyncValueTap, createFunctionTap, type AsyncRequestState, type AsyncTapController, type DestinationParams } from '@owebeeone/grip-react';
import { CATALOG, type Catalog } from './catalog-connection';
import { CATALOG_COMMIT } from './catalog-writes';
import { GyldCommandError, type GyldRequest } from './live-stream';
import { currentSnapshot, openReadSnapshots, type ReadSnapshot } from './catalog-snapshots';

export type ReadPlan = Record<string, {
  request: Omit<GyldRequest, 'v' | 'request_id'>;
  pages?: number | 'all';
  rows?: string;
  when?: { result: string; field: string; value: string | boolean };
  argsFrom?: Record<string, { result: string; field: string }>;
}>;
export type CatalogData = Readonly<Record<string, Record<string, unknown>>>;
export const READ_PLAN = defineGrip<ReadPlan>('Gyld.Catalog.ReadPlan');
export const READ_RESULT = defineGrip<CatalogData | undefined>('Gyld.Catalog.ReadResult');
const READ_PAYLOAD = defineGrip<Readonly<{ key: string; data: CatalogData }>>('Gyld.Catalog.ReadPayload');
const SAVED_READS = defineGrip<readonly ReadSnapshot<CatalogData>[]>('Gyld.Catalog.SavedReads', []);
export const READ_STATUS = defineGrip<AsyncRequestState>('Gyld.Catalog.ReadStatus');
export const READ_REFRESH = defineGrip<AsyncTapController>('Gyld.Catalog.Refresh');
const CHANGED = defineGrip<Readonly<{ scope: string; sequence: number; handles: number }>>('Gyld.Catalog.Changed');

export const CONCEPTS_ENABLED = defineGrip<boolean>('Gyld.Concepts.Watch', false);
export const CONCEPTS_RESTART = defineGrip<number>('Gyld.Concepts.Restart', 0);
export const CONCEPTS_RECONNECT = defineGrip<() => void>('Gyld.Concepts.Reconnect');
export const CONCEPTS_RESULT = defineGrip<ReadonlyArray<Record<string, unknown>>>('Gyld.Concepts.Live');
export const CONCEPTS_PROBLEM = defineGrip<string>('Gyld.Concepts.StreamProblem');

export async function catalogReadTaps(pageId: string) {
  const snapshots = await openReadSnapshots<CatalogData>(pageId);
  const saved = createAtomValueTap(SAVED_READS, { initial: snapshots?.entries ?? [] });
  grok.registerTap(saved);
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
      for await (const event of catalog.watch('workspace', signal)) {
        if (event.type !== 'change') continue;
        if (event.handles === true) handles++;
        if (event.data === true) sequence = ++catalogVersion;
        yield { scope: catalog.key, sequence, handles };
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
      commit?.scope === catalog.key ? commit.sequence : 0]);
  };
  grok.registerTap(createAsyncValueTap({
    provides: READ_PAYLOAD, stateGrip: READ_STATUS, controllerGrip: READ_REFRESH,
    cacheTtlMs: 60_000, keepStaleDataOnTransition: true,
    destinationParamGrips: [READ_PLAN, CATALOG, CHANGED, CATALOG_COMMIT],
    requestKeyOf: readKey,
    async fetcher(p, signal) {
      const catalog = p.get(CATALOG)!;
      const plan = p.get(READ_PLAN)!;
      const data = await readCatalogPlan(catalog, plan, signal);
      signal.throwIfAborted();
      if (snapshots && catalog.snapshotScope !== undefined) {
        const key = planKey(catalog.snapshotScope, plan);
        saved.set(snapshots.save({ key, data, savedAt: Date.now() }));
      }
      return Object.freeze({ key: planKey(catalog.key, plan), data });
    },
  }));

  grok.registerTap(createFunctionTap<{ result: typeof READ_RESULT }, {}, {
    payload: typeof READ_PAYLOAD; plan: typeof READ_PLAN; catalog: typeof CATALOG;
    saved: typeof SAVED_READS; status: typeof READ_STATUS;
  }>({
    provides: [READ_RESULT], destinationParamGrips: [READ_PAYLOAD, READ_PLAN, CATALOG, SAVED_READS, READ_STATUS],
    compute({ getDestParam: get }) {
      const catalog = get<'catalog'>(CATALOG);
      const plan = get<'plan'>(READ_PLAN);
      const payload = get<'payload'>(READ_PAYLOAD);
      if (!catalog || !plan) return new Map([[READ_RESULT, undefined]]);
      const key = planKey(catalog.key, plan);
      const state = get<'status'>(READ_STATUS);
      if (state?.requestKey && (state.state.type === 'error' || state.state.type === 'stale-with-error')
          && state.requestKey.startsWith(key + '\n')) {
        const error = state.state.error;
        if (error instanceof GyldCommandError && ['unauthorized', 'forbidden', 'selection_changed'].includes(error.code)) {
          return new Map([[READ_RESULT, undefined]]);
        }
      }
      if (payload?.key === key) return new Map([[READ_RESULT, payload.data]]);
      const cacheKey = catalog.snapshotScope === undefined ? undefined : planKey(catalog.snapshotScope, plan);
      const entry = get<'saved'>(SAVED_READS)?.find(row => row.key === cacheKey && currentSnapshot(row));
      return new Map([[READ_RESULT, entry && freeze(entry.data)]]);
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
    Object.entries(spec.request.args).sort(([a], [b]) => a.localeCompare(b)), spec.pages, spec.rows, spec.when,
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

async function read(catalog: Catalog, request: GyldRequest, signal: AbortSignal) {
  for (const delay of [150, 350, 850, undefined]) {
    try {
      return await catalog.invoke<Record<string, unknown>>(request, signal);
    } catch (error) {
      if (!(error instanceof GyldCommandError) || error.code !== 'busy' || delay === undefined) throw error;
      await new Promise<void>(resolve => setTimeout(resolve, delay));
      signal.throwIfAborted();
    }
  }
  throw new Error('Gyldan is busy.');
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
