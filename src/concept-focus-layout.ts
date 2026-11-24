interface Concept {
  id: string;
  title: string | null;
}

interface Edge {
  source: string;
  target: string;
}

interface Position {
  x: number;
  y: number;
}

const cardWidth = 13;
const cardHeight = 2.8;
const columnStep = 17.5;
const rowStep = 5;
const inset = 3.5;

export function layoutConceptFocus(concepts: Concept[], edges: Iterable<Edge>, selectedId: string) {
  const byId = new Map(concepts.map(concept => [concept.id, concept]));
  const positions = new Map<string, Position>();
  if (!byId.has(selectedId)) {
    return { positions, width: 0, height: 0 };
  }

  const neighbors = new Set<string>();
  for (const { source, target } of edges) {
    if (source === selectedId) {
      neighbors.add(target);
    }
    if (target === selectedId) {
      neighbors.add(source);
    }
  }
  neighbors.delete(selectedId);
  const ordered = [...neighbors].flatMap(id => byId.get(id) ?? []);
  ordered.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '') || a.id.localeCompare(b.id));

  // Fill the nearest rows first and keep the map three cards wide for hubs.
  const slots: Position[] = ordered.length > 2 ? [{ x: -1, y: 0 }, { x: 1, y: 0 }] : [];
  for (let row = 1; slots.length < ordered.length; row++) {
    slots.push({ x: 0, y: -row }, { x: 0, y: row });
    if (ordered.length > 2) {
      slots.push({ x: -1, y: -row }, { x: 1, y: -row }, { x: -1, y: row }, { x: 1, y: row });
    }
  }

  const occupied = slots.slice(0, ordered.length);
  const horizontalExtent = occupied.reduce((extent, slot) => Math.max(extent, Math.abs(slot.x)), 0) * columnStep;
  const verticalExtent = occupied.reduce((extent, slot) => Math.max(extent, Math.abs(slot.y)), 0) * rowStep;
  const center = { x: inset + horizontalExtent, y: inset + verticalExtent };
  positions.set(selectedId, center);
  occupied.forEach((slot, index) => {
    positions.set(ordered[index].id, { x: center.x + slot.x * columnStep, y: center.y + slot.y * rowStep });
  });

  return {
    positions,
    width: 2 * center.x + cardWidth,
    height: 2 * center.y + cardHeight,
  };
}
