interface Concept {
  id: string;
  title: string | null;
}

interface Edge {
  kind: 'inheritance' | 'reference';
  source: string;
  target: string;
  property?: string;
}

export interface Position {
  x: number;
  y: number;
}

export interface EdgeDrawing {
  path: string;
  label?: { x: number; y: number; text: string; anchor: 'start' | 'middle' };
}

// Diagram units are em. Cards stay narrow enough that three columns fit a typical pane.
export const cardWidth = 11;
export const cardHeight = 3;
const gap = 7;          // Between the focus and a side column, with room for field labels.
const sideStep = 4;     // Between cards in a side column.
const rowGap = 3;       // Between a row of parents or subtypes and the next card above or below.
const rowStep = cardWidth + 2;
const inset = 1.5;

type Side = 'left' | 'right' | 'top' | 'bottom';
export const edgeKey = (edge: Edge) => JSON.stringify([edge.kind, edge.source, edge.target, edge.property]);
const round = (value: number) => Math.round(value * 100) / 100;
const byTitle = (a: Concept, b: Concept) => (a.title ?? '').localeCompare(b.title ?? '') || a.id.localeCompare(b.id);

function sideToward(from: Position, to: Position): Side {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= cardWidth) return dx > 0 ? 'right' : 'left';
  return dy < 0 ? 'top' : 'bottom';
}

function anchor(position: Position, side: Side, fraction = 0.5): Position {
  switch (side) {
    case 'right': return { x: position.x + cardWidth, y: position.y + cardHeight * fraction };
    case 'left': return { x: position.x, y: position.y + cardHeight * fraction };
    case 'top': return { x: position.x + cardWidth * fraction, y: position.y };
    case 'bottom': return { x: position.x + cardWidth * fraction, y: position.y + cardHeight };
  }
}

/** Lay out up to two rows centred under (or over) the focus; the second row sits in the first row's gaps. */
function rows(items: Concept[], centre: number, firstY: number, direction: 1 | -1, positions: Map<string, Position>) {
  if (!items.length) return;
  const perRow = items.length <= 3 ? items.length : Math.ceil(items.length / 2);
  const start = centre - (perRow * rowStep - 2) / 2;
  items.forEach((concept, index) => {
    const row = Math.floor(index / perRow);
    const column = index % perRow;
    positions.set(concept.id, {
      x: start + column * rowStep + (row ? rowStep / 2 : 0),
      y: firstY + direction * row * (cardHeight + rowGap),
    });
  });
}

/**
 * Place the focused concept in the middle with its relationships around it by role:
 * concepts that refer to it on the left, concepts it refers to on the right,
 * parents above, and direct subtypes below. Inheritance uses an org-chart
 * connector. References leave the focused card from their own points and
 * carry their field names.
 */
