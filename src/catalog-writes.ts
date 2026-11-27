import { defineGrip, grok, main } from '@grythjs/plugin-api';
import { glialTap } from '@owebeeone/glial-runtime/grip';
import { createAtomValueTap, createFunctionTap, type Tap } from '@owebeeone/grip-react';
import { CATALOG, type Catalog } from './catalog-connection';
import { pendingWrites, type IndexedViewer } from './indexed-viewer';
import { GyldCommandError, type GyldRequest } from './live-stream';

type Request = GyldRequest & { request_id: string };
export type Receipt = Readonly<{ request_id: string; records?: Record<string, string | boolean>; status?: string }>;
type Pending = Readonly<{ mountId: string; handle: string | null; request: Request; origin?: string }>;
const JOURNAL = defineGrip<Readonly<Record<string, Pending>>>('Gyld.Writes.Journal');
export const PENDING = defineGrip<ReadonlyArray<Readonly<{ requestId: string; operation: GyldRequest['op'] }>>>('Gyld.Writes.Pending', []);
export const WRITE = defineGrip<(scope: Catalog, command: Request, origin?: string) => Promise<Receipt>>('Gyld.Writes.Send');
export const RECOVER = defineGrip<(id: string, retry: boolean) => void>('Gyld.Writes.Recover');
export const RECOVERY_MESSAGE = defineGrip<string>('Gyld.Writes.RecoveryMessage', '');

const fields = {
  'task.create': ['task'], 'task.update': ['task'],
  'task.note': ['task', 'event'], 'task.transition': ['task', 'event'],
  'document.create': ['document'], 'document.update': ['document'],
  'handle.create': ['handle'], 'folder.create': ['folder'], 'folder.move': ['folder', 'entry'],
  'folder.remove': ['folder'],
} as const;

export function checkedReceipt(request: Request, reply: Receipt) {
  const expected = fields[request.op as keyof typeof fields];
  if (reply?.request_id !== request.request_id || !expected) throw new Error('The save receipt could not be verified.');
  if (reply.status === 'unresolved') return undefined;
  if (expected.some(kind => typeof reply.records?.[kind] !== 'string' || !reply.records[kind])) throw new Error('The save receipt could not be verified.');
  const key = request.op.startsWith('task.') ? 'task' : 'document';
  if (request.args.record_id && reply.records?.[key] !== request.args.record_id) {
    throw new Error('The receipt named a different record.');
  }
  const update = request.args.requirement_update;
  if (update && typeof update === 'object' && 'record_id' in update && reply.records?.requirement !== update.record_id) {
    throw new Error('The receipt named a different requirement.');
  }
  for (const [arg, kind] of [['folder_id', 'folder'], ['entry_id', 'entry']] as const) {
    if (request.op.startsWith('folder.') && request.args[arg] && reply.records?.[kind] !== request.args[arg]) {
      throw new Error('The receipt named a different folder or entry.');
    }
  }
  if (request.op === 'folder.remove' && reply.records?.removed !== true) throw new Error('Folder removal was not confirmed.');
  return reply;
}

