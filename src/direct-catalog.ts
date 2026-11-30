import { CatalogChannelUnavailable, GyldCommandError } from './catalog-command-error.ts';
import type { GyldRequest, GyldSelection } from './live-stream.ts';

// The Glial transient channel capability. The launcher supplies its connected
// Glade session, the route, and the independent viewer application key.
interface Channel {
  send(data: Uint8Array): void;
  receive(): Promise<Uint8Array>;
  close(): void;
}
interface Channels {
  open(route: { share: string; gladeId: string }, signal: AbortSignal): Channel;
}
interface Carrier {
  connect(url: string): Promise<void>;
  hello(): Promise<void>;
  close(): void;
  onSessionEnd(listener: () => void): () => void;
}

export interface ViewerLaunch {
  metadata: Uint8Array;
  secret: Uint8Array;
}

interface ViewerCredential {
  metadata: Uint8Array;
  key: CryptoKey;
}

/** The host supplies the node and credential. The carrier and Glial session
 * are injected by the renderer composition that owns those dependencies. */
export function directCatalogFactory<C extends Carrier>(
  node: string, share: string, provision: Uint8Array | ViewerLaunch, createCarrier: () => C,
  createChannels: (carrier: C) => Channels & { close(): void },
) {
  let credential: Uint8Array | ViewerLaunch | ViewerCredential = provision;
  return async (sessionId: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const carrier = createCarrier();
    const ended = new AbortController();
    let channels: (Channels & { close(): void }) | undefined;
    const detach = carrier.onSessionEnd(close);
    function close() {
      if (ended.signal.aborted) return;
      signal.removeEventListener('abort', close);
      detach();
      ended.abort();
      channels?.close();
      carrier.close();
    }
    signal.addEventListener('abort', close, { once: true });
    try {
      await carrier.connect(node);
      await carrier.hello();
      ended.signal.throwIfAborted();
      channels = createChannels(carrier);
      if (!(credential instanceof Uint8Array) && 'secret' in credential) {
        credential = await redeemLaunch(channels, share, credential, ended.signal);
      }
      return { catalog: new DirectCatalogSession(channels, share, credential, sessionId, ended.signal), ended: ended.signal, close };
    } catch (error) {
      close();
      throw error;
    }
  };
}

export interface DirectCatalogMount {
  mountId: string;
  label: string;
  roles: Array<{ id: string; label: string }>;
  workspaceWatch: boolean;
  conceptsWatch: boolean;
  historySubscriptions?: boolean;
}

type HistoryResult = Record<string, unknown>;
type HistoryEvent = { page: HistoryResult } | { error: unknown };
type AuthenticatedChannel = { channel: Channel; context: Uint8Array; auth: ChannelAuthentication };

const nonceKey = (nonce: Uint8Array) => [...nonce].join(',');

class HistoryChannel {
  private readonly listeners = new Map<string, (event: HistoryEvent) => void>();
  private readonly lifetime = new AbortController();
  private readonly link: Promise<AuthenticatedChannel>;
  private users = 0;

  constructor(connect: (signal: AbortSignal) => Promise<AuthenticatedChannel>, signal: AbortSignal) {
    this.link = connect(AbortSignal.any([signal, this.lifetime.signal]));
    void this.receive();
  }

  get closed() { return this.lifetime.signal.aborted; }

  async *subscribe(body: object, unsubscribe: object, id: string, signal: AbortSignal) {
    this.users++;
    let listener: string | undefined;
    let event: HistoryEvent | undefined;
    let notify = () => {};
    const stop = () => {
      if (listener) this.listeners.delete(listener);
      notify();
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      const { channel, context, auth } = await this.link;
      const { nonce, frame } = await auth.request(context, body);
      signal.throwIfAborted();
      this.lifetime.signal.throwIfAborted();
      listener = nonceKey(nonce);
      this.listeners.set(listener, next => {
        event = next;
        notify();
      });
      channel.send(frame);
      while (!signal.aborted) {
        if (!event) await new Promise<void>(resolve => { notify = resolve; });
        signal.throwIfAborted();
        const next = event as HistoryEvent;
        event = undefined;
        if ('error' in next) throw next.error;
        if (next.page.subscription !== id || typeof next.page.version !== 'string'
            || !Array.isArray(next.page.events)
            || (next.page.next_after !== null && typeof next.page.next_after !== 'string')) {
          throw openFailure();
        }
        yield next.page;
      }
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
      this.users--;
      if (!this.users) {
        this.lifetime.abort();
        void this.link.then(link => link.channel.close(), () => {});
      } else if (listener && !this.closed) {
        const { channel, context, auth } = await this.link;
        const { frame } = await auth.request(context, unsubscribe);
        if (!this.closed) channel.send(frame);
      }
    }
  }

