import { DESKTOP_ZOOM } from '@grythjs/desktop';
import { grok } from '@grythjs/plugin-api';
import { GladeClient } from '@gyld-assistance/client';
import { loadSchema } from '@gyld-assistance/loader';
import ir from '@gyld-assistance/schema';
import { AssistanceSupplier, json, type Observation, type Provider } from '@owebeeone/glial-runtime/assistance';
import { advertise, bindAssistance } from '@owebeeone/glial-runtime/assistance/glade';
import { GripAssistance, type ValueLocation } from '@owebeeone/glial-runtime/assistance/grip';

const scalarGrips = new Set(['Doc.WorkspaceName', 'Desktop.Current', 'Desktop.FocusedWindow', DESKTOP_ZOOM.name]);
const locationFields = new Set(['handleId', 'recordId', 'revision', 'mountId', 'create']);
const minimumZoom = 0.7;
const maximumZoom = 1.5;
const writeValue = {
  type: 'object',
  properties: {
    ref: { type: 'string' },
    value: { type: 'number', minimum: minimumZoom, maximum: maximumZoom },
  },
  required: ['ref', 'value'],
  additionalProperties: false,
};

function exposed({ grip, path }: ValueLocation) {
  if (scalarGrips.has(grip)) {
    return path.length === 0;
  }
  if (grip === 'Gyld.ViewLocation') {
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

function viewerProjection(zoomWrites: boolean): Provider {
  const inspection = new GripAssistance(grok, {
    id: () => crypto.randomUUID(),
    exclude: location => !exposed(location),
    readonly: ({ grip, role, path }) => !zoomWrites || grip !== DESKTOP_ZOOM.name || role !== 'owner' || path.length !== 0,
  });
  let sequence = 0;
  let previous = '';
  return {
    capabilities: { version: '1', actions: zoomWrites ? { writeValue } : {} },
    read(access) {
      const state = {
        values: inspection.read(access?.token ?? ''),
        graph: 'unsupported',
        subscriptions: 'unsupported',
      };
      const next = JSON.stringify(state);
      if (next !== previous) {
        previous = next;
        sequence += 1;
      }
      return { revision: String(sequence), sequence, state };
    },
    async prepare(action, args, access) {
      if (!zoomWrites || action !== 'writeValue' || !access) {
        throw new Error('This pairing does not allow the requested action.');
      }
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
  zoomWrites: boolean;
  offers: { consumer: string; token: string }[];
}

export interface InspectionSession {
  accept(token: string): void;
  decline(token: string): void;
  read(): Observation;
}

export async function openInspection(
  signal: AbortSignal,
  zoomWrites: boolean,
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
      update({ label, offers: host.pending(), paired: host.isPaired(), zoomWrites });
    }
  }

  const provider = viewerProjection(zoomWrites);
  const localSnapshot = viewerProjection(false);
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
