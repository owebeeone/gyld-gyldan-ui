import assert from 'node:assert/strict';
import test from 'node:test';
import { handleLinkPath, layoutHandles } from '../src/handle-graph-layout.ts';

const handles = [
  { id: 'root', label: 'Project', mode: 'mounted' },
  ...Array.from({ length: 4 }, (_, i) => ({ id: `child-${i}`, label: `Child ${i}`, mode: 'overlay', parent_id: 'root' })),
];

function assertReadable(layout) {
  assert.equal(layout.nodes.length, handles.length);
  for (const node of layout.nodes) {
    assert.ok(node.x - layout.cardWidth / 2 >= -0.001);
    assert.ok(node.x + layout.cardWidth / 2 <= layout.width + 0.001);
    assert.ok(node.y >= 0);
    assert.ok(node.y + layout.cardHeight <= layout.height + 0.001);
    for (const other of layout.nodes) {
      if (other !== node) {
        assert.ok(Math.abs(node.x - other.x) >= layout.cardWidth
          || Math.abs(node.y - other.y) >= layout.cardHeight, `${node.handle.id} overlaps ${other.handle.id}`);
      }
    }
  }
  for (const child of handles.slice(1)) {
    assert.ok(handleLinkPath(layout, child.id)?.startsWith('M '));
  }
}

test('narrow, tall panes retain readable cards without horizontal overflow', () => {
  const layout = layoutHandles(handles, 20, 50);
  assertReadable(layout);
  assert.ok(layout.nodes.every(node => node.x === layout.nodes[0].x));
});

test('wide and square panes use available shape, and height changes the result', () => {
  const square = layoutHandles(handles, 45, 45);
  const wide = layoutHandles(handles, 70, 18);
  assertReadable(square);
  assertReadable(wide);
  assert.ok(new Set(wide.nodes.map(node => node.x)).size > 1);
  assert.notDeepEqual(layoutHandles(handles, 45, 20).nodes, square.nodes);
  assert.deepEqual(layoutHandles(handles, 45, 45), square);
});

test('crowded, disconnected and cyclic data never hides a node', () => {
  assertReadable(layoutHandles(handles, 8, 8));
  const cyclic = [{ ...handles[0], parent_id: 'child-0' }, ...handles.slice(1)];
  const layout = layoutHandles(cyclic, 40, 30);
  assert.equal(layout.positions.size, handles.length);
  assert.ok(handleLinkPath(layout, 'root'));
});

test('a narrow project tree places main, then the project, then its work handles', () => {
  const tree = [
    { id: 'main', label: 'main', mode: 'ancestor' },
    { id: 'project', label: 'Gyld on Gyldan UI', mode: 'mounted', parent_id: 'main' },
    ...['Concepts & Documents', 'Desktop & Workspace', 'Explorers & Folders', 'Glade & Sessions']
      .map((label, i) => ({ id: `work-${i}`, label, mode: 'overlay', parent_id: 'project' })),
  ];
  for (const width of [14, 20, 24]) {
    for (const height of [30, 60]) {
      const layout = layoutHandles(tree, width, height);
      const main = layout.positions.get('main');
      const project = layout.positions.get('project');
      assert.ok(main.y < project.y);
      for (const child of tree.slice(2)) {
        assert.ok(project.y < layout.positions.get(child.id).y, `${child.label} must follow its parent`);
      }
    }
  }
});

test('connections from different parents never share a vertical rail', () => {
  const tree = [
    { id: 'root', label: 'Root', mode: 'mounted' },
    { id: 'a', label: 'A', mode: 'overlay', parent_id: 'root' },
    { id: 'b', label: 'B', mode: 'overlay', parent_id: 'root' },
    { id: 'c', label: 'C', mode: 'overlay', parent_id: 'a' },
  ];
  const layout = layoutHandles(tree, 20, 40);
  const rootBranch = handleLinkPath(layout, 'b');
  const childBranch = handleLinkPath(layout, 'c');
  const rootRail = rootBranch.match(/ H ([\d.]+) V /)?.[1];
  const childRail = childBranch.match(/ H ([\d.]+) V /)?.[1];
  assert.ok(rootRail && childRail, 'Both links must route around intervening cards');
  assert.notEqual(rootRail, childRail, 'Unrelated parent branches must remain distinct');
});
