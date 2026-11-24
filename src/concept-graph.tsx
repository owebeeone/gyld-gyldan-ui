import { useId, useMemo, useState, type CSSProperties } from 'react';
import { layoutConceptFocus } from './concept-focus-layout';
import { RecordHandles, type RecordPresence } from './record-handles';
import { ConceptGraphCameraControls, useConceptGraphCamera } from './concept-graph-camera';
import './concept-graph.css';

export interface ConceptGraphItem extends RecordPresence {
  id: string;
  title: string | null;
  parent_ids?: string[];
  references?: { property: string; target_id: string }[];
}

interface ConceptEdge {
  kind: 'inheritance' | 'reference';
  source: string;
  target: string;
  property?: string;
}

interface ConceptPosition {
  x: number;
  y: number;
}

const cardWidth = 13;
const cardHeight = 2.8;
const columnStep = 18;
const rowStep = 3.8;
const inset = 1.3;

function conceptTitle(concept: ConceptGraphItem) {
  return concept.title || 'Untitled concept';
}

function graphEdges(concepts: ConceptGraphItem[]) {
  const available = new Set(concepts.map(concept => concept.id));
  const edges = new Map<string, ConceptEdge>();
  for (const concept of concepts) {
    for (const parent of concept.parent_ids ?? []) {
      if (available.has(parent)) {
        edges.set(JSON.stringify([concept.id, parent]), { kind: 'inheritance', source: concept.id, target: parent });
      }
    }
    for (const reference of concept.references ?? []) {
      if (available.has(reference.target_id)) {
        const identity = JSON.stringify([concept.id, reference.target_id, reference.property]);
        edges.set(identity, {
          kind: 'reference', source: concept.id, target: reference.target_id, property: reference.property,
        });
      }
    }
  }
  return edges;
}

function positionConcepts(concepts: ConceptGraphItem[], edges: Iterable<ConceptEdge>) {
  const ordered = [...concepts].sort((a, b) =>
    conceptTitle(a).localeCompare(conceptTitle(b)) || a.id.localeCompare(b.id));
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const { kind, source, target } of edges) {
    if (kind === 'inheritance') {
      const sourceParents = parents.get(source) ?? [];
      sourceParents.push(target);
      parents.set(source, sourceParents);
      const targetChildren = children.get(target) ?? [];
      targetChildren.push(source);
      children.set(target, targetChildren);
    }
  }

  const unresolved = new Map(ordered.map(({ id }) => [id, parents.get(id)?.length ?? 0]));
  const queue = ordered.map(({ id }) => id).filter(id => unresolved.get(id) === 0);
  const rank = new Map<string, number>();
  const levels: string[][] = [];
  const placed = new Set<string>();
  let firstUnplaced = 0;
  for (let index = 0; index < ordered.length; index++) {
    if (index === queue.length) {
      // Cycles in an imported schema still get a position and visible links.
      while (placed.has(ordered[firstUnplaced].id)) {
        firstUnplaced++;
      }
      queue.push(ordered[firstUnplaced].id);
    }
    const id = queue[index];
    const depth = rank.get(id) ?? 0;
    (levels[depth] ??= []).push(id);
    placed.add(id);
    for (const child of children.get(id) ?? []) {
      if (placed.has(child)) {
        continue;
      }
      rank.set(child, Math.max(depth + 1, rank.get(child) ?? 0));
      const remaining = (unresolved.get(child) ?? 0) - 1;
      unresolved.set(child, remaining);
      if (remaining === 0) {
        queue.push(child);
      }
    }
  }

  const positions = new Map<string, ConceptPosition>();
  let height = inset + cardHeight;
  for (const [column, level] of levels.entries()) {
    const anchored = level.map(id => {
      const parentRows = (parents.get(id) ?? []).flatMap(parent => positions.get(parent)?.y ?? []);
      const anchor = parentRows.length
        ? parentRows.reduce((total, y) => total + y, 0) / parentRows.length
        : inset;
      return { id, anchor };
    }).sort((a, b) => a.anchor - b.anchor);
    let nextRow = inset;
    for (const { id, anchor } of anchored) {
      const y = Math.max(nextRow, anchor);
      positions.set(id, { x: inset + column * columnStep, y });
      nextRow = y + rowStep;
      height = Math.max(height, y + cardHeight);
    }
  }

  const width = inset + Math.max(0, levels.length - 1) * columnStep + cardWidth + 3;
  return { positions, width, height: height + inset };
}

function edgePath(source: ConceptPosition, target: ConceptPosition, kind: ConceptEdge['kind']) {
  const sourceY = source.y + cardHeight * (kind === 'inheritance' ? 0.35 : 0.65);
  const targetY = target.y + cardHeight * (kind === 'inheritance' ? 0.35 : 0.65);
  if (source === target) {
    const right = source.x + cardWidth;
    return `M ${right},${sourceY - 0.55} C ${right + 2.5},${sourceY - 1.2} ${right + 2.5},${sourceY + 1.2} ${right},${sourceY + 0.45}`;
  }
  if (source.x === target.x) {
    const right = source.x + cardWidth;
    return `M ${right},${sourceY} C ${right + 3},${sourceY} ${right + 3},${targetY} ${right},${targetY}`;
  }
  const pointsRight = source.x < target.x;
  const start = source.x + (pointsRight ? cardWidth : 0);
  const finish = target.x + (pointsRight ? 0 : cardWidth);
  const middle = (start + finish) / 2;
  return `M ${start},${sourceY} C ${middle},${sourceY} ${middle},${targetY} ${finish},${targetY}`;
}

