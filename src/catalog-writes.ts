import { defineGrip, grok, main } from '@grythjs/plugin-api';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { CATALOG, invokeWhenFree, type Catalog } from './catalog-connection';
import { pendingWrites, type IndexedViewer } from './indexed-viewer';
import { GyldCommandError, type GyldRequest } from './live-stream';
import { TOOL } from './tool-links';
import { OPEN_RECORD_LINK } from './record-navigation-taps';

type Request = GyldRequest & { request_id: string };
export type Receipt = Readonly<{ request_id: string; records?: Record<string, string | boolean | readonly string[]>; status?: string }>;
type EditorOperation = Readonly<{ requestId: string; origin: string; operation: GyldRequest['op'] }>;
export type EditorReceipt = EditorOperation & Readonly<{ receipt: Receipt }>;
export type EditorRejection = EditorOperation & Readonly<{ message: string }>;
type Pending = Readonly<{ mountId: string; handle: string | null; authority?: string; request: Request; origin?: string;
  outcome?: { receipt: Receipt } | { rejection: string } }>;
type RecordKind = 'task' | 'document';
type Legacy = Readonly<{ key: string; requestId: string; kind: RecordKind }>;
type Recovered = Readonly<{ requestId: string; recordId: string; kind: RecordKind; key: string }>;
type RecoveryItem = Readonly<{ requestId: string; operation: string; retry: boolean; confirmed?: boolean; open?: RecordKind }>;
const JOURNAL = defineGrip<Readonly<Record<string, Pending>>>('Gyld.Writes.Journal');
const FLUSHING = defineGrip<ReadonlyArray<string>>('Gyld.Writes.Flushing', []);
const LEGACY = defineGrip<ReadonlyArray<Legacy>>('Gyld.Writes.EarlierRequests', []);
const RECOVERED = defineGrip<Recovered | undefined>('Gyld.Writes.RecoveredRecord');
export const PENDING = defineGrip<ReadonlyArray<RecoveryItem>>('Gyld.Writes.Pending', []);
export const WRITE = defineGrip<(scope: Catalog, command: Request, origin?: string) => Promise<Receipt>>('Gyld.Writes.Send');
export const RECOVER = defineGrip<(id: string, retry: boolean) => void>('Gyld.Writes.Recover');
export const OPEN_RECOVERED = defineGrip<(id: string) => void>('Gyld.Writes.OpenRecovered');
export const RECOVERY_MESSAGE = defineGrip<string>('Gyld.Writes.RecoveryMessage', '');
export const EDITOR_PENDING = defineGrip<ReadonlyArray<EditorOperation> | undefined>('Gyld.Writes.EditorPending');
export const EDITOR_RECEIPTS = defineGrip<ReadonlyArray<EditorReceipt>>('Gyld.Writes.EditorReceipts', []);
export const EDITOR_REJECTIONS = defineGrip<ReadonlyArray<EditorRejection>>('Gyld.Writes.EditorRejections', []);
export const ACKNOWLEDGE_SAVE = defineGrip<(scope: Catalog, requestId: string, origin: string) => Promise<void>>('Gyld.Writes.AcknowledgeEditor');
export const CATALOG_COMMIT = defineGrip<Readonly<{ scope: string; sequence: number }>>('Gyld.Catalog.LocalCommit');

const fields = {
  'task.create': ['task'], 'task.update': ['task'],
  'task.note': ['task', 'event'], 'task.transition': ['task', 'event'],
  'document.create': ['document'], 'document.update': ['document'],
  'record.update': ['record'],
  'handle.create': ['handle'], 'folder.create': ['folder'], 'folder.move': ['folder', 'entry'],
  'folder.remove': ['folder'],
} as const;

