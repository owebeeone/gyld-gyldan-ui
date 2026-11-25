import { VIEWER_SESSION_HEADER } from './viewer-session';

export type WorkspaceView = 'documents' | 'folders' | 'folder-entries' | 'sessions' | 'concepts' | 'activity' | 'release';

export interface RequirementDraft {
  statement: string;
  acceptance_criteria: string;
  priority?: string;
}

export interface RequirementUpdate extends RequirementDraft {
  record_id: string;
  expected_revision: string;
  priority: string;
}

export interface SectionDiagramDraft {
  id?: string;
  format: 'graphviz-dot';
  source: string;
}

export interface DocumentSectionDraft {
  id?: string;
  section_number: string;
  title: string;
  body: string;
  diagrams: SectionDiagramDraft[];
}

export interface DocumentSectionEdit {
  expected_revision: string;
  items: DocumentSectionDraft[];
}

export type GyldRequest = {
  v: 1;
  op: 'task.create' | 'document.create' | 'task.update' | 'document.update'
    | 'task.get' | 'task.list' | 'task.history' | 'task.note' | 'task.transition'
    | 'document.get' | 'document.requirements' | 'document.sections' | 'workspace.get' | 'workspace.list'
    | 'handle.create' | 'handle.list' | 'record.provenance'
    | 'folder.create' | 'folder.move' | 'folder.remove' | 'command.status';
  args: Record<string, string | boolean | RequirementDraft[] | RequirementUpdate | DocumentSectionDraft[] | DocumentSectionEdit>;
  request_id?: string;
};

export type GyldSelection = { handleId: string | null; revision: number };
type RoutedRequest = GyldRequest & { handle_id?: string };

export class GyldCommandError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'GyldCommandError';
  }
}

type Envelope =
  | { v: 1; ok: true; result: unknown }
  | { v: 1; ok: false; error: { code: string; message: string } };
type StreamFrame = { type: 'ready'; streamId: string } | { type: 'reply'; id: string; reply: Envelope };

type Pending = {
  id: string;
  request: RoutedRequest;
  desktopId: number;
  selectionRevision: number;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
  timer: number;
};

const MAX_WAITING_COMMANDS = 16;
const MAX_FRAME_LENGTH = 2 * 1024 * 1024 + 4096;
const COMMAND_TIMEOUT = 35_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function unavailable() {
  return new GyldCommandError('unavailable', 'The Gyldan stream is unavailable.');
}

function interrupted(request: GyldRequest) {
  return request.request_id !== undefined
    ? new GyldCommandError('outcome_unknown', 'The stream closed before confirming the save.')
    : unavailable();
}

function replyError(frame: Envelope) {
  if (frame?.v === 1 && frame.ok === false && typeof frame.error?.code === 'string'
      && typeof frame.error.message === 'string') {
    return new GyldCommandError(frame.error.code, frame.error.message);
  }
  return undefined;
}

export async function selectionReply(response: Response): Promise<GyldSelection> {
  const value = await response.json().catch(() => undefined);
  if (!response.ok) {
    if (response.status === 401) {
      throw new GyldCommandError('unauthorized', 'Connect again to continue.');
    }
    throw replyError(value) ?? new GyldCommandError('unavailable', 'Could not load the active handle.');
  }
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.handleId !== null && (typeof value.handleId !== 'string' || !UUID.test(value.handleId)))) {
    throw new GyldCommandError('unavailable', 'The Gyldan gateway returned an invalid handle selection.');
  }
  return { handleId: value.handleId, revision: value.revision };
}

export class GyldStream {
  private readonly controller = new AbortController();
  private readonly ready: Promise<string>;
  private resolveReady!: (id: string) => void;
  private rejectReady!: (error: GyldCommandError) => void;
  private streamId?: string;
  private failure?: GyldCommandError;
  private pending?: Pending;
  private tail = Promise.resolve();
  private queued = 0;

  constructor(private readonly token: string | null, private readonly viewerSessionId: string) {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    void this.ready.catch(() => {});
    void this.read().catch(error => {
      this.close(error instanceof GyldCommandError ? error : unavailable());
    });
  }

  get closed() {
    return this.failure !== undefined;
  }

  close(error = unavailable()) {
    if (this.failure) {
      return;
    }
    this.failure = error;
    this.controller.abort();
    this.rejectReady(error);
    const pending = this.pending;
    if (pending) {
      this.release(pending);
      pending.reject(interrupted(pending.request));
    }
  }

  invoke<T>(request: RoutedRequest, desktopId: number, selectionRevision: number, signal: AbortSignal): Promise<T> {
    return this.enqueue(async streamId => await this.send(streamId, request, desktopId, selectionRevision) as T, signal);
  }

