import { DESKTOP_ZOOM } from '@grythjs/desktop';
import { defineGrip, grok } from '@grythjs/plugin-api';
import { GladeClient } from '@gyld-assistance/client';
import { loadSchema } from '@gyld-assistance/loader';
import ir from '@gyld-assistance/schema';
import { AssistanceSupplier, json, type Observation, type Provider } from '@owebeeone/glial-runtime/assistance';
import { advertise, bindAssistance } from '@owebeeone/glial-runtime/assistance/glade';
import { GripAssistance, type ValueLocation } from '@owebeeone/glial-runtime/assistance/grip';

// Instance scope: the registered tool label of this browser page's focused pane.
export const FOCUSED_PANE = defineGrip<string | null>('Gyld.Assistance.FocusedPane', null);
const scalarGrips = new Set([
  'Doc.WorkspaceName', 'Desktop.Current', 'Desktop.FocusedWindow', DESKTOP_ZOOM.name, FOCUSED_PANE.name,
]);
const locationFields = new Set(['handleId', 'recordId', 'revision', 'mountId', 'create']);
const minimumZoom = 0.7;
const maximumZoom = 1.5;
const maximumConceptLabelLength = 256;
const writeValue = {
  type: 'object',
  properties: {
    ref: { type: 'string' },
    value: { type: 'number', minimum: minimumZoom, maximum: maximumZoom },
  },
  required: ['ref', 'value'],
  additionalProperties: false,
};
const browseConceptRecords = {
  type: 'object',
  description: 'Open Browse records for an exact concept label in the focused Concepts pane.',
  properties: { concept: { type: 'string', minLength: 1, maxLength: maximumConceptLabelLength } },
  required: ['concept'],
  additionalProperties: false,
};

export interface PaneNavigation {
  observe(): { context: object; key: string } | undefined;
  prepareBrowse(concept: string): () => void;
}

function browseLabel(args: unknown) {
  if (!args || typeof args !== 'object' || Array.isArray(args)
      || !Object.hasOwn(args, 'concept') || Object.keys(args).length !== 1) {
    throw new Error('Browse records requires a concept label.');
  }
  const { concept } = args as { concept: unknown };
  if (typeof concept !== 'string' || !concept.trim() || concept.length > maximumConceptLabelLength) {
    throw new Error('Enter the exact concept label, up to 256 characters.');
  }
  return concept;
}

function exposed({ grip, path }: ValueLocation) {
  if (scalarGrips.has(grip)) {
    return path.length === 0;
  }
  if (grip === 'Gyld.Destination') {
    return path.length === 0 || (path.length === 1 && locationFields.has(path[0]));
  }
  if (grip !== 'Desktop.TabLinks') {
    return false;
  }
  if (path.length === 0) {
    return true;
  }
  if (!/^\d+$/.test(path[0])) {
    return false;
  }
  switch (path.length) {
    case 1:
      return true;
    case 2:
      return path[1] === 'tabId' || path[1] === 'toolId' || path[1] === 'params';
    case 3:
      return path[1] === 'params' && locationFields.has(path[2]);
    default:
      return false;
  }
}

function viewerProjection(navigation?: PaneNavigation, signal?: AbortSignal): Provider {
  const inspection = new GripAssistance(grok, {
    id: () => crypto.randomUUID(),
    exclude: location => !exposed(location),
    readonly: ({ grip, role, path }) => !navigation || grip !== DESKTOP_ZOOM.name || role !== 'owner' || path.length !== 0,
  });
  let sequence = 0;
  let previous = '';
  let previousPane: ReturnType<PaneNavigation['observe']>;
  return {
    capabilities: { version: '1', actions: navigation ? { writeValue, browseConceptRecords } : {} },
    read(access) {
      const state = {
        values: inspection.read(access?.token ?? ''),
        graph: 'unsupported',
        subscriptions: 'unsupported',
      };
      const next = JSON.stringify(state);
      const pane = navigation?.observe();
      if (next !== previous || pane?.context !== previousPane?.context || pane?.key !== previousPane?.key) {
        previous = next;
        previousPane = pane;
        sequence += 1;
      }
      return { revision: String(sequence), sequence, state };
    },
    async prepare(action, args, access) {
      if (!navigation || !access) {
        throw new Error('This pairing does not allow the requested action.');
      }
      if (action === 'browseConceptRecords') {
        const commit = navigation.prepareBrowse(browseLabel(args));
        return () => { signal?.throwIfAborted(); commit(); };
      }
      if (action !== 'writeValue') throw new Error('This pairing does not allow the requested action.');
      const value = (args as { value?: unknown } | null)?.value;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < minimumZoom || value > maximumZoom) {
        throw new Error('Zoom must be a number from 0.7 to 1.5.');
      }
      return inspection.prepareWrite(args, access.token);
    },
  };
}