export function checkedReceipt(request: Request, reply: Receipt) {
  const expected = fields[request.op as keyof typeof fields];
  if (reply?.request_id !== request.request_id || !expected) throw new Error('The save receipt could not be verified.');
  if (reply.status === 'unresolved') return undefined;
  if (expected.some(kind => typeof reply.records?.[kind] !== 'string' || !reply.records[kind])) throw new Error('The save receipt could not be verified.');
  const key = expected[0];
  if (request.args.record_id && reply.records?.[key] !== request.args.record_id) {
    throw new Error('The receipt named a different record.');
  }
  const update = request.args.requirement_update;
  if (update && typeof update === 'object' && 'record_id' in update && reply.records?.requirement !== update.record_id) {
    throw new Error('The receipt named a different requirement.');
  }
  const batch = request.args.requirement_updates;
  if (Array.isArray(batch)) {
    const ids = reply.records?.requirements;
    if (!Array.isArray(ids) || ids.length !== batch.length || batch.some((row, index) =>
      !('record_id' in row) || row.record_id !== ids[index])) {
      throw new Error('The receipt named different requirements.');
    }
  }
  for (const [arg, kind] of [['folder_id', 'folder'], ['entry_id', 'entry']] as const) {
    if (request.op.startsWith('folder.') && request.args[arg] && reply.records?.[kind] !== request.args[arg]) {
      throw new Error('The receipt named a different folder or entry.');
    }
  }
  if (request.op === 'folder.remove' && reply.records?.removed !== true) throw new Error('Folder removal was not confirmed.');
  return reply;
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function writeAuthority(scope: Catalog) {
  if (scope.snapshotScope === undefined) return undefined;
  // Snapshot scope includes desktop identity. Receipt scope is shared by the same authorized handle on any desktop.
  const [authority] = JSON.parse(scope.snapshotScope) as [string, string, number, string | null];
  return authority;
}
const sameDestination = (entry: Pending, scope: Catalog | undefined) =>
  scope !== undefined && entry.mountId === scope.mount.mountId && entry.handle === scope.handle &&
  (entry.authority === undefined || entry.authority === writeAuthority(scope));
const kindOf = (operation: string): RecordKind | undefined =>
  operation.startsWith('task.') ? 'task' : operation.startsWith('document.') ? 'document' : undefined;
const editorOutcome = (entry: Pending) => entry.origin && kindOf(entry.request.op);

function readEarlierIds(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && uuid.test(id)))] : [];
  } catch { return []; }
}

function earlierRequests(scope: Catalog | undefined): Legacy[] {
  if (!scope) return [];
  return (['task', 'document'] as const).flatMap(kind => {
    const key = `gyld.pending.${scope.mount.mountId}.${kind}`;
    return readEarlierIds(key).map(requestId => ({ key, requestId, kind }));
  });
}

function retireEarlier(entry: Legacy) {
  const remaining = readEarlierIds(entry.key).filter(id => id !== entry.requestId);
  if (remaining.length) sessionStorage.setItem(entry.key, JSON.stringify(remaining));
  else sessionStorage.removeItem(entry.key);
}

