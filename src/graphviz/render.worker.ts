import { instance } from '@viz-js/viz';

let graphviz: ReturnType<typeof instance> | undefined;

self.addEventListener('message', async ({ data }: MessageEvent<{ id: number; source: string }>) => {
  const { id, source } = data;
  try {
    graphviz ??= instance();
    const viz = await graphviz;
    const svg = viz.renderString(source, { format: 'svg' });
    self.postMessage({ id, svg });
  } catch (cause) {
    self.postMessage({ id, error: cause instanceof Error ? cause.message : 'Graphviz could not render this diagram.' });
  }
});