export function catalogWriteTaps(storage: IndexedViewer) {
  const journal = glialTap({ binder: storage.binder, decl: pendingWrites, grip: JOURNAL, fill: { domain: storage.pageId } });
  const message = createAtomValueTap(RECOVERY_MESSAGE, { initial: '' });
  const catalog = grok.query(CATALOG, main);
  const inFlight = new Set<string>();

  async function remove(id: string) {
    const current = journal.get() ?? {};
    const { [id]: _handled, ...remaining } = current;
    journal.set(remaining);
    try { await storage.durable(); } catch (error) {
      if (_handled) journal.set({ ...journal.get(), [id]: _handled });
      throw error;
    }
  }

  async function send(scope: Catalog, request: Request, origin?: string) {
    const id = request.request_id;
    if (inFlight.has(id)) throw new Error('This save is already being checked.');
    inFlight.add(id);
    const prior = journal.get()?.[id];
    let dispatched = false;
    try {
      if (catalog.get()?.key !== scope.key) throw new Error('The active handle changed. Return to the original handle to save.');
      if (prior && (prior.mountId !== scope.mount.mountId || prior.handle !== scope.handle
          || JSON.stringify(prior.request) !== JSON.stringify(request))) throw new Error('This save belongs to a different destination.');
      if (!prior && Object.values(journal.get() ?? {}).some(entry =>
        entry.mountId === scope.mount.mountId && entry.handle === scope.handle &&
        ((origin && entry.origin === origin) || (entry.request.op === request.op && JSON.stringify(entry.request.args) === JSON.stringify(request.args))))) {
        throw new Error('An earlier attempt is awaiting a receipt. Use Pending saves to recover it.');
      }
      if (!prior) {
        journal.set({ ...journal.get(), [id]: { mountId: scope.mount.mountId, handle: scope.handle, request, origin } });
      }
      try {
        await storage.durable();
      } catch (cause) {
        // There has been no send at this point. Keep any prior recovery record.
        if (!prior) {
          const { [id]: _undispatched, ...rest } = journal.get() ?? {};
          journal.set(rest);
        }
        throw cause;
      }
      if (catalog.get()?.key !== scope.key) throw new GyldCommandError('selection_changed', 'The active handle changed before sending.');
      dispatched = true;
      const raw = await scope.invoke<Receipt>(request);
      const receipt = checkedReceipt(request, raw);
      if (!receipt) throw new Error('No receipt is available yet.');
      await remove(id);
      return receipt;
    } catch (cause) {
      const definitive = cause instanceof GyldCommandError
        && ['busy', 'conflict', 'forbidden', 'invalid_request', 'request_too_large', 'selection_changed', 'unauthorized'].includes(cause.code);
      if (!prior && definitive && journal.get()?.[id]) await remove(id);
      if (dispatched && !definitive) {
        throw new GyldCommandError('outcome_unknown', 'The save may have landed. Check Pending saves for its receipt.');
      }
      throw cause;
    } finally {
      inFlight.delete(id);
    }
  }

  async function recover(id: string, retry: boolean) {
    const scope = catalog.get();
    const entry = journal.get()?.[id];
    if (!scope || !entry || entry.mountId !== scope.mount.mountId || entry.handle !== scope.handle) return;
    message.set('');
    if (retry) {
      await send(scope, entry.request, entry.origin);
      message.set('Save confirmed.');
      return;
    }
    if (inFlight.has(id)) throw new Error('This save is already being checked.');
    inFlight.add(id);
    try {
      const raw = await scope.invoke<Receipt>({ v: 1, op: 'command.status', args: { request_id: id } });
      if (!checkedReceipt(entry.request, raw)) throw new Error('No receipt is available yet. You can retry the same save.');
      await remove(id);
      message.set('Save confirmed.');
    } finally {
      inFlight.delete(id);
    }
  }

  for (const tap of [
    journal as unknown as Tap, message,
    createAtomValueTap(WRITE, { initial: send }),
    createAtomValueTap(RECOVER, { initial: (id, retry) => {
      void recover(id, retry).catch(error => message.set(error instanceof Error ? error.message : String(error)));
    } }),
    createFunctionTap<{ pending: typeof PENDING }, { journal: typeof JOURNAL; catalog: typeof CATALOG }>({
      provides: [PENDING], homeParamGrips: [JOURNAL, CATALOG],
      compute({ getHomeParam }) {
        const scope = getHomeParam<'catalog'>(CATALOG);
        const pending = Object.values(getHomeParam<'journal'>(JOURNAL) ?? {})
          .filter(entry => entry.mountId === scope?.mount.mountId && entry.handle === scope?.handle)
          .map(entry => Object.freeze({ requestId: entry.request.request_id, operation: entry.request.op }));
        return new Map([[PENDING, Object.freeze(pending)]]);
      },
    }),
  ]) grok.registerTap(tap);
  catalog.subscribe(() => {});
}
