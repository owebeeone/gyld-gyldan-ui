import { cardHeight, cardWidth, layoutConceptFocus, type EdgeDrawing } from '../concept-focus-layout';
import type { RecordPresence } from '../record-handles';

export interface Concept extends RecordPresence {
  id: string;
  title: string | null;
  parent_ids?: string[];
  references?: { property: string; target_id: string }[];
}

export interface ConceptEdge {
  kind: 'inheritance' | 'reference';
  source: string;
  target: string;
  property?: string;
}

export const conceptTitle = (concept: Concept) => concept.title || 'Untitled concept';
export const compareConcepts = (a: Concept, b: Concept) => conceptTitle(a).localeCompare(conceptTitle(b)) || a.id.localeCompare(b.id);

export function conceptRelationships(concepts: readonly Concept[], focus?: string) {
  const ordered = [...new Map(concepts.map(item => [item.id, item])).values()].sort(compareConcepts);
  const byId = new Map(ordered.map(item => [item.id, item]));
  const parents = (concept: Concept) => (concept.parent_ids ?? []).flatMap(id => byId.get(id) ?? []);
  const edges = ordered.flatMap((concept): ConceptEdge[] => [
    ...parents(concept).map(parent => ({ kind: 'inheritance' as const, source: concept.id, target: parent.id })),
    ...(concept.references ?? []).filter(ref => byId.has(ref.target_id)).map(ref => ({
      kind: 'reference' as const, source: concept.id, target: ref.target_id, property: ref.property,
    })),
  ]);
  const selected = focus ? byId.get(focus) : undefined;
  const visibleEdges = selected ? edges.filter(edge => edge.source === selected.id || edge.target === selected.id) : edges;
  const groups = selected && [
    { label: 'Inherits', links: parents(selected).map(concept => ({ concept, property: '' })) },
    { label: 'Direct subtypes', links: ordered.filter(concept => concept.parent_ids?.includes(selected.id))
      .map(concept => ({ concept, property: '' })) },
    { label: 'References', links: visibleEdges.filter(edge => edge.kind === 'reference' && edge.source === selected.id)
      .map(edge => ({ concept: byId.get(edge.target)!, property: edge.property ?? '' })) },
    { label: 'Referenced by', links: visibleEdges.filter(edge => edge.kind === 'reference' && edge.target === selected.id && edge.source !== selected.id)
      .map(edge => ({ concept: byId.get(edge.source)!, property: edge.property ?? '' })) },
  ].filter(group => group.links.length > 0);
  return { byId, ordered, parents, selected, groups: groups || [], edges: visibleEdges };
}

type Position = { x: number; y: number };
const columnStep = cardWidth + 5;
const rowStep = 4;
const inset = 1.5;

export function placeConcepts(concepts: Concept[], edges: ConceptEdge[], focus?: string): {
  positions: Map<string, Position>; width: number; height: number; drawings?: Map<string, EdgeDrawing>;
} {
  if (focus) return layoutConceptFocus(concepts, edges, focus);
  // Inheritance trees read left to right: each parent sits beside the middle of its subtypes.
  const byId = new Map(concepts.map(concept => [concept.id, concept]));
  const children = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const edge of edges) {
    if (edge.kind !== 'inheritance' || edge.source === edge.target || !byId.has(edge.source) || !byId.has(edge.target)) continue;
    children.set(edge.target, [...(children.get(edge.target) ?? []), edge.source]);
    hasParent.add(edge.source);
  }
  const positions = new Map<string, Position>();
  const seen = new Set<string>();
  let row = 0;
  let depth = 0;
  const place = (id: string, level: number): number => {
    seen.add(id);
    depth = Math.max(depth, level);
    const kids = (children.get(id) ?? []).filter(kid => !seen.has(kid)).map(kid => byId.get(kid)!).sort(compareConcepts);
    const rows = kids.map(kid => seen.has(kid.id) ? undefined : place(kid.id, level + 1)).filter(value => value !== undefined);
    const at = rows.length ? (rows[0] + rows[rows.length - 1]) / 2 : row++;
    positions.set(id, { x: inset + level * columnStep, y: inset + at * rowStep });
    return at;
  };
  for (const root of concepts.filter(concept => !hasParent.has(concept.id) && children.has(concept.id))) {
    if (!seen.has(root.id)) place(root.id, 0);
  }
  const trees = row;
  // Concepts without inheritance, or only in a cycle, fill a compact grid below the trees.
  const standalone = concepts.filter(concept => !seen.has(concept.id));
  const columns = Math.max(depth + 1, Math.round(Math.sqrt((standalone.length * rowStep) / columnStep)), 1);
  const top = inset + trees * rowStep + (trees ? rowStep / 2 : 0);
  standalone.forEach((concept, index) => positions.set(concept.id, {
    x: inset + (index % columns) * columnStep, y: top + Math.floor(index / columns) * rowStep,
  }));
  const used = [...positions.values()];
  return {
    positions,
    width: Math.max(...used.map(position => position.x)) + cardWidth + inset,
    height: Math.max(...used.map(position => position.y)) + cardHeight + inset,
  };
}

export function conceptEdgePath(source: Position, target: Position, kind: ConceptEdge['kind']) {
  const startY = source.y + cardHeight * (kind === 'inheritance' ? 0.36 : 0.66);
  const endY = target.y + cardHeight * (kind === 'inheritance' ? 0.36 : 0.66);
  if (source.x === target.x) {
    const outside = kind === 'inheritance' ? -2.9 : 2.9;
    const side = source.x + (outside < 0 ? 0 : cardWidth);
    return `M${side} ${startY} C${side + outside} ${startY},${side + outside} ${endY + (source === target ? 2 : 0)},${side} ${endY + (source === target ? 0.7 : 0)}`;
  }
  const sourceSide = source.x < target.x ? cardWidth : 0;
  const start = source.x + sourceSide;
  const end = target.x + cardWidth - sourceSide;
  const middle = (start + end) / 2;
  return `M${start} ${startY} C${middle} ${startY},${middle} ${endY},${end} ${endY}`;
}
