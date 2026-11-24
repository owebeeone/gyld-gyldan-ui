import { useEffect, useId, useMemo, useState, type CSSProperties, type DragEvent } from 'react';
import { hasFolderDrag, readFolderDrag } from './folder-drag';
import { GraphMenu, type GraphMenuAction, type GraphMenuTarget } from './graph-menu';
import { RecordHandles, type RecordPresence } from './record-handles';
import './handle-explorer.css';

export interface FolderContentCount {
  label: string;
  count: number;
}

export interface FolderGraphNode extends RecordPresence {
  id: string;
  label: string;
  parentIds: string[];
  counts: FolderContentCount[];
}

interface PositionedFolder {
  folder: FolderGraphNode;
  x: number;
  y: number;
  depth: number;
  height: number;
}

const column = 14;
const rowGap = 3;
const padding = 1.5;
const cardHeight = 4;
const countHeight = 1.2;

function layoutFolders(folders: FolderGraphNode[]) {
  const ordered = [...folders].sort((a, b) =>
    a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const ids = new Set(ordered.map(folder => folder.id));
  const parentCount = new Map<string, number>();
  const children = new Map<string, FolderGraphNode[]>();
  const parents = new Map<string, string[]>();
  for (const folder of ordered) {
    const visibleParents = [...new Set(folder.parentIds)].filter(id => ids.has(id));
    parents.set(folder.id, visibleParents);
    parentCount.set(folder.id, visibleParents.length);
    for (const parentId of visibleParents) {
      const siblings = children.get(parentId) ?? [];
      siblings.push(folder);
      children.set(parentId, siblings);
    }
  }

  const queue = ordered.filter(folder => parentCount.get(folder.id) === 0);
  const levels: FolderGraphNode[][] = [];
  const depthById = new Map<string, number>();
  const placed = new Set<string>();
  let firstUnplaced = 0;
  for (let processed = 0; processed < ordered.length; processed++) {
    if (processed === queue.length) {
      // Old catalogues can contain cycles. Start another level traversal
      // without hiding any of the edges back to an already placed folder.
      while (placed.has(ordered[firstUnplaced].id)) {
        firstUnplaced++;
      }
      queue.push(ordered[firstUnplaced]);
    }
    const folder = queue[processed];
    const depth = depthById.get(folder.id) ?? 0;
    (levels[depth] ??= []).push(folder);
    placed.add(folder.id);
    for (const child of children.get(folder.id) ?? []) {
      if (placed.has(child.id)) {
        continue;
      }
      depthById.set(child.id, Math.max(depth + 1, depthById.get(child.id) ?? 0));
      const remaining = (parentCount.get(child.id) ?? 0) - 1;
      parentCount.set(child.id, remaining);
      if (remaining === 0) {
        queue.push(child);
      }
    }
  }

  const columns = levels.reduce((count, level) => Math.max(count, level.length), 1);
  const width = columns * column + 2 * padding;
  const nodes: PositionedFolder[] = [];
  let top = padding;
  for (const [depth, level] of levels.entries()) {
    let tallest = cardHeight;
    for (const [index, folder] of level.entries()) {
      const height = cardHeight + folder.counts.length * countHeight + (folder.present_in?.length ? 2 : 0);
      nodes.push({ folder, x: padding + (index + 0.5) * column, y: top, depth, height });
      tallest = Math.max(tallest, height);
    }
    top += tallest + rowGap;
  }
  const height = Math.max(9, top + padding - rowGap);
  const positions = new Map(nodes.map(node => [node.folder.id, node]));
  return { nodes, parents, positions, width, height };
}

function pathBetween(parent: PositionedFolder, child: PositionedFolder, width: number) {
  const start = parent.y + parent.height;
  if (child.depth === parent.depth + 1) {
    const middle = (start + child.y) / 2;
    return `M ${parent.x},${start} C ${parent.x},${middle} ${child.x},${middle} ${child.x},${child.y}`;
  }
  // Relationships that skip rows or run backwards use the outer gutter
  // so the connecting line stays visible around intervening cards.
  const bottom = start + 0.75;
  const top = child.y - 0.75;
  const gutter = width - padding / 2;
  return `M ${parent.x},${start} L ${parent.x},${bottom} H ${gutter} V ${top} H ${child.x} V ${child.y}`;
}

export function FolderGraph({
  nodes, busy, activeId, mountId, writable, onOpen, onOpenType, onCreateSubfolder, onRemoveFolder, onFileEntry,
}: {
  nodes: FolderGraphNode[];
  busy: boolean;
  activeId?: string;
  mountId?: string;
  writable: boolean;
  onOpen: (id: string) => void;
  onOpenType: (id: string, type: string) => void;
  onCreateSubfolder: (id: string) => void;
  onRemoveFolder: (id: string) => void;
  onFileEntry: (folderId: string, entryId: string, fromFolderId?: string) => void;
}) {
  const layout = useMemo(() => layoutFolders(nodes), [nodes]);
  const menuId = useId();
  const [menu, setMenu] = useState<GraphMenuTarget>();
  const [dropTarget, setDropTarget] = useState<string>();
  const canDrop = writable && Boolean(mountId);
  const openMenu = menu && layout.positions.has(menu.id) ? menu : undefined;
  useEffect(() => {
    if (menu && !openMenu) {
      setMenu(undefined);
    }
  }, [menu, openMenu]);

  function showMenu(folder: FolderGraphNode, button: HTMLButtonElement, x: number, y: number) {
    setMenu({ id: folder.id, label: folder.label, button, x, y });
  }

  function dragOver(event: DragEvent<HTMLElement>, folderId: string) {
    if (!canDrop || !hasFolderDrag(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === 'move' ? 'move' : 'copy';
    setDropTarget(folderId);
  }

  function dragLeave(event: DragEvent<HTMLElement>, folderId: string) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setDropTarget(current => current === folderId ? undefined : current);
  }

  function drop(event: DragEvent<HTMLElement>, folderId: string) {
    if (!hasFolderDrag(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(undefined);
    const payload = readFolderDrag(event, mountId);
    if (!canDrop || !payload || payload.entryId === folderId || payload.fromFolderId === folderId) {
      return;
    }
    onFileEntry(folderId, payload.entryId, payload.fromFolderId);
  }

  const menuActions: GraphMenuAction[] = [{ label: 'Open folder', run: onOpen }];
  if (writable) {
    menuActions.push(
      { label: 'Create subfolder', run: onCreateSubfolder },
      { label: 'Remove folder', run: onRemoveFolder },
    );
  }

  return (
    <section className="gyld-handle-graph gyld-folder-graph" aria-label="Project folder graph" aria-busy={busy} tabIndex={0}>
      <div className="gyld-handle-graph-canvas" style={{ width: `${layout.width}em`, height: `${layout.height}em` }}>
        <svg className="gyld-handle-graph-links" viewBox={`0 0 ${layout.width} ${layout.height}`} aria-hidden="true">
          {layout.nodes.flatMap(child => (layout.parents.get(child.folder.id) ?? []).map(parentId => {
            const parent = layout.positions.get(parentId);
            if (!parent) {
              return null;
            }
            const path = pathBetween(parent, child, layout.width);
            return <path key={`${parentId}:${child.folder.id}`} data-parent-id={parentId} data-child-id={child.folder.id}
              d={path} style={{ d: `path('${path}')` } as CSSProperties} />;
          }))}
        </svg>
        <ul className="gyld-handle-graph-nodes">
          {layout.nodes.map(({ folder, x, y, height }) => {
            const parentLabels = (layout.parents.get(folder.id) ?? [])
              .flatMap(id => layout.positions.get(id)?.folder.label ?? []);
            const description = [
              parentLabels.length ? `Inside ${parentLabels.join(', ')}.` : undefined,
              ...folder.counts.map(({ label, count }) => `${label} ${count}.`),
            ].filter(Boolean).join(' ');
            return <li key={folder.id} style={{ left: `${x}em`, top: `${y}em`, blockSize: `${height}em` }}
              onClick={() => onOpen(folder.id)}
              onDragOver={event => dragOver(event, folder.id)} onDragLeave={event => dragLeave(event, folder.id)}
              onDrop={event => drop(event, folder.id)}
              onContextMenu={event => {
                const button = event.currentTarget.querySelector<HTMLButtonElement>('[data-folder-id]');
                if (button) {
                  event.preventDefault();
                  event.stopPropagation();
                  showMenu(folder, button, event.clientX, event.clientY);
                }
              }}>
              <button type="button" className="gyld-folder-open" title={folder.label} aria-label={folder.label} data-folder-id={folder.id}
                data-folder-drop-target={canDrop ? folder.id : undefined}
                data-folder-drop-active={canDrop && dropTarget === folder.id ? 'true' : undefined}
                onDragOver={event => dragOver(event, folder.id)} onDragLeave={event => dragLeave(event, folder.id)}
                onDrop={event => drop(event, folder.id)}
                aria-description={description || undefined}
                aria-current={activeId === folder.id || undefined} aria-haspopup="menu"
                aria-expanded={openMenu?.id === folder.id}
                aria-controls={openMenu?.id === folder.id ? menuId : undefined} aria-keyshortcuts="Shift+F10 ContextMenu"
                onClick={event => {
                  event.stopPropagation();
                  onOpen(folder.id);
                }} onContextMenu={event => {
                  event.preventDefault();
                  event.stopPropagation();
                  showMenu(folder, event.currentTarget, event.clientX, event.clientY);
                }} onKeyDown={event => {
                  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                    event.preventDefault();
                    event.stopPropagation();
                    const { left, bottom } = event.currentTarget.getBoundingClientRect();
                    showMenu(folder, event.currentTarget, left, bottom);
                  }
                }}>
                <strong>{folder.label}</strong>
              </button>
              <RecordHandles record={folder} />
              {folder.counts.length > 0 && <div className="gyld-folder-content-counts">
                {folder.counts.map(({ label, count }) => <button type="button" key={label}
                  className="gyld-folder-type" data-folder-content-count disabled={busy}
                  aria-label={`Open ${label} in ${folder.label}`} title={`${label} ${count}`}
                  onClick={event => {
                    event.stopPropagation();
                    onOpenType(folder.id, label);
                  }}><span>{label}</span>{' '}<b>{count}</b></button>)}
              </div>}
            </li>;
          })}
        </ul>
      </div>
      {openMenu && <GraphMenu id={menuId} target={openMenu} actions={menuActions} onClose={() => setMenu(undefined)} />}
    </section>
  );
}