  selectHandle(handleId: string | null, desktopId: number, expectedRevision: number, signal: AbortSignal): Promise<GyldSelection> {
    return this.enqueue(async streamId => selectionReply(await fetch(`/api/gyld/selection?desktopId=${desktopId}`, {
      method: 'PUT',
      headers: {
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        'Content-Type': 'application/json',
        [VIEWER_SESSION_HEADER]: this.viewerSessionId,
      },
      body: JSON.stringify({ handleId, expectedRevision, streamId }),
      cache: 'no-store',
      signal: AbortSignal.any([this.controller.signal, signal, AbortSignal.timeout(COMMAND_TIMEOUT)]),
    })), signal);
  }

  private async enqueue<T>(action: (streamId: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.queued >= MAX_WAITING_COMMANDS) {
      throw new GyldCommandError('busy', 'Too many Gyldan commands are waiting.');
    }
    this.queued += 1;
    const result = this.tail.then(async () => {
      signal?.throwIfAborted();
      const streamId = await this.ready;
      signal?.throwIfAborted();
      if (this.failure) {
        throw this.failure;
      }
      return await action(streamId);
    });
    this.tail = result.then(() => {}, () => {});
    try {
      return await result;
    } finally {
      this.queued -= 1;
    }
  }

  private send(streamId: string, request: RoutedRequest, desktopId: number, selectionRevision: number) {
    const id = crypto.randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const timer = window.setTimeout(() => this.close(), COMMAND_TIMEOUT);
      const pending = { id, request, desktopId, selectionRevision, resolve, reject, timer };
      this.pending = pending;
      void this.submit(streamId, pending).catch(() => {
        if (this.pending === pending) {
          this.close();
        }
      });
    });
  }

  private async submit(streamId: string, pending: Pending) {
    const response = await fetch('/api/gyld/command', {
      method: 'POST',
      headers: {
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        'Content-Type': 'application/json',
        [VIEWER_SESSION_HEADER]: this.viewerSessionId,
      },
      body: JSON.stringify({
        streamId, id: pending.id, desktopId: pending.desktopId,
        selectionRevision: pending.selectionRevision, command: pending.request,
      }),
      cache: 'no-store',
      signal: this.controller.signal,
    });
    if (response.status === 202) {
      const acceptance = await response.json();
      if (this.pending === pending && (acceptance?.type !== 'queued' || acceptance.id !== pending.id)) {
        this.close();
      }
      return;
    }
    const error = replyError(await response.json());
    if (this.pending !== pending) {
      return;
    }
    if (!error) {
      this.close();
      return;
    }
    this.release(pending);
    if (error.code === 'stream_unavailable') {
      pending.reject(unavailable());
      this.close();
    } else {
      pending.reject(error);
    }
  }

  private release(pending: Pending) {
    window.clearTimeout(pending.timer);
    this.pending = undefined;
  }

  private receive(line: string) {
    const frame: StreamFrame = JSON.parse(line);
    if (this.streamId === undefined) {
      if (frame?.type !== 'ready' || !UUID.test(frame.streamId)) {
        throw unavailable();
      }
      this.streamId = frame.streamId;
      this.resolveReady(frame.streamId);
      return;
    }
    const pending = this.pending;
    if (frame?.type !== 'reply' || !pending || frame.id !== pending.id) {
      throw unavailable();
    }
    const error = replyError(frame.reply);
    if (error) {
      this.release(pending);
      pending.reject(error);
    } else if (frame.reply?.v === 1 && frame.reply.ok === true && 'result' in frame.reply) {
      this.release(pending);
      pending.resolve(frame.reply.result);
    } else {
      throw unavailable();
    }
  }

  private async read() {
    const response = await fetch('/api/gyld/stream', {
      headers: {
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        [VIEWER_SESSION_HEADER]: this.viewerSessionId,
      },
      cache: 'no-store',
      signal: this.controller.signal,
    });
    if (response.status === 401) {
      throw new GyldCommandError('unauthorized', 'Connect again to continue.');
    }
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
      throw unavailable();
    }
    const reader = response.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
    let partial = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        partial += chunk.value;
        let end = partial.indexOf('\n');
        while (end !== -1) {
          if (end > MAX_FRAME_LENGTH) {
            throw unavailable();
          }
          this.receive(partial.slice(0, end));
          partial = partial.slice(end + 1);
          end = partial.indexOf('\n');
        }
        if (partial.length > MAX_FRAME_LENGTH) {
          throw unavailable();
        }
      }
    } finally {
      reader.releaseLock();
    }
    this.close();
  }
}
