import { GlialBinder, IndexedDbStoreEngine, fromUtf8, instanceKey, utf8 } from '@owebeeone/glial-runtime';
import type { BindingDecl } from '@owebeeone/glade-decl';

export interface ReadSnapshot<T> {
  key: string;
  savedAt: number;
  data: T;
}

type SavedReads<T> = { version: number; entries: readonly ReadSnapshot<T>[] };

const declaration: BindingDecl = {
  glade_id: { id: 'gyld.viewer.committed-reads' },
  shape: 'value', authority: 'share', source: null, domain: 'document', zone: 'private',
  retention: { policy: 'latest', ttl_ms: null },
};

const lifetime = 24 * 60 * 60 * 1000;
const maxEntries = 64;
const maxBytes = 8 * 1024 * 1024;

export function currentSnapshot<T>(snapshot: ReadSnapshot<T>) {
  return Date.now() - snapshot.savedAt < lifetime;
}

export async function openReadSnapshots<T>(pageId: string) {
  const store = await IndexedDbStoreEngine.open(`gyld.viewer.reads.${pageId}`).catch(() => undefined);
  if (!store) return undefined;

  const binder = new GlialBinder(store, pageId);
  const fills = [0, 1].map(slot => ({ domain: pageId, key: String(slot) }));
  let version = 0;
  let entries: readonly ReadSnapshot<T>[] = [];

  for (const fill of fills) {
    binder.mount(declaration, fill, ({ value }) => {
      if (!value) return;
      try {
        const snapshot = JSON.parse(fromUtf8(value)) as SavedReads<T>;
        if (Number.isSafeInteger(snapshot.version) && snapshot.version > version && Array.isArray(snapshot.entries)) {
          version = snapshot.version;
          entries = snapshot.entries.filter(currentSnapshot);
        }
      } catch { /* An unreadable cache does not affect live reads. */ }
    }).unmount();
  }

  let pending: readonly ReadSnapshot<T>[] | undefined;
  let writing: Promise<void> | undefined;

  async function write() {
    while (pending) {
      const next = { version: version + 1, entries: pending };
      pending = undefined;
      let bytes = utf8(JSON.stringify(next));
      while (bytes.byteLength > maxBytes && next.entries.length > 1) {
        next.entries = next.entries.slice(0, -1);
        bytes = utf8(JSON.stringify(next));
      }
      if (bytes.byteLength > maxBytes) continue;

      // Glial retains value operations on disk. Reuse two slots, clearing the
      // older one so an interrupted write leaves the last good snapshot intact.
      const fill = fills[next.version % fills.length];
      await store!.purge(instanceKey(declaration.glade_id.id, fill));
      const mount = binder.mount(declaration, fill);
      try {
        mount.instance.write(bytes);
        await store!.flushChecked();
        version = next.version;
      } finally {
        mount.unmount();
      }
    }
  }

  function schedule() {
    writing = write().catch(() => {
      pending = undefined;
    }).finally(() => {
      writing = undefined;
      if (pending) schedule();
    });
  }

  return {
    entries,
    save(snapshot: ReadSnapshot<T>) {
      entries = [snapshot, ...entries.filter(entry => entry.key !== snapshot.key && currentSnapshot(entry))].slice(0, maxEntries);
      pending = entries;
      if (!writing) schedule();
      return entries;
    },
    async flush() {
      while (writing) await writing;
    },
  };
}