  private async receive() {
    try {
      const { channel, context, auth } = await this.link;
      while (!this.closed) {
        const wire = await channel.receive();
        const nonce = wire.slice(0, 32);
        const key = nonceKey(nonce);
        const listener = this.listeners.get(key);
        if (!listener) continue;
        let event: HistoryEvent;
        try {
          event = { page: await auth.reply(context, nonce, wire) as HistoryResult };
        } catch (error) {
          event = { error };
        }
        if (this.listeners.get(key) === listener) listener(event);
      }
    } catch (error) {
      this.lifetime.abort(error);
      for (const listener of this.listeners.values()) listener({ error });
    } finally {
      void this.link.then(link => link.channel.close(), () => {});
    }
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const base = encoder.encode('gyldan.api/v1\0');
const stream = encoder.encode('stream\0');
const open = encoder.encode('open');
const launchHeader = encoder.encode('viewer-launch/v1\0');
const resumeHeader = encoder.encode('viewer-resume/v1\0');
const sessionKey = encoder.encode('gyldan.viewer/session/v1\0');
const MAX_REQUEST = 1024 * 1024;
const VIEWER_ENVELOPE_BYTES = 256;
const MAX_RESPONSE = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function join(...parts: Uint8Array[]) {
  const output = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function openFailure() {
  return new CatalogChannelUnavailable();
}

function importKey(key: Uint8Array) {
  return crypto.subtle.importKey('raw', new Uint8Array(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function redeemLaunch(channels: Channels, share: string, launch: ViewerLaunch, signal: AbortSignal): Promise<ViewerCredential> {
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  const grant = await importKey(launch.secret);
  const auth = new ChannelAuthentication(grant, share, join(launchHeader, launch.metadata));
  const channel = channels.open({ share, gladeId: 'gyldan.api' }, lifetime);
  try {
    const { challenge } = await auth.greet(channel, lifetime);
    const derived = new Uint8Array(await crypto.subtle.sign('HMAC', grant, join(sessionKey, challenge)));
    const key = await importKey(derived);
    derived.fill(0);
    launch.secret.fill(0);
    return { metadata: launch.metadata, key };
  } finally {
    channel.close();
  }
}

class ChannelAuthentication {
  private readonly share: Uint8Array;
  constructor(private readonly key: CryptoKey, share: string, private readonly header?: Uint8Array) {
    const name = encoder.encode(share);
    const length = new Uint8Array(8);
    new DataView(length.buffer).setBigUint64(0, BigInt(name.length));
    this.share = join(length, name);
  }

  private message(context: Uint8Array, direction: string, nonce: Uint8Array, body: Uint8Array) {
    return join(context, encoder.encode(direction + '\0'), this.share, nonce, body);
  }

  private async signed(context: Uint8Array, direction: string, nonce: Uint8Array, body: Uint8Array) {
    const tag = new Uint8Array(await crypto.subtle.sign('HMAC', this.key, this.message(context, direction, nonce, body)));
    return join(nonce, tag, body);
  }

  private async verified(context: Uint8Array, direction: string, nonce: Uint8Array, wire: Uint8Array, max: number) {
    if (wire.length <= 64 || wire.length > 64 + max || nonce.some((byte, index) => wire[index] !== byte)) {
      throw openFailure();
    }
    const body = wire.slice(64);
    if (!await crypto.subtle.verify('HMAC', this.key, wire.slice(32, 64), this.message(context, direction, nonce, body))) {
      throw openFailure();
    }
    return body;
  }

  async greet(channel: Channel, signal: AbortSignal) {
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const greeting = await this.signed(base, 'channel-open', nonce, open);
    signal.throwIfAborted();
    channel.send(this.header ? join(this.header, greeting) : greeting);
    const challenge = await this.verified(base, 'channel-ready', nonce, await channel.receive(), 32);
    if (challenge.length !== 32) throw openFailure();
    return { context: join(base, stream, nonce, challenge), challenge };
  }

  async request(context: Uint8Array, value: object) {
    const body = encoder.encode(JSON.stringify(value));
    if (body.length > MAX_REQUEST + VIEWER_ENVELOPE_BYTES) {
      throw new GyldCommandError('request_too_large', 'Commands are limited to 1 MiB of JSON.');
    }
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    return { nonce, frame: await this.signed(context, 'request', nonce, body) };
  }

  async reply(context: Uint8Array, nonce: Uint8Array, wire: Uint8Array): Promise<unknown> {
    const body = await this.verified(context, 'response', nonce, wire, MAX_RESPONSE);
    const reply = JSON.parse(decoder.decode(body));
    if (reply?.v === 1 && reply.ok === false && typeof reply.error?.code === 'string'
        && typeof reply.error.message === 'string') {
      throw new GyldCommandError(reply.error.code, reply.error.message);
    }
    if (reply?.v !== 1 || reply.ok !== true || !reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result)) {
      throw openFailure();
    }
    return reply.result;
  }
}

function selection(result: unknown): GyldSelection {
  const value = result as GyldSelection;
  if (!Number.isSafeInteger(value.revision) || value.revision < 0
      || (value.handleId !== null && (typeof value.handleId !== 'string' || !UUID.test(value.handleId)))) {
    throw openFailure();
  }
  return { handleId: value.handleId, revision: value.revision };
}

export class DirectCatalogSession {
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private readonly auth: Promise<ChannelAuthentication>;
  private history?: HistoryChannel;

  constructor(private readonly channels: Channels, private readonly share: string, credential: Uint8Array | ViewerCredential,
              private readonly sessionId: string, private readonly ended = new AbortController().signal) {
    if (credential instanceof Uint8Array) {
      if (credential.length !== 32) throw new Error('The Gyldan viewer key must contain 32 bytes.');
      this.auth = importKey(credential).then(secret => new ChannelAuthentication(secret, share));
    } else {
      this.auth = Promise.resolve(new ChannelAuthentication(credential.key, share, join(resumeHeader, credential.metadata)));
    }
  }

  async selection(desktopId: number, signal?: AbortSignal): Promise<GyldSelection> {
    return selection(await this.call(desktopId, { op: 'viewer.selection.get' }, false, signal));
  }

  async mount(desktopId: number, signal?: AbortSignal): Promise<DirectCatalogMount> {
    const result = await this.call(desktopId, { op: 'viewer.mount.get' }, false, signal) as DirectCatalogMount;
    if (typeof result.mountId !== 'string' || !/^[0-9a-f]{64}$/.test(result.mountId) || typeof result.label !== 'string'
        || !Array.isArray(result.roles)
        || result.roles.some(role => typeof role?.id !== 'string' || !UUID.test(role.id) || typeof role.label !== 'string')
        || typeof result.workspaceWatch !== 'boolean' || typeof result.conceptsWatch !== 'boolean') {
      throw openFailure();
    }
    return result;
  }

  async selectHandle(desktopId: number, revision: number, handleId: string | null, signal?: AbortSignal): Promise<GyldSelection> {
    return selection(await this.call(desktopId, { op: 'viewer.selection.set', revision, handle_id: handleId }, false, signal));
  }

  async invoke<T>(desktopId: number, revision: number, command: GyldRequest & { handle_id?: string }, signal?: AbortSignal) {
    return await this.call(desktopId, { op: 'viewer.command', revision, command }, command.request_id !== undefined, signal) as T;
  }

  async *watchSelection(desktopId: number, revision: number, signal: AbortSignal): AsyncIterable<GyldSelection> {
    for await (const update of this.watch('selection', desktopId, revision, signal)) yield selection(update);
  }

  watchHistory(desktopId: number, revision: number, recordId: string, signal: AbortSignal) {
    if (!this.history || this.history.closed) this.history = new HistoryChannel(signal => this.connect(signal), this.ended);
    const id = crypto.randomUUID();
    return this.history.subscribe(
      this.scoped(desktopId, { op: 'viewer.history.subscribe', revision, subscription: id, record_id: recordId }),
      this.scoped(desktopId, { op: 'viewer.history.unsubscribe', subscription: id }), id, signal,
    );
  }

  async *watch(kind: 'workspace' | 'concepts' | 'selection', desktopId: number, revision: number, signal: AbortSignal) {
    const link = await this.connect(signal);
    try {
      const { nonce, frame } = await link.auth.request(link.context, this.scoped(desktopId, { op: 'viewer.watch', kind, revision }));
      signal.throwIfAborted();
      link.channel.send(frame);
      while (!signal.aborted) {
        const reply = await link.auth.reply(link.context, nonce, await link.channel.receive());
        signal.throwIfAborted();
        yield reply as Record<string, unknown>;
      }
    } finally {
      link.channel.close();
    }
  }

  private scoped(desktopId: number, body: object) {
    return { v: 1, session_id: this.sessionId, desktop_id: desktopId, ...body };
  }

  private async connect(signal: AbortSignal) {
    const auth = await this.auth;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(openFailure()), 5_000);
    const lifetime = AbortSignal.any([signal, deadline.signal]);
    let channel: Channel | undefined;
    try {
      channel = this.channels.open({ share: this.share, gladeId: 'gyldan.api' }, lifetime);
      const { context } = await auth.greet(channel, lifetime);
      return { channel, context, auth };
    } catch (error) {
      channel?.close();
      signal.throwIfAborted();
      throw error instanceof GyldCommandError ? error : openFailure();
    } finally {
      clearTimeout(timer);
    }
  }

  private async call(desktopId: number, body: object, write: boolean, signal?: AbortSignal) {
    if (this.queued >= 16) throw new GyldCommandError('busy', 'Too many Gyldan commands are waiting.');
    this.queued++;
    const work = this.tail.then(async () => {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(35_000);
      const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const link = await this.connect(lifetime);
      let sent = false;
      try {
        const { nonce, frame } = await link.auth.request(link.context, this.scoped(desktopId, body));
        lifetime.throwIfAborted();
        link.channel.send(frame);
        sent = true;
        return await link.auth.reply(link.context, nonce, await link.channel.receive());
      } catch (error) {
        if (sent && write && (!(error instanceof GyldCommandError) || error.code === 'unavailable')) {
          throw new GyldCommandError('outcome_unknown', 'The channel closed before confirming the save.');
        }
        throw error;
      } finally {
        link.channel.close();
      }
    });
    this.tail = work.catch(() => {});
    try {
      return await work;
    } finally {
      this.queued--;
    }
  }
}
