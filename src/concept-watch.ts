import { useCallback, useEffect, useState } from 'react';
import type { ConceptGraphItem } from './concept-graph';
import { GyldCommandError } from './live-stream';
import type { RecordPresence } from './record-handles';

type Presence = RecordPresence & { id: string };
type Frame =
  | { type: 'snapshot'; version: string; items: ConceptGraphItem[] }
  | { type: 'delta'; fromVersion: string; version: string; items: ConceptGraphItem[]; removed: string[] }
  | { type: 'provenance'; version: string; items: Presence[] };

export type WatchConcepts = (consume: (frame: Frame) => void, signal: AbortSignal) => Promise<void>;

const maxFrame = 2 * 1024 * 1024 + 4096;
const invalid = () => new GyldCommandError('unavailable', 'The Concepts stream returned an invalid update.');

export async function readConceptWatch(response: Response, revision: number, consume: (frame: Frame) => void) {
  if (!response.ok) {
    const message = await response.json().catch(() => undefined);
    throw new GyldCommandError(message?.error?.code ?? 'unavailable',
      message?.error?.message ?? 'The Concepts stream is unavailable.');
  }
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) throw invalid();
  const reader = response.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
  let partial = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      partial += chunk.value;
      for (let end = partial.indexOf('\n'); end !== -1; end = partial.indexOf('\n')) {
        if (end > maxFrame) throw invalid();
        const frame = JSON.parse(partial.slice(0, end));
        partial = partial.slice(end + 1);
        if (!frame || frame.selectionRevision !== revision) throw invalid();
        if (frame.type === 'error') throw new GyldCommandError(frame.code, frame.message);
        if (typeof frame.version !== 'string' || !Array.isArray(frame.items) ||
            !frame.items.every((item: { id?: unknown } | null) => typeof item?.id === 'string')) throw invalid();
        if (frame.type === 'snapshot' || frame.type === 'provenance' ||
            (frame.type === 'delta' && typeof frame.fromVersion === 'string' && Array.isArray(frame.removed) &&
              frame.removed.every((id: unknown) => typeof id === 'string'))) consume(frame);
        else throw invalid();
      }
      if (partial.length > maxFrame) throw invalid();
    }
    throw new GyldCommandError('unavailable', 'The Concepts stream closed.');
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

interface WatchState {
  watch?: WatchConcepts;
  items?: ConceptGraphItem[];
  error?: string;
}

export function useConceptWatch(watch?: WatchConcepts) {
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<WatchState>({});
  const refresh = useCallback(() => retry(sequence => sequence + 1), []);
  useEffect(() => {
    if (!watch) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryDelay = 250;
    async function run(activeWatch: WatchConcepts) {
      let version: string | undefined;
      const graph = new Map<string, ConceptGraphItem>();
      const publish = (presence?: Map<string, Presence>) => {
        setState({ watch: activeWatch, items: [...graph.values()].map(item => ({ ...item, ...presence?.get(item.id) })) });
      };
      try {
        await activeWatch(frame => {
          controller.signal.throwIfAborted();
          if (frame.type === 'snapshot') {
            graph.clear();
            for (const item of frame.items) graph.set(item.id, item);
            version = frame.version;
            retryDelay = 250;
            publish();
          } else if (version === undefined) {
            throw invalid();
          } else if (frame.type === 'delta') {
            if (frame.fromVersion !== version) throw invalid();
            for (const id of frame.removed) graph.delete(id);
            for (const item of frame.items) graph.set(item.id, item);
            version = frame.version;
            publish();
          } else if (frame.version === version) {
            publish(new Map(frame.items.map(item => [item.id, item])));
          }
        }, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof GyldCommandError && ['unauthorized', 'selection_changed', 'unavailable_handle', 'invalid_request'].includes(error.code)) {
          setState({ watch: activeWatch, error: error.message });
          return;
        }
        setState(previous => ({ watch: activeWatch, items: previous.watch === activeWatch ? previous.items : undefined,
          error: 'Reconnecting to the Concepts stream…' }));
        timer = setTimeout(() => void run(activeWatch), retryDelay);
        retryDelay = Math.min(retryDelay * 2, 4000);
      }
    }
    void run(watch);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [watch, attempt]);
  const current = state.watch === watch ? state : undefined;
  return { items: current?.items, error: current?.error, busy: !!watch && !current?.items && !current?.error, refresh };
}
