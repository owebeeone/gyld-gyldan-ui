import { useEffect, useState } from 'react';

type Reply = { id: number; svg: string } | { id: number; error: string };
type Pending = { resolve: (svg: string) => void; reject: (error: unknown) => void };
type Preview = { url: string } | { error: string };
type PreviewProps = { source: string; label: string; editing?: boolean };

let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, Pending>();

function stopWorker(error: Error) {
  worker?.terminate();
  worker = undefined;
  for (const request of pending.values()) request.reject(error);
}

function graphvizWorker() {
  const renderer = new Worker(new URL('./graphviz/render.worker.ts', import.meta.url), { type: 'module' });
  renderer.onmessage = ({ data }: MessageEvent<Reply>) => {
    const request = pending.get(data.id);
    if ('svg' in data) request?.resolve(data.svg);
    else request?.reject(new Error(data.error));
  };
  renderer.onerror = () => {
    if (worker === renderer) stopWorker(new Error('The Graphviz renderer could not start.'));
  };
  return renderer;
}

async function renderSvg(source: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const renderer = worker ??= graphvizWorker();
  const id = ++nextId;
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => stopWorker(new Error('Graphviz took too long to render the diagram.')), 10_000);
    function cleanup() {
      window.clearTimeout(timer);
      pending.delete(id);
      signal.removeEventListener('abort', cancel);
    }
    function cancel() {
      cleanup();
      reject(signal.reason);
      if (worker === renderer && pending.size === 0) stopWorker(new Error('Graphviz rendering was cancelled.'));
    }
    pending.set(id, {
      resolve(svg) { cleanup(); resolve(svg); },
      reject(error) { cleanup(); reject(error); },
    });
    signal.addEventListener('abort', cancel, { once: true });
    renderer.postMessage({ id, source });
  });
}

function GraphvizImage({ source, label, editing = false }: PreviewProps) {
  const [preview, setPreview] = useState<Preview>();
  useEffect(() => {
    const request = new AbortController();
    let url: string | undefined;
    const timer = window.setTimeout(() => {
      void renderSvg(source, request.signal).then(svg => {
        if (request.signal.aborted) return;
        // Keep generated SVG in image context, separate from the viewer DOM.
        url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        setPreview({ url });
      }).catch(cause => {
        if (!request.signal.aborted) {
          setPreview({ error: cause instanceof Error ? cause.message : 'Could not render the diagram.' });
        }
      });
    }, editing ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      request.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, editing]);

  if (!preview) return <p className="gyld-meta" role="status">Rendering Graphviz diagram…</p>;
  if ('error' in preview) return <p className="gyld-graphviz-error" role="status">{preview.error}</p>;
  return <img className="gyld-graphviz-preview" alt={label} src={preview.url} />;
}

export function GraphvizPreview(props: PreviewProps) {
  return props.source.trim() ? <GraphvizImage key={props.source} {...props} /> : null;
}