export function catalogWriteTaps(storage: IndexedViewer) {
  const journal = glialTap({ binder: storage.binder, decl: pendingWrites, grip: JOURNAL, fill: { domain: storage.pageId } });
  const message = createAtomValueTap(RECOVERY_MESSAGE, { initial: '' });
  const legacy = createAtomValueTap(LEGACY, { initial: [] });
  const recovered = createAtomValueTap(RECOVERED);
  const flushing = createAtomValueTap(FLUSHING, { initial: [] });
  const commits = createAtomValueTap(CATALOG_COMMIT);
  let commitSequence = 0;
  const catalog = grok.query(CATALOG, main);
  const open = grok.query(OPEN_RECORD_LINK, main);
  const inFlight = new Set<string>();

  function setEntry(id: string, entry?: Pending) {
    const current = journal.get() ?? {};
    const { [id]: previous, ...other } = current;
    journal.set(entry ? { ...other, [id]: entry } : other);
    return previous;
  }

  async function persistEntry(id: string, entry?: Pending) {
    flushing.update(ids => [...ids, id]);
    const previous = setEntry(id, entry);
    try {
      await storage.durable();
    } catch (error) {
      setEntry(id, previous);
      throw error;
    } finally {
      flushing.update(ids => ids.filter(item => item !== id));
    }
  }

  async function acknowledge(scope: Catalog, id: string, origin: string) {
    const entry = journal.get()?.[id];
    if (entry?.outcome && entry.origin === origin && sameDestination(entry, scope) && !flushing.get()?.includes(id)) {
      await persistEntry(id);
    }
  }

  async function confirm(entry: Pending, receipt: Receipt) {
    await persistEntry(receipt.request_id, editorOutcome(entry) ? { ...entry, outcome: { receipt } } : undefined);
    const scope = catalog.get();
    if (scope && sameDestination(entry, scope)) commits.set(Object.freeze({ scope: scope.key, sequence: ++commitSequence }));
    return receipt;
  }

  function status(scope: Catalog, id: string) {
    return scope.invoke<Receipt>({ v: 1, op: 'command.status', args: { request_id: id } });
  }

  async function send(scope: Catalog, request: Request, origin?: string) {
    const id = request.request_id;
    if (inFlight.has(id)) throw new Error('This save is already being checked.');
    inFlight.add(id);
    const prior = journal.get()?.[id];
    try {
      if (catalog.get()?.key !== scope.key) throw new Error('The active handle changed. Return to the original handle to save.');
      if (prior && (!sameDestination(prior, scope) || prior.origin !== origin
          || JSON.stringify(prior.request) !== JSON.stringify(request))) throw new Error('This save belongs to a different destination or editor.');
      const originEntry = origin && Object.values(journal.get() ?? {}).find(entry =>
        entry.origin === origin && sameDestination(entry, scope));
      const previous = prior ?? (originEntry || undefined);
      if (previous && flushing.get()?.includes(previous.request.request_id)) throw new Error('This save is already being checked.');
      if (previous?.outcome && 'rejection' in previous.outcome) throw new Error(previous.outcome.rejection);
      if (previous?.outcome && 'receipt' in previous.outcome && previous.request.op === request.op) {
        return previous.outcome.receipt;
      }
      if (!prior && (previous || Object.values(journal.get() ?? {}).some(entry =>
        sameDestination(entry, scope) && !entry.outcome && entry.request.op === request.op &&
        (request.op === 'record.update' ? entry.request.args.record_id === request.args.record_id
          : JSON.stringify(entry.request.args) === JSON.stringify(request.args))))) {
        throw new Error('An earlier attempt is awaiting a receipt. Use Pending saves to recover it.');
      }
      const entry = prior ?? { mountId: scope.mount.mountId, handle: scope.handle, authority: writeAuthority(scope), request, origin };
      if (prior) await storage.durable();
      else await persistEntry(id, entry);
      if (catalog.get()?.key !== scope.key) {
        if (!prior) await persistEntry(id);
        throw new GyldCommandError('selection_changed', 'The active handle changed before sending.');
      }
      try {
        const raw = await invokeWhenFree<Receipt>(scope, request);
        const receipt = checkedReceipt(request, raw);
        if (!receipt) throw new Error('No receipt is available yet.');
        return await confirm(entry, receipt);
      } catch (cause) {
        if (cause instanceof GyldCommandError) {
          if (prior && cause.code === 'conflict' && catalog.get()?.key === scope.key) {
            // The supplier checks the receipt inside the write transaction before applying a revision or data guard.
            // An unresolved status for the same request and destination distinguishes that rejection from a receipt collision.
            const reply = await status(scope, id).catch(() => undefined);
            if (catalog.get()?.key === scope.key && reply?.request_id === id && reply.status === 'unresolved' && !reply.records) {
              const rejection = `${cause.message}. Reload the record before trying again.`;
              await persistEntry(id, editorOutcome(entry) ? { ...entry, outcome: { rejection } } : undefined);
              throw new GyldCommandError('conflict', rejection);
            }
          } else if (!prior && ['busy', 'conflict', 'forbidden', 'invalid_request', 'request_too_large', 'selection_changed', 'unauthorized'].includes(cause.code)) {
            await persistEntry(id);
            throw cause;
          }
        }
        throw new GyldCommandError('outcome_unknown', 'The save may have landed. Check Pending saves for its receipt.');
      }
    } finally {
      inFlight.delete(id);
    }
  }

  async function recover(id: string, retry: boolean) {
    const scope = catalog.get();
    const entry = journal.get()?.[id];
    if (!scope || (entry && !sameDestination(entry, scope))) return;
    const earlier = !entry && earlierRequests(scope).find(item => item.requestId === id);
    if ((!entry && !earlier) || entry?.outcome) return;
    message.set('');
    if (retry) {
      if (!entry) return;
      await send(scope, entry.request, entry.origin);
      message.set('Save confirmed.');
      return;
    }
    if (inFlight.has(id)) throw new Error('This save is already being checked.');
    inFlight.add(id);
    try {
      const raw = await status(scope, id);
      if (catalog.get()?.key !== scope.key) return;
      if (entry) {
        const receipt = checkedReceipt(entry.request, raw);
        if (!receipt) throw new Error('No receipt is available yet. You can retry the same save.');
        await confirm(entry, receipt);
      } else if (earlier) {
        if (raw?.request_id === id && raw.status === 'unresolved') throw new Error('No receipt is available on this handle yet.');
        const recordId = raw?.records?.[earlier.kind];
        if (raw?.request_id !== id || typeof recordId !== 'string' || !uuid.test(recordId)) {
          throw new Error('The earlier save receipt could not be verified.');
        }
        retireEarlier(earlier);
        legacy.set(earlierRequests(scope));
        recovered.set({ requestId: id, recordId, kind: earlier.kind, key: scope.key });
      }
      message.set('Save confirmed.');
    } finally {
      inFlight.delete(id);
    }
  }

  function openRecovered(id: string) {
    const scope = catalog.get();
    if (!scope) return;
    const entry = journal.get()?.[id];
    const earlier = recovered.get();
    let kind: RecordKind | undefined;
    let recordId: string | boolean | readonly string[] | undefined;
    if (entry && sameDestination(entry, scope) && entry.outcome && 'receipt' in entry.outcome) {
      kind = kindOf(entry.request.op);
      if (kind) recordId = entry.outcome.receipt.records?.[kind];
    } else if (earlier?.requestId === id && earlier.key === scope.key) {
      ({ kind, recordId } = earlier);
    }
    if (kind && typeof recordId === 'string') {
      open.get()?.({ toolId: kind === 'task' ? TOOL.taskRecord : TOOL.documentRecord, recordId });
    }
  }

  for (const tap of [
    journal as unknown as Tap, message, legacy, recovered, flushing, commits,
    createAtomValueTap(WRITE, { initial: send }),
    createAtomValueTap(ACKNOWLEDGE_SAVE, { initial: acknowledge }),
    createAtomValueTap(OPEN_RECOVERED, { initial: openRecovered }),
    createAtomValueTap(RECOVER, { initial: (id, retry) => {
      void recover(id, retry).catch(error => message.set(error instanceof Error ? error.message : String(error)));
    } }),
    createFunctionTap<{ pending: typeof PENDING; attempts: typeof EDITOR_PENDING; receipts: typeof EDITOR_RECEIPTS; rejections: typeof EDITOR_REJECTIONS }, {
      journal: typeof JOURNAL; catalog: typeof CATALOG; legacy: typeof LEGACY; recovered: typeof RECOVERED; flushing: typeof FLUSHING;
    }>({
      provides: [PENDING, EDITOR_PENDING, EDITOR_RECEIPTS, EDITOR_REJECTIONS], homeParamGrips: [JOURNAL, CATALOG, LEGACY, RECOVERED, FLUSHING],
      compute({ getHomeParam }) {
        const scope = getHomeParam<'catalog'>(CATALOG);
        const journal = getHomeParam<'journal'>(JOURNAL) ?? {};
        const flushing = getHomeParam<'flushing'>(FLUSHING) ?? [];
        const pending: RecoveryItem[] = [];
        const attempts: EditorOperation[] = [];
        const receipts: EditorReceipt[] = [];
        const rejections: EditorRejection[] = [];
        for (const entry of Object.values(journal).filter(entry => sameDestination(entry, scope))) {
          const { request_id: requestId, op: operation } = entry.request;
          if (flushing.includes(requestId)) {
            if (entry.origin && editorOutcome(entry)) attempts.push({ requestId, operation, origin: entry.origin });
            continue;
          }
          if (!entry.outcome) {
            pending.push({ requestId, operation, retry: true });
            if (entry.origin && editorOutcome(entry)) attempts.push({ requestId, operation, origin: entry.origin });
          }
          else if ('receipt' in entry.outcome && entry.origin) {
            receipts.push({ requestId, origin: entry.origin, operation, receipt: entry.outcome.receipt });
            pending.push({ requestId, operation, retry: false, confirmed: true, open: kindOf(operation) });
          } else if ('rejection' in entry.outcome && entry.origin) {
            rejections.push({ requestId, origin: entry.origin, operation, message: entry.outcome.rejection });
          }
        }
        for (const item of getHomeParam<'legacy'>(LEGACY) ?? []) {
          if (scope && item.key === `gyld.pending.${scope.mount.mountId}.${item.kind}` && !journal[item.requestId]) {
            pending.push({ requestId: item.requestId, operation: `Earlier ${item.kind} save`, retry: false });
          }
        }
        const result = getHomeParam<'recovered'>(RECOVERED);
        if (result && result.key === scope?.key) {
          pending.push({ requestId: result.requestId, operation: `Earlier ${result.kind} save`, retry: false, confirmed: true, open: result.kind });
        }
        return new Map<typeof PENDING | typeof EDITOR_PENDING | typeof EDITOR_RECEIPTS | typeof EDITOR_REJECTIONS,
          ReadonlyArray<RecoveryItem> | ReadonlyArray<EditorOperation> | ReadonlyArray<EditorReceipt> | ReadonlyArray<EditorRejection> | undefined>([
          [PENDING, Object.freeze(pending.map(item => Object.freeze(item)))],
          [EDITOR_PENDING, scope && Object.freeze(attempts.map(item => Object.freeze(item)))],
          [EDITOR_RECEIPTS, Object.freeze(receipts.map(item => Object.freeze({ ...item,
            receipt: Object.freeze({ ...item.receipt, records: item.receipt.records && Object.freeze({ ...item.receipt.records,
              ...(Array.isArray(item.receipt.records.requirements)
                ? { requirements: Object.freeze([...item.receipt.records.requirements]) } : {}),
            }) }),
          })))],
          [EDITOR_REJECTIONS, Object.freeze(rejections.map(item => Object.freeze(item)))],
        ]);
      },
    }),
  ]) grok.registerTap(tap);
  const showEarlier = () => {
    legacy.set(earlierRequests(catalog.get()));
    message.set('');
    recovered.set(undefined);
  };
  catalog.subscribe(showEarlier);
  open.subscribe(() => {});
  showEarlier();
}