export function layoutConceptFocus(concepts: Concept[], edges: Iterable<Edge>, selectedId: string) {
  const byId = new Map(concepts.map(concept => [concept.id, concept]));
  const positions = new Map<string, Position>();
  const drawings = new Map<string, EdgeDrawing>();
  if (!byId.has(selectedId)) return { positions, drawings, width: 0, height: 0 };

  const list = [...edges].filter(edge => edge.source === selectedId || edge.target === selectedId);
  const roles = { parent: new Set<string>(), subtype: new Set<string>(), from: new Set<string>(), to: new Set<string>() };
  for (const edge of list) {
    if (edge.source === edge.target) continue;
    const outgoing = edge.source === selectedId;
    const other = outgoing ? edge.target : edge.source;
    if (!byId.has(other)) continue;
    roles[edge.kind === 'inheritance' ? (outgoing ? 'parent' : 'subtype') : (outgoing ? 'to' : 'from')].add(other);
  }
  // A concept related in several ways appears once, in its strongest role.
  const placed = new Set<string>();
  const group = (ids: Set<string>) => [...ids].filter(id => !placed.has(id) && placed.add(id)).map(id => byId.get(id)!).sort(byTitle);
  const parents = group(roles.parent);
  const subtypes = group(roles.subtype);
  const from = group(roles.from);
  const to = group(roles.to);

  const focus: Position = { x: 0, y: 0 };
  const centre = cardWidth / 2;
  positions.set(selectedId, focus);
  const side = (items: Concept[], x: number) => items.forEach((concept, index) =>
    positions.set(concept.id, { x, y: -((items.length - 1) * sideStep) / 2 + index * sideStep }));
  side(from, -(cardWidth + gap));
  side(to, cardWidth + gap);
  const sides = [...positions.values()];
  const sideTop = Math.min(...sides.map(position => position.y));
  const sideBottom = Math.max(...sides.map(position => position.y)) + cardHeight;
  rows(subtypes, centre, sideBottom + rowGap, 1, positions);
  rows(parents, centre, sideTop - rowGap - cardHeight, -1, positions);

  // Inheritance: an org-chart connector between the focus and each parent or subtype.
  const upperBus = sideTop - rowGap / 2;
  const lowerBus = sideBottom + rowGap / 2;
  const references: Edge[] = [];
  for (const edge of list) {
    if (edge.kind !== 'inheritance' || edge.source === edge.target) {
      if (edge.source !== edge.target || edge.kind === 'reference') references.push(edge);
      continue;
    }
    const outgoing = edge.source === selectedId;
    const other = positions.get(outgoing ? edge.target : edge.source);
    if (!other) continue;
    const otherCentre = other.x + cardWidth / 2;
    drawings.set(edgeKey(edge), { path: outgoing
      ? `M${centre} 0 V${upperBus} H${otherCentre} V${other.y + cardHeight}`
      : `M${otherCentre} ${other.y} V${lowerBus} H${centre} V${cardHeight}` });
  }

  // References: spread the edges that meet the focused card along each of its sides.
  const bySide = new Map<Side, Edge[]>();
  for (const edge of references) {
    const other = edge.source === selectedId ? edge.target : edge.source;
    if (other === selectedId || !positions.has(other)) continue;
    const key = sideToward(focus, positions.get(other)!);
    bySide.set(key, [...(bySide.get(key) ?? []), edge]);
  }
  for (const [key, sideEdges] of bySide) {
    const other = (edge: Edge) => positions.get(edge.source === selectedId ? edge.target : edge.source)!;
    const vertical = key === 'top' || key === 'bottom';
    sideEdges.sort((a, b) => vertical ? other(a).x - other(b).x : other(a).y - other(b).y);
    sideEdges.forEach((edge, index) => {
      const fraction = (index + 1) / (sideEdges.length + 1);
      const source = positions.get(edge.source)!;
      const target = positions.get(edge.target)!;
      const start = anchor(source, sideToward(source, target), edge.source === selectedId ? fraction : 0.5);
      const end = anchor(target, sideToward(target, source), edge.target === selectedId ? fraction : 0.5);
      const middle = vertical ? (start.y + end.y) / 2 : (start.x + end.x) / 2;
      const path = vertical
        ? `M${start.x} ${start.y} C${start.x} ${middle},${end.x} ${middle},${end.x} ${end.y}`
        : `M${start.x} ${start.y} C${middle} ${start.y},${middle} ${end.y},${end.x} ${end.y}`;
      // Label the reference beside the related card, where edges no longer converge.
      const near = edge.source === selectedId ? end : start;
      drawings.set(edgeKey(edge), { path, label: edge.property ? (vertical
        ? { x: near.x + 0.35, y: (start.y + end.y) / 2 + 0.25, text: edge.property, anchor: 'start' }
        : { x: near.x + (near.x > focus.x ? -gap / 2 : gap / 2), y: near.y - 0.35, text: edge.property, anchor: 'middle' })
        : undefined });
    });
  }
  // A concept that refers to itself loops on its right side.
  for (const edge of list.filter(edge => edge.kind === 'reference' && edge.source === selectedId && edge.target === selectedId)) {
    const x = cardWidth;
    drawings.set(edgeKey(edge), {
      path: `M${x} 0.7 C${x + 2.6} -1,${x + 2.6} ${cardHeight + 1},${x} ${cardHeight - 0.7}`,
      label: edge.property ? { x: x + 2.4, y: -0.4, text: edge.property, anchor: 'middle' } : undefined,
    });
  }

  // Move everything so the diagram starts at the inset, including connectors and loops.
  const all = [...positions.values()];
  const loop = drawings.size && list.some(edge => edge.source === selectedId && edge.target === selectedId) ? 3 : 0;
  const minX = Math.min(...all.map(position => position.x));
  const minY = Math.min(...all.map(position => position.y), loop ? -1.2 : 0);
  const maxX = Math.max(...all.map(position => position.x + cardWidth), loop ? cardWidth + loop : 0);
  const maxY = Math.max(...all.map(position => position.y + cardHeight));
  const dx = inset - minX;
  const dy = inset - minY;
  for (const position of all) {
    position.x = round(position.x + dx);
    position.y = round(position.y + dy);
  }
  for (const [key, drawing] of drawings) drawings.set(key, shift(drawing, dx, dy));
  return { positions, drawings, width: round(maxX - minX + 2 * inset), height: round(maxY - minY + 2 * inset) };
}

/** Translate an absolute path made of M, C, V and H commands, and its label. */
function shift(drawing: EdgeDrawing, dx: number, dy: number): EdgeDrawing {
  const path = drawing.path.replace(/([MCVH])([^MCVH]*)/g, (_, command: string, body: string) => {
    const numbers = body.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (command === 'V') return `V${round(numbers[0] + dy)} `;
    if (command === 'H') return `H${round(numbers[0] + dx)} `;
    const pairs: string[] = [];
    for (let index = 0; index < numbers.length; index += 2) pairs.push(`${round(numbers[index] + dx)} ${round(numbers[index + 1] + dy)}`);
    return `${command}${pairs.join(',')} `;
  }).trim();
  return { path, label: drawing.label && { ...drawing.label, x: round(drawing.label.x + dx), y: round(drawing.label.y + dy) } };
}
