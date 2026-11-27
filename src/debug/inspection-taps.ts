import { defineGrip, grok } from '@grythjs/plugin-api';
import { createAtomValueTap } from '@owebeeone/grip-react';
import { openInspection, type InspectionSession, type InspectionStatus } from './assistance';

type Inspection = Readonly<{ status?: InspectionStatus; starting?: boolean; error?: string; snapshot?: string }>;
type Intent =
  | { type: 'start'; canZoom: boolean }
  | { type: 'stop' | 'read' }
  | { type: 'accept' | 'decline'; token: string };
export const INSPECTION = defineGrip<Inspection>('Gyld.Assistance.View', {});
export const INSPECTION_INTENT = defineGrip<(intent: Intent) => void>('Gyld.Assistance.Intent');

export function inspectionTaps() {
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
      void openInspection(next.controller.signal, intent.canZoom, status => {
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
  addEventListener('pagehide', () => stop(), { once: true });
}