function focusEdgePath(source: ConceptPosition, target: ConceptPosition, kind: ConceptEdge['kind']) {
  if (source === target || source.x !== target.x) {
    return edgePath(source, target, kind);
  }
  // Separate the relationship types in the gutters so neither runs behind
  // a card between the selected concept and its neighbor.
  const left = kind === 'inheritance';
  const x = source.x + (left ? 0 : cardWidth);
  const gutter = x + (left ? -3 : 3);
  const start = source.y + cardHeight / 2;
  const finish = target.y + cardHeight / 2;
  return `M ${x},${start} C ${gutter},${start} ${gutter},${finish} ${x},${finish}`;
}

export function ConceptGraph({ concepts, selectedId, onSelect }: {
  concepts: ConceptGraphItem[];
  selectedId?: string;
  onSelect: (id: string) => void;
}) {
  const legendId = useId();
  const inheritanceArrow = useId();
  const referenceArrow = useId();
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const overview = useMemo(() => {
    const byId = new Map(concepts.map(concept => [concept.id, concept]));
    const unique = [...byId.values()];
    const edges = graphEdges(unique);
    const layout = positionConcepts(unique, edges.values());
    return { byId, unique, edges, layout };
  }, [concepts]);
  const focusKey = selectedId && overview.byId.has(selectedId) ? selectedId : undefined;
  const { positions, width, height, edges } = useMemo(() => {
    if (!focusKey) {
      return { ...overview.layout, edges: [...overview.edges] };
    }
    const edges = [...overview.edges].filter(([, edge]) => edge.source === focusKey || edge.target === focusKey);
    const layout = layoutConceptFocus(overview.unique, edges.map(([, edge]) => edge), focusKey);
    return { ...layout, edges };
  }, [focusKey, overview]);
  const camera = useConceptGraphCamera({ width, height, focusKey });
  const nodes = [...positions].map(([id, position]) => ({ concept: overview.byId.get(id)!, position }));
  const active = focusKey ?? hovered ?? focused;
  const related = new Set<string>();
  for (const [, { source, target }] of edges) {
    if (source === active || target === active) {
      related.add(source);
      related.add(target);
    }
  }

  return (
    <div className="gyld-concept-graph">
      <div className="gyld-concept-graph-toolbar">
        <ul id={legendId} className="gyld-concept-legend">
          <li data-edge-kind="inheritance">Inheritance</li>
          <li data-edge-kind="reference">Typed reference</li>
        </ul>
        <ConceptGraphCameraControls camera={camera} />
      </div>
      <section className="gyld-concept-viewport" ref={camera.viewportRef} {...camera.viewportHandlers}
        aria-label="Concept relationship graph" aria-describedby={legendId} tabIndex={0}>
        <div className="gyld-concept-canvas" ref={camera.canvasRef}
          style={{ inlineSize: `${width}em`, blockSize: `${height}em`, zoom: camera.scale }}>
          <svg className="gyld-concept-edges" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <defs>
              <marker id={inheritanceArrow} viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="0.5" markerHeight="0.5" markerUnits="userSpaceOnUse" orient="auto">
                <path className="gyld-inheritance-arrow" d="M0 0 6 3 0 6z" />
              </marker>
              <marker id={referenceArrow} viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="0.5" markerHeight="0.5" markerUnits="userSpaceOnUse" orient="auto">
                <path className="gyld-reference-arrow" d="M0 0 6 3 0 6z" />
              </marker>
            </defs>
            {edges.map(([identity, edge]) => {
              const path = focusKey ? focusEdgePath : edgePath;
              const geometry = path(positions.get(edge.source)!, positions.get(edge.target)!, edge.kind);
              const isActive = edge.source === active || edge.target === active;
              return <path key={identity} className="gyld-concept-edge" data-edge-kind={edge.kind}
                data-source-id={edge.source} data-target-id={edge.target} data-reference-property={edge.property}
                data-emphasis={active ? (isActive ? 'active' : 'muted') : undefined}
                d={geometry} style={{ d: `path('${geometry}')` } as CSSProperties}
                markerEnd={`url(#${edge.kind === 'inheritance' ? inheritanceArrow : referenceArrow})`}>
                {edge.property && <title>{edge.property}</title>}
              </path>;
            })}
          </svg>
          <ul className="gyld-concept-nodes">
            {nodes.map(({ concept, position }) => {
              const selected = concept.id === selectedId;
              const title = conceptTitle(concept);
              return <li key={concept.id} style={{ left: `${position.x}em`, top: `${position.y}em` }}>
                <button type="button" title={title} data-concept-id={concept.id}
                  data-related={related.has(concept.id) ? 'true' : undefined} aria-pressed={selected}
                  onPointerEnter={() => setHovered(concept.id)} onPointerLeave={() => setHovered(undefined)}
                  onFocus={() => setFocused(concept.id)} onBlur={() => setFocused(undefined)}
                  onClick={() => onSelect(concept.id)}>
                  <span>{title}</span>
                  <RecordHandles record={concept} />
                </button>
              </li>;
            })}
          </ul>
        </div>
      </section>
    </div>
  );
}
