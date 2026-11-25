interface FolderMember {
  id: string;
  kind?: string | null;
  concept?: string | null;
}

const documentLabels: Record<string, string> = {
  Document: 'Documents', SectionedDocument: 'Documents', RequirementsDocument: 'Requirements', Design: 'Designs',
  PlanDocument: 'Plans', InstructionsDocument: 'Instructions', NoteDocument: 'Notes',
};
const kindLabels: Record<string, string> = {
  folder: 'Folders', handle: 'Handles', lens: 'Lenses', role: 'Roles',
  session: 'Sessions', task: 'Tasks', artifact: 'Artifacts',
};

export function folderMemberType(item: FolderMember): string | undefined {
  if (item.kind === 'document') {
    return item.concept ? documentLabels[item.concept] ?? item.concept : 'Documents';
  }
  if (item.kind === 'artifact' && item.concept) {
    return item.concept === 'DocumentTemplate' ? 'Document templates'
      : item.concept === 'Artifact' ? 'Artifacts' : item.concept;
  }
  return item.kind ? kindLabels[item.kind] : undefined;
}

export async function readFolderResults<T extends FolderMember>(
  read: (after?: string) => Promise<{ items: T[]; next_after: string | null; folder_title?: string | null }>,
  type: string,
  signal: AbortSignal,
) {
  const items = new Map<string, T>();
  const cursors = new Set<string>();
  let after: string | undefined;
  let folderTitle: string | null | undefined;
  do {
    signal.throwIfAborted();
    const page = await read(after);
    signal.throwIfAborted();
    folderTitle = page.folder_title ?? folderTitle;
    for (const item of page.items) {
      if (folderMemberType(item) === type) {
        items.set(item.id, item);
      }
    }
    after = page.next_after ?? undefined;
    if (after && cursors.has(after)) {
      throw new Error('The folder list repeated a page.');
    }
    if (after) {
      cursors.add(after);
    }
  } while (after);
  return { items: [...items.values()], folderTitle };
}

export function canSplitFolderResults(paneHeight: number, contentHeight: number, occluded: boolean, split: boolean) {
  // Keep useful space for both the graph (including its header) and results.
  return !occluded && !split && paneHeight >= 560 && contentHeight + 16 <= paneHeight / 2;
}

interface AreaNode {
  id: string;
  direction?: 'row' | 'column';
  children?: AreaNode[];
}

export function hasVerticalSplit(node: AreaNode, area: string): boolean {
  if (node.id === area) {
    return false;
  }
  for (const child of node.children ?? []) {
    if (child.id === area || containsArea(child, area)) {
      return node.direction === 'column' || hasVerticalSplit(child, area);
    }
  }
  return false;
}

function containsArea(node: AreaNode, area: string): boolean {
  return node.id === area || (node.children?.some(child => containsArea(child, area)) ?? false);
}
