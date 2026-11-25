import type { GyldMount, GyldRequest } from './live-connection';

type RecordKind = 'task' | 'document';

export interface Receipt {
  request_id: string;
  records?: Partial<Record<RecordKind | 'requirement' | 'event', string>>;
  status?: 'unresolved';
}

export interface Attempt {
  request: GyldRequest & { request_id: string };
  uncertain: boolean;
}

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const pendingEvent = 'gyld-pending-save';
export const knownFailure = new Set([
  'busy', 'conflict', 'forbidden', 'invalid_request', 'request_too_large', 'selection_changed',
  'unauthorized', 'unavailable',
]);

export function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function pendingIds(key: string): string[] {
  try {
    const entries: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(entries)
      ? [...new Set(entries.filter((entry): entry is string => typeof entry === 'string' && uuid.test(entry)))]
      : [];
  } catch {
    return [];
  }
}

export function pendingKey(mount: Pick<GyldMount, 'mountId'>, kind: RecordKind) {
  return `gyld.pending.${mount.mountId}.${kind}`;
}

export function updatePending(key: string, id: string, pending: boolean) {
  const otherIds = pendingIds(key).filter(entry => entry !== id);
  const ids = pending ? [id, ...otherIds] : otherIds;
  try {
    if (ids.length > 0) {
      window.sessionStorage.setItem(key, JSON.stringify(ids));
    } else {
      window.sessionStorage.removeItem(key);
    }
    window.dispatchEvent(new CustomEvent(pendingEvent, { detail: key }));
  } catch {
    // The active form retains its request ID if browser storage is disabled.
  }
}

export function savedRecordId(receipt: Receipt, requestId: string, kind: RecordKind) {
  if (receipt?.request_id === requestId) {
    if (receipt.status === 'unresolved') {
      return undefined;
    }
    const id = receipt.records?.[kind];
    if (typeof id === 'string' && uuid.test(id)) {
      return id;
    }
  }
  throw new Error('The save receipt could not be verified.');
}
