const limit = 64;
const lifetime = 24 * 60 * 60 * 1000;
const storeName = 'snapshots';

interface Snapshot {
  key: string;
  savedAt: number;
  value: unknown;
}

let opening: Promise<IDBDatabase | undefined> | undefined;

function database() {
  return opening ??= new Promise<IDBDatabase | undefined>(resolve => {
    if (typeof indexedDB === 'undefined') {
      resolve(undefined);
      return;
    }
    const request = indexedDB.open('gyld.workspace-reads', 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, { keyPath: 'key' });
      store.createIndex('savedAt', 'savedAt');
    };
    request.onsuccess = () => {
      if (blocked) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => {
        request.result.close();
        opening = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => resolve(undefined);
    request.onblocked = () => {
      blocked = true;
      resolve(undefined);
    };
  }).catch(() => undefined);
}

async function readDisk(key: string): Promise<Snapshot | undefined> {
  const db = await database();
  if (!db) {
    return;
  }
  return new Promise<Snapshot | undefined>(resolve => {
    const request = db.transaction(storeName).objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result as Snapshot | undefined);
    request.onerror = () => resolve(undefined);
  });
}

async function writeDisk(snapshot: Snapshot) {
  const db = await database();
  if (!db) {
    return;
  }
  const store = db.transaction(storeName, 'readwrite').objectStore(storeName);
  store.put(snapshot);
  const count = store.count();
  count.onsuccess = () => {
    let excess = count.result - limit;
    if (excess <= 0) {
      return;
    }
    const request = store.index('savedAt').openCursor();
    request.onsuccess = () => {
      const row = request.result;
      if (row && excess > 0) {
        row.delete();
        excess -= 1;
        row.continue();
      }
    };
  };
}

export class WorkspaceReadCache {
  private readonly entries = new Map<string, Snapshot>();

  get<T>(key: string) {
    const snapshot = this.entries.get(key);
    return snapshot && Date.now() - snapshot.savedAt < lifetime ? snapshot.value as T : undefined;
  }

  async restore<T>(key: string): Promise<T | undefined> {
    const cached = this.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
    const snapshot = await readDisk(key).catch(() => undefined);
    if (this.get<T>(key) === undefined && snapshot?.key === key && typeof snapshot.savedAt === 'number' &&
        Date.now() - snapshot.savedAt < lifetime && snapshot.value !== null && typeof snapshot.value === 'object') {
      this.keep(snapshot);
    }
    return this.get<T>(key);
  }

  save(key: string, value: unknown) {
    const snapshot = { key, savedAt: Date.now(), value };
    this.keep(snapshot);
    void writeDisk(snapshot).catch(() => {});
  }

  private keep(snapshot: Snapshot) {
    this.entries.delete(snapshot.key);
    this.entries.set(snapshot.key, snapshot);
    if (this.entries.size > limit) {
      const first = this.entries.keys().next();
      if (!first.done) {
        this.entries.delete(first.value);
      }
    }
  }
}
