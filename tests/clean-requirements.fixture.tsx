import { Desktop, DESKTOP_WINDOWS_TAP, moveTab, registerDesktopTaps, tabContextsOn } from '@grythjs/desktop';
import { grok, main, PluginRegistryTap } from '@grythjs/plugin-api';
import { registerSettingsTaps } from '@grythjs/plugin-settings';
import { createAtomValueTap, GripProvider } from '@owebeeone/grip-react';
import { createRoot } from 'react-dom/client';
import { CATALOG, type Catalog } from '../src/catalog-connection';
import { catalogReadTaps } from '../src/catalog-reads';
import { catalogWriteTaps, PENDING, RECOVER, type Receipt } from '../src/catalog-writes';
import { openIndexedViewer } from '../src/indexed-viewer';
import { GyldCommandError, type GyldRequest, type RequirementUpdate } from '../src/live-stream';
import { registerCleanDocuments } from '../src/plugins/clean-documents';
import { recordNavigationTaps } from '../src/record-navigation-taps';
import { TOOL } from '../src/tool-links';
import '../src/viewer.css';

const id = { document: '11111111-1111-4111-8111-111111111111', first: '22222222-2222-4222-8222-222222222222',
  second: '33333333-3333-4333-8333-333333333333', other: '44444444-4444-4444-8444-444444444444',
  legacy: '55555555-5555-4555-8555-555555555555' };
const priority = { choices: ['urgent', 'routine'], required: true };
const fixture = {
  document: { id: id.document, title: 'Acceptance', body: 'Original body', description: 'Verifications for the build',
    revision: 'document-0', editable: true, concept: 'RequirementsDocument', requirement_priority: priority },
  other: { id: id.other, title: 'Second document', body: 'Another record', description: '', revision: 'other-0', editable: true, concept: 'Document' },
  legacy: { id: id.legacy, title: 'Legacy document', body: 'Old destination', description: '', revision: 'legacy-0', editable: true, concept: 'Document' },
  requirements: [
    { id: id.first, revision: 'one-original', statement: 'First requirement', acceptance_criteria: `${'full criteria '.repeat(340)}end of first`, priority: 'urgent' },
    { id: id.second, revision: 'two-original', statement: 'Second requirement', acceptance_criteria: 'Compare signed output', priority: 'invalid-stored' },
  ],
};
const log: GyldRequest[] = [];
const receipts = new Map<string, Receipt>();
const prior = sessionStorage.getItem('clean-requirement-catalog');
const state = prior ? JSON.parse(prior) as typeof fixture : fixture;
let fault = 'first';
if (sessionStorage.getItem('clean-requirement-valid')) fault = '';
let loseReply = false;
let failRead = false;
let failReadAfterSave = false;
let revision = Number(state.document.revision.split('-').at(-1));
const catalog: Catalog = {
  key: 'requirements-demo', mount: { mountId: 'requirements-demo', label: 'Test handle', roles: [], workspaceWatch: true }, handle: null,
  async invoke<T>(request: GyldRequest) {
    log.push(request);
    switch (request.op) {
      case 'workspace.get': return { handle: { label: 'Test handle' }, read_only: false } as T;
      case 'workspace.list': {
        if (request.args.view !== 'documents') throw new Error('Expected the Documents list.');
        return { items: structuredClone([state.document, state.other]), next_after: null } as T;
      }
      case 'document.get':
        if (failRead) { failRead = false; throw new Error('The fresh document cannot be read yet.'); }
        if (request.args.record_id === id.other) return structuredClone(state.other) as T;
        if (request.args.record_id === id.legacy) return structuredClone(state.legacy) as T;
        return structuredClone(state.document) as T;
      case 'document.requirements': {
        if (request.args.expected_revision !== state.document.revision) throw new Error('The request did not pin the document revision.');
        const after = request.args.after;
        const row = !after || fault === 'duplicate' ? state.requirements[0] : state.requirements[1];
        const items = [{ ...row, ...(after && fault === 'item' && { revision: '' }) }];
        return { items, next_after: after ? null : id.first, document_revision: !after && fault === 'first'
          ? 'wrong-document-revision' : state.document.revision } as T;
      }
      case 'document.update': {
        if (request.args.requirement_update !== undefined) throw new Error('The new editor must send the batch wire field.');
        const updates = (request.args.requirement_updates ?? []) as RequirementUpdate[];
        const rows = updates.map(update => state.requirements.find(item => item.id === update.record_id));
        if (request.args.expected_revision !== state.document.revision || updates.some((update, index) => rows[index]?.revision !== update.expected_revision)) {
          throw new GyldCommandError('conflict', 'The record has changed since it was opened.');
        }
        const next = ++revision;
        Object.assign(state.document, { title: request.args.title, body: request.args.body, description: request.args.description, revision: `document-${next}` });
        updates.forEach((update, index) => Object.assign(rows[index]!, { revision: `requirement-${next}`, statement: update.statement,
          acceptance_criteria: update.acceptance_criteria, priority: update.priority }));
        sessionStorage.setItem('clean-requirement-catalog', JSON.stringify(state));
        const receipt = { request_id: request.request_id!, records: { document: id.document,
          ...(updates.length && { requirements: updates.map(update => update.record_id) }) } };
        receipts.set(receipt.request_id, receipt);
        if (failReadAfterSave) { failReadAfterSave = false; failRead = true; }
        if (loseReply) { loseReply = false; throw new GyldCommandError('outcome_unknown', 'Simulated lost reply.'); }
        return receipt as T;
      }
      case 'command.status': return (receipts.get(String(request.args.request_id)) ?? { request_id: request.args.request_id, status: 'unresolved' }) as T;
      default: throw new Error(`Unexpected ${request.op}`);
    }
  },
  async *watch(_view, signal) {
    yield { type: 'change' };
    await new Promise<void>(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', () => resolve(), { once: true });
    });
  },
};
const storage = await openIndexedViewer('clean-requirements-proof');
grok.registerTap(PluginRegistryTap);
registerSettingsTaps(grok);
grok.registerTap(createAtomValueTap(CATALOG, { initial: catalog }));
await catalogReadTaps(storage.pageId);
catalogWriteTaps(storage);
registerCleanDocuments(storage);
registerDesktopTaps(grok, { entry: 'clean-requirements-proof',
  tools: [{ toolId: TOOL.documents }, { toolId: 'welcome' }, { toolId: TOOL.documents, params: { mountId: catalog.mount.mountId, recordId: id.legacy } }],
  persistence: (ports, reset) => storage.desktop(ports, reset) });
