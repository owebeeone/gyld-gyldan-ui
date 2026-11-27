import { layoutConceptFocus } from '../concept-focus-layout';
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
const cardWidth = 13;
const cardHeight = 2.8;

export function placeConcepts(concepts: Concept[], edges: ConceptEdge[], focus?: string) {
  if (focus) return layoutConceptFocus(concepts, edges, focus);
  const parents = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.kind !== 'inheritance') continue;
    const list = parents.get(edge.source) ?? new Set();
    list.add(edge.target);
    parents.set(edge.source, list);
  }
  const unplaced = new Map(concepts.map(concept => [concept.id, concept]));
  const positions = new Map<string, Position>();
  let column = 0;
  let height = 0;
  while (unplaced.size > 0) {
    const ready = [...unplaced.keys()].filter(id => [...(parents.get(id) ?? [])].every(parent => positions.has(parent)));
    // Cyclic schemas still display their remaining nodes and edges.
    const ids = ready.length ? ready : [...unplaced.keys()];
    ids.forEach((id, row) => {
      positions.set(id, { x: 3.5 + column * 18, y: 2 + row * 4 });
      unplaced.delete(id);
    });
    height = Math.max(height, 4 + ids.length * 4);
    column++;
  }
  return { positions, width: 7 + (column - 1) * 18 + cardWidth, height };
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
