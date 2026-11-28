type Titled = { title?: string } | undefined;
type Labelled = { label?: string } | undefined;

/** Pane subtitle naming the handle the pane reads, as the Task and Document panes do. */
export function ScopeTitle({ project, handle }: { project: Titled; handle: Labelled }) {
  const text = handle?.label ?? project?.title;
  if (!text) {
    return null;
  }
  return <p>{text}</p>;
}
