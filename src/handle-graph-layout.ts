export interface ProjectHandle {
  id: string;
  label: string;
  mode: 'overlay' | 'cow' | 'mounted' | 'ancestor';
  parent_id?: string;
}

interface Particle {
  handle: ProjectHandle;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export function layoutHandles(handles: ProjectHandle[], availableWidth: number, availableHeight = 38) {
  const sorted = [...handles].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const ids = new Set(sorted.map(handle => handle.id));
  const children = new Map<string, ProjectHandle[]>();
  const ordered = sorted.filter(handle => !handle.parent_id || !ids.has(handle.parent_id));
  for (const handle of sorted) {
    if (handle.parent_id && ids.has(handle.parent_id)) {
      const siblings = children.get(handle.parent_id) ?? [];
      siblings.push(handle);
      children.set(handle.parent_id, siblings);
    }
  }
  const seen = new Set(ordered.map(handle => handle.id));
  for (let index = 0; index < ordered.length; index++) {
    for (const child of children.get(ordered[index].id) ?? []) {
      if (!seen.has(child.id)) {
        ordered.push(child);
        seen.add(child.id);
      }
    }
  }
  // Retain malformed/cyclic nodes without inventing a parent relationship.
  ordered.push(...sorted.filter(handle => !seen.has(handle.id)));
  const width = Math.max(1, Number.isFinite(availableWidth) ? availableWidth : 17);
  const padding = Math.min(1.5, width / 8);
  const cardWidth = Math.min(12, width - 2 * padding);
  const cardHeight = 6.5;
  const gap = 2;
  const columns = Math.max(1, Math.floor((width - 2 * padding + gap) / (cardWidth + gap)));
  const rows = Math.ceil(ordered.length / columns);
  const minimumHeight = 2 * padding + rows * cardHeight + Math.max(0, rows - 1) * gap;
  const height = Math.max(minimumHeight, Number.isFinite(availableHeight) ? availableHeight : 38);
  const seed = ordered.map((handle, index) => {
    const row = Math.floor(index / columns);
    const count = Math.min(columns, ordered.length - row * columns);
    return {
      handle, x: (width - count * cardWidth - (count - 1) * gap) / 2
        + cardWidth / 2 + (index % columns) * (cardWidth + gap),
      y: (height - rows * cardHeight - (rows - 1) * gap) / 2 + cardHeight / 2 + row * (cardHeight + gap),
      vx: 0, vy: 0,
    };
  });
  const particles: Particle[] = seed.map(node => ({ ...node }));
  const byId = new Map(particles.map(node => [node.handle.id, node]));
  const springLength = Math.max(cardHeight + gap, Math.min(18, Math.sqrt(width * height / Math.max(1, handles.length))));
  // The Workspace graph's spring, repulsion, gravity and damping approach,
  // bounded by this pane rather than a fixed workspace-sized canvas.
  for (let step = 0; step < 360; step++) {
    for (const node of particles) {
      node.vx += (width / 2 - node.x) * 0.006;
      node.vy += (height / 2 - node.y) * 0.006;
      const parent = node.handle.parent_id ? byId.get(node.handle.parent_id) : undefined;
      if (parent && parent !== node) {
        const dx = node.x - parent.x;
        const dy = node.y - parent.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const force = (distance - springLength) * 0.025;
        node.vx -= dx / distance * force;
        node.vy -= dy / distance * force;
        parent.vx += dx / distance * force;
        parent.vy += dy / distance * force;
      }
    }
    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const a = particles[i];
        const b = particles[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distance = Math.max(1, Math.hypot(dx, dy));
        const force = 12 / (distance * distance);
        a.vx -= dx / distance * force;
        a.vy -= dy / distance * force;
        b.vx += dx / distance * force;
        b.vy += dy / distance * force;
        const overlapX = cardWidth + gap - Math.abs(dx);
        const overlapY = cardHeight + gap - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          const roomX = width - 2 * padding >= 2 * cardWidth + gap;
          const roomY = height - 2 * padding >= 2 * cardHeight + gap;
          if (roomX && (!roomY || overlapX < overlapY)) {
            const push = (dx >= 0 ? 1 : -1) * overlapX * 0.5;
            a.x -= push;
            b.x += push;
            a.vx -= push * 0.4;
            b.vx += push * 0.4;
          } else {
            const push = (dy >= 0 ? 1 : -1) * overlapY * 0.5;
            a.y -= push;
            b.y += push;
            a.vy -= push * 0.4;
            b.vy += push * 0.4;
          }
        }
      }
    }
    for (const node of particles) {
      node.x = Math.max(padding + cardWidth / 2, Math.min(width - padding - cardWidth / 2, node.x + node.vx));
      node.y = Math.max(padding + cardHeight / 2, Math.min(height - padding - cardHeight / 2, node.y + node.vy));
      node.vx *= 0.82;
      node.vy *= 0.82;
    }
  }
  // A crowded or disconnected graph must remain usable if the solver jams.
  const overlaps = particles.some((a, i) => particles.slice(i + 1).some(b =>
    Math.abs(a.x - b.x) < cardWidth + 0.25 && Math.abs(a.y - b.y) < cardHeight + 0.25));
  const settled = overlaps ? seed : particles;
  const nodes = settled.map(node => ({ handle: node.handle, x: node.x, y: node.y - cardHeight / 2 }));
  const positions = new Map(nodes.map(node => [node.handle.id, node]));
  const parentIds = [...children.keys()].sort();
  const parentGutters = new Map(parentIds.map((id, index) => [id, padding * (index + 1) / (parentIds.length + 1)]));
  return { nodes, positions, width, height, cardWidth, cardHeight, parentGutters };
}

export function handleLinkPath(layout: ReturnType<typeof layoutHandles>, childId: string) {
  const child = layout.positions.get(childId);
  const parent = child?.handle.parent_id ? layout.positions.get(child.handle.parent_id) : undefined;
  if (!child || !parent || parent === child) {
    return undefined;
  }
  const py = parent.y + layout.cardHeight / 2;
  const cy = child.y + layout.cardHeight / 2;
  const dx = child.x - parent.x;
  const dy = cy - py;
  const crossing = layout.nodes.some(node => {
    if (node === parent || node === child) {
      return false;
    }
    // Route around intervening cards in narrow, stacked layouts.
    return Math.abs(node.x - parent.x) < layout.cardWidth
      && node.y + layout.cardHeight > Math.min(py, cy) && node.y < Math.max(py, cy);
  });
  if (crossing) {
    const start = parent.x - layout.cardWidth / 2;
    const end = child.x - layout.cardWidth / 2;
    const gutter = layout.parentGutters.get(parent.handle.id)!;
    // Distinct rails for distinct parents, with separate outgoing/incoming
    // ports. A shared rail would falsely join unrelated branches visually.
    const outgoing = py + layout.cardHeight * 0.2;
    const incoming = cy - layout.cardHeight * 0.2;
    return `M ${start},${outgoing} H ${gutter} V ${incoming} H ${end}`;
  }
  const factor = 0.5 / Math.max(Math.abs(dx) / layout.cardWidth, Math.abs(dy) / layout.cardHeight, 0.001);
  return `M ${parent.x + dx * factor},${py + dy * factor} L ${child.x - dx * factor},${cy - dy * factor}`;
}