recordNavigationTaps();

const windowsTap = grok.query(DESKTOP_WINDOWS_TAP, main);
const pending = grok.query(PENDING, main);
const recover = grok.query(RECOVER, main);
let tabContext: unknown;
let listContext: unknown;
Object.assign(window, { requirementsProof: { id, log, state, durable: storage.durable,
  fault(value: string) { fault = value; if (!fault) sessionStorage.setItem('clean-requirement-valid', '1'); },
  changeSecond() { state.requirements[1].revision = 'external-second'; state.requirements[1].statement = 'Changed by another editor'; },
  loseReply() { loseReply = true; },
  failReadAfterSave() { failReadAfterSave = true; },
  recover() { const request = pending.get()?.find(item => item.operation === 'document.update'); if (request) recover.get()?.(request.requestId, false); return !!request; },
  tab(recordId: string) { return tabContextsOn(1).find(tab => tab.toolId === TOOL.documentRecord && tab.params?.recordId === recordId)?.tabId; },
  count(recordId: string) { return tabContextsOn(1).filter(tab => tab.toolId === TOOL.documentRecord && tab.params?.recordId === recordId).length; },
  list() { return tabContextsOn(1).find(tab => tab.toolId === TOOL.documents && !tab.params?.recordId)?.context; },
  rememberList() { listContext = this.list(); },
  sameList() { return this.list() === listContext; },
  move() {
    windowsTap.get()?.update(list => {
      const source = list.find(frame => frame.tabs.some(tab => tab.facet === TOOL.documentRecord && tab.params?.recordId === id.document))!;
      const target = list.find(frame => frame.id !== source.id && frame.tabs.some(tab => tab.facet === 'welcome'))!;
      const tab = source.tabs.find(tab => tab.facet === TOOL.documentRecord && tab.params?.recordId === id.document)!;
      tabContext = tabContextsOn(1).find(item => item.tabId === tab.id)?.context;
      return moveTab(list, source.id, tab.id, target.id);
    });
  },
  sameContext() { return !!tabContext && tabContextsOn(1).some(tab => tab.context === tabContext); },
} });
createRoot(document.getElementById('root')!).render(<GripProvider grok={grok} context={main}><Desktop /></GripProvider>);
