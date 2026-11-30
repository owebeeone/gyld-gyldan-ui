import { GladeClient } from '@gyld-direct/client';
import { loadSchema } from '@gyld-direct/schema-loader';
import schema from '@gyld-direct/schema';
import { TransientChannelSession } from '@gyld-direct/glial';
import { boot } from './boot';
import { directCatalogFactory, type ViewerLaunch } from './direct-catalog';

const root = document.querySelector<HTMLElement>('#root');
const node = document.querySelector<HTMLMetaElement>('meta[name="gyldan-glade-node"]')?.content;
const launchMeta = document.querySelector<HTMLMetaElement>('meta[name="gyldan-viewer-launch"]');
const launch = launchMeta?.content;
launchMeta?.remove();

function connect(root: HTMLElement, node: string, provision: Uint8Array | ViewerLaunch) {
  const url = new URL(node);
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/'
      || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter the loopback Glade WebSocket, such as ws://127.0.0.1:5177/.');
  }
  const index = loadSchema(schema);
  const open = directCatalogFactory(url.href, 'ws-gyldan', provision,
    () => new GladeClient(index, crypto.randomUUID()),
    carrier => new TransientChannelSession(carrier));
  return boot(root, open);
}

if (root && launch) {
  root.textContent = 'Connecting to Glade…';
  void (async () => {
    if (!node || !/^[A-Za-z0-9_-]{75}$/.test(launch)) {
      throw new Error('Open this address directly in your browser to connect to Gyldan.');
    }
    const bytes = Uint8Array.from(atob(launch.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0));
    await connect(root, node, { metadata: bytes.slice(0, 24), secret: bytes.slice(24) });
    bytes.fill(0);
  })().catch(failure => {
    root.textContent = failure instanceof Error ? failure.message : String(failure);
    root.setAttribute('role', 'alert');
  });
} else if (root) {
  root.innerHTML = `
    <main class="gyld-view gyld-direct-connect">
      <header class="gyld-view-header"><h1>Gyld on Gyldan</h1></header>
      <div class="gyld-view-body">
        <form class="gyld-record-form">
          <label>Glade WebSocket <input name="node" type="url" required></label>
          <label>Viewer key file <input name="viewer-key" type="file" accept=".key" required></label>
          <div class="gyld-actions"><button type="submit">Connect to Glade</button></div>
          <p role="alert" hidden></p>
        </form>
      </div>
    </main>`;
  const form = root.querySelector('form')!;
  const address = form.elements.namedItem('node') as HTMLInputElement;
  const picker = form.elements.namedItem('viewer-key') as HTMLInputElement;
  const submit = form.querySelector('button')!;
  const error = form.querySelector('[role="alert"]')! as HTMLElement;
  if (node) {
    address.value = node;
    address.readOnly = true;
  } else {
    address.placeholder = 'ws://127.0.0.1:5177/';
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    try {
      const file = picker.files?.[0];
      if (file?.size !== 32) throw new Error('Choose the 32-byte viewer key provided by the local launcher.');
      const key = new Uint8Array(await file.arrayBuffer());
      picker.value = '';
      await connect(root, address.value, key);
    } catch (failure) {
      error.textContent = failure instanceof Error ? failure.message : String(failure);
      error.hidden = false;
      submit.disabled = false;
    }
  });
}
