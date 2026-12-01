import { DESKTOP_CURRENT, DESKTOP_FOCUSED, DESKTOP_WINDOWS, isOnDesktop, tabContextsOn } from '@grythjs/desktop';
import { allTools, defineGrip, grok, main, PLUGIN_REGISTRY } from '@grythjs/plugin-api';
import { createAtomValueTap } from '@owebeeone/grip-react';
import { CATALOG, CONNECTION_STATUS } from '../catalog-connection';
import { conceptTitle } from '../plugins/clean-concept-layout';
import { CONCEPT_LOAD, CONCEPT_VIEW } from '../plugins/clean-concepts-taps';
import { TOOL } from '../tool-links';
import { FOCUSED_PANE, openInspection, type InspectionSession, type InspectionStatus, type PaneNavigation } from './assistance';

type Inspection = Readonly<{ status?: InspectionStatus; starting?: boolean; error?: string; snapshot?: string }>;
type Intent =
  | { type: 'start'; writeActions: boolean }
  | { type: 'stop' | 'read' }
  | { type: 'accept' | 'decline'; token: string };
export const INSPECTION = defineGrip<Inspection>('Gyld.Assistance.View', {});
export const INSPECTION_INTENT = defineGrip<(intent: Intent) => void>('Gyld.Assistance.Intent');

function trackFocusedPane() {
  const focus = grok.query(DESKTOP_FOCUSED, main);
  const windows = grok.query(DESKTOP_WINDOWS, main);
  const desktop = grok.query(DESKTOP_CURRENT, main);
  const registry = grok.query(PLUGIN_REGISTRY, main);
  const pane = createAtomValueTap(FOCUSED_PANE, { initial: null });
  grok.registerTap(pane);

  function focusedTab() {
    const desktopId = desktop.get() ?? 1;
    const layout = windows.get() ?? [];
    const frame = layout.find(window => window.id === focus.get());
    const owner = layout.find(window => window.id === frame?.dock?.foundation) ?? frame;
    if (!frame || !owner || frame.foundation || frame.minimized || owner.minimized || !isOnDesktop(owner, desktopId)) return;
    const tab = frame.tabs.find(tab => tab.id === frame.activeTab) ?? frame.tabs[0];
    if (tab) return { desktopId, windowId: frame.id, tab };
  }

  function publish() {
    const tab = focusedTab()?.tab;
    const tools = allTools(registry.get());
    const label = tab && Object.hasOwn(tools, tab.facet) ? tools[tab.facet].label : null;
    if (pane.get() !== label) pane.set(label);
  }

  function conceptsPane() {
    const current = focusedTab();
    if (current?.tab.facet !== TOOL.concepts) return;
    const context = tabContextsOn(current.desktopId)
      .find(tab => tab.tabId === current.tab.id && tab.toolId === TOOL.concepts)?.context;
    if (!context) return;
    const connection = grok.query(CONNECTION_STATUS, context).get();
    const catalog = grok.query(CATALOG, context).get();
    if (connection?.status !== 'ready' || connection.selecting || !catalog || catalog.desktopId !== current.desktopId) return;
    const view = grok.query(CONCEPT_VIEW, context).get();
    const load = grok.query(CONCEPT_LOAD, context).get();
    if (!view || !load?.openRecords || load.issue || load.busy) return;
    return {
      context, key: JSON.stringify([current.desktopId, current.windowId, current.tab.id, catalog.key]),
      concepts: view.concepts.map(({ concept }) => concept), openRecords: load.openRecords,
    };
  }

  function target(label: string) {
    const active = conceptsPane();
    if (!active) throw new Error('Focus a ready Concepts pane to browse its records.');
    const matches = active.concepts.filter(concept => conceptTitle(concept) === label);
    if (matches.length !== 1) throw new Error('The focused Concepts pane needs one exact match for that concept label.');
    return { ...active, concept: matches[0] };
  }

  const navigation: PaneNavigation = {
    observe() {
      const active = conceptsPane();
      if (active) return {
        context: active.context,
        key: JSON.stringify([active.key, active.concepts.map(concept => [concept.id, conceptTitle(concept)])]),
      };
    },
    prepareBrowse(label) {
      const expected = target(label);
      return () => {
        const current = target(label);
        if (current.context !== expected.context || current.key !== expected.key || current.concept.id !== expected.concept.id) {
          throw new Error('The Concepts pane changed before Browse records ran.');
        }
        current.openRecords(current.concept);
      };
    },
  };
  const unsubscribe = [focus, windows, desktop, registry].map(grip => grip.subscribe(publish));
  publish();
  return { navigation, stop: () => unsubscribe.forEach(stop => stop()) };
}

export function inspectionTaps() {
  const focus = trackFocusedPane();
  const readout = createAtomValueTap(INSPECTION, { initial: {} });
  type ActiveInspection = { controller: AbortController; session?: InspectionSession };
  let connection: ActiveInspection | undefined;
  function stop(error?: string) {
    const previous = connection;
    connection = undefined;
    previous?.controller.abort();
    readout.set(Object.freeze({ error }));
  }
  function dispatch(intent: Intent) {
    if (intent.type === 'stop') { stop(); return; }
    if (intent.type === 'start') {
      if (connection) return;
      const next: ActiveInspection = { controller: new AbortController() };
      connection = next;
      readout.set({ starting: true });
      const failed = (reason: string) => { if (connection === next) stop(reason); };
      void openInspection(next.controller.signal, intent.writeActions ? focus.navigation : undefined, status => {
        if (connection === next) readout.set({ ...readout.get(), status, starting: false });
      }, () => failed('The inspection connection closed.')).then(session => {
        if (connection === next) next.session = session;
      }).catch(error => failed(error instanceof Error ? error.message : String(error)));
      return;
    }
    const session = connection?.session;
    if (!session) return;
    if (intent.type === 'accept') session.accept(intent.token);
    if (intent.type === 'decline') session.decline(intent.token);
    if (intent.type === 'read') {
      try { readout.set({ ...readout.get(), error: undefined, snapshot: JSON.stringify(session.read(), null, 2) }); }
      catch { readout.set({ ...readout.get(), error: 'Could not read the viewer state.' }); }
    }
  }
  grok.registerTap(readout);
  grok.registerTap(createAtomValueTap(INSPECTION_INTENT, { initial: dispatch }));
  addEventListener('pagehide', event => {
    stop();
    if (!event.persisted) focus.stop();
  });
}