export interface InspectionStatus {
  label: string;
  paired: boolean;
  writeActions: boolean;
  offers: { consumer: string; token: string }[];
}

export interface InspectionSession {
  accept(token: string): void;
  decline(token: string): void;
  read(): Observation;
}

export async function openInspection(
  signal: AbortSignal,
  navigation: PaneNavigation | undefined,
  update: (state: InspectionStatus) => void,
  disconnected: () => void,
): Promise<InspectionSession> {
  const configResponse = await fetch('/__assistance/config', { cache: 'no-store', signal });
  if (!configResponse.ok) {
    throw new Error('Inspection configuration is unavailable.');
  }
  const config = await configResponse.json();
  if (typeof config?.namespace !== 'string' || typeof config.directoryShare !== 'string') {
    throw new Error('Inspection configuration is invalid.');
  }

  const supplier = crypto.randomUUID();
  const generation = crypto.randomUUID();
  const routeResponse = await fetch('/__assistance/route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ generation }),
    signal,
  });
  if (!routeResponse.ok) {
    throw new Error('Could not allocate an inspection route.');
  }
  const route = await routeResponse.json();
  const socket = new URL('/__assistance/socket', window.location.href);
  socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
  if (typeof route?.share !== 'string' || route.nodeUrl !== socket.href) {
    throw new Error('Inspection route is invalid.');
  }
  signal.throwIfAborted();

  const label = `Gryth viewer · ${supplier.slice(0, 8)}`;
  const identity = { application: 'gyld-viewer', workspace: config.namespace, supplier, generation };
  const client = new GladeClient(loadSchema(ir), crypto.randomUUID());
  let ready = false;
  let closed = false;
  let binding: ReturnType<typeof bindAssistance> | undefined;
  let timer: number | undefined;
  let offDrop: (() => void) | undefined;

  function publishStatus() {
    if (ready && !closed) {
      update({ label, offers: host.pending(), paired: host.isPaired(), writeActions: navigation !== undefined });
    }
  }

  const provider = viewerProjection(navigation, signal);
  const localSnapshot = viewerProjection();
  const host = new AssistanceSupplier(identity, provider, {
    now: Date.now,
    id: () => crypto.randomUUID(),
    changed: publishStatus,
  }, { grantDurationMs: config.grantDurationMs });

  function close() {
    if (closed) {
      return;
    }
    closed = true;
    signal.removeEventListener('abort', close);
    window.clearInterval(timer);
    offDrop?.();
    host.enable(false);
    if (binding) {
      binding.close();
    } else {
      client.close();
    }
  }

  function drop() {
    if (closed) {
      return;
    }
    close();
    if (!signal.aborted) {
      disconnected();
    }
  }

  const publish = () => advertise(client, config.directoryShare, {
    version: 1n,
    identity,
    share: route.share,
    label,
    capabilities: json({ version: '1', actions: Object.keys(provider.capabilities.actions), graph: false, subscriptions: false }),
    expires: BigInt(Date.now() + 30_000),
  });

  signal.addEventListener('abort', close, { once: true });
  try {
    await client.connect(socket.href);
    signal.throwIfAborted();
    offDrop = client.onDrop(drop);
    await client.hello('owner');
    signal.throwIfAborted();
    binding = bindAssistance(client, route.share, host);
    await binding.ready;
    signal.throwIfAborted();
    host.enable(true);
    await publish();
    signal.throwIfAborted();
    ready = true;
    publishStatus();
    timer = window.setInterval(() => {
      publishStatus();
      void publish().catch(drop);
    }, 10_000);
    return {
      accept: token => host.accept(token),
      decline: token => host.decline(token),
      read: () => localSnapshot.read(),
    };
  } catch (error) {
    close();
    throw error;
  }
}
