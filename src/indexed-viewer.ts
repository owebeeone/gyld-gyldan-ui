import type { DeskPorts, LayoutPersistence } from '@grythjs/desktop';
import { GlialBinder, IndexedDbStoreEngine, MemoryStoreEngine, fromUtf8, utf8 } from '@owebeeone/glial-runtime';
import type { BindingDecl } from '@owebeeone/glade-decl';

export const editorDraft: BindingDecl = {
  glade_id: { id: 'gyld.viewer.editor' },
  shape: 'value', authority: 'share', source: null, domain: 'document', zone: 'private',
  retention: { policy: 'latest', ttl_ms: null },
};
export const pendingWrites: BindingDecl = {
  ...editorDraft, glade_id: { id: 'gyld.viewer.pending-writes' },
};
const deskDocument: BindingDecl = {
  ...editorDraft, glade_id: { id: 'gyld.viewer.desktop' },
};

export async function openIndexedViewer(pageId: string) {
  const store = await IndexedDbStoreEngine.open(`gyld.viewer.v2.${pageId}`).catch(() => undefined);
  const binder = new GlialBinder(store ?? new MemoryStoreEngine(), pageId);
  const slots = new Map<string, string>();
  const restoredSlots = new Map<string, string>();
  let saveDesk: (() => void) | undefined;
  return {
    binder, pageId,
    // Gryth calls tabTaps once per live tab context. A freshly opened tab
    // always claims a new draft ID, even when Gryth reuses its numeric ID.
    slot(tabId: string) {
      const slot = restoredSlots.get(tabId) ?? crypto.randomUUID();
      restoredSlots.delete(tabId);
      slots.set(tabId, slot);
      saveDesk?.();
      return slot;
    },
    durable: async () => {
      if (!store) throw new Error('IndexedDB is unavailable. The save has not been sent.');
      await store.flushChecked();
    },
    desktop(ports: DeskPorts, resetDefaults: () => void): LayoutPersistence {
      let restored = false;
      let initialized = false;
      const { instance } = binder.mount(deskDocument, { domain: pageId }, event => {
        if (!event.value || initialized) return;
        const decoded = JSON.parse(fromUtf8(event.value)) as { state: ReturnType<DeskPorts['read']>; slots: Record<string, string> };
        if (!Array.isArray(decoded.state?.windows)) return;
        for (const [tabId, slot] of Object.entries(decoded.slots ?? {})) {
          if (typeof slot === 'string') restoredSlots.set(tabId, slot);
        }
        ports.seed(decoded.state);
        restored = true;
      });
      let last = '';
      saveDesk = () => {
        if (!initialized) return;
        const state = ports.read();
        const present = new Set(state.windows.flatMap(window => window.tabs.map(tab => tab.id)));
        for (const tabId of slots.keys()) if (!present.has(tabId)) slots.delete(tabId);
        for (const tabId of restoredSlots.keys()) if (!present.has(tabId)) restoredSlots.delete(tabId);
        const next = JSON.stringify({ state, slots: Object.fromEntries([...restoredSlots, ...slots]) });
        if (next === last) return;
        last = next;
        instance.write(utf8(next));
      };
      return {
        restored,
        initialize() {
          initialized = true;
          saveDesk?.();
          ports.watch(() => saveDesk?.());
        },
        reset() {
          slots.clear();
          restoredSlots.clear();
          resetDefaults();
          saveDesk?.();
        },
      };
    },
  };
}
export type IndexedViewer = Awaited<ReturnType<typeof openIndexedViewer>>;
