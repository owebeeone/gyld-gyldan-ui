import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const source = fileURLToPath(new URL('../src/', import.meta.url));
const prohibitedHooks = new Set(['useCallback', 'useEffect', 'useLayoutEffect', 'useMemo', 'useReducer', 'useRef', 'useState']);
const views = [
  ...readdirSync(join(source, 'plugins')).filter(name => name.endsWith('.tsx')).map(name => `plugins/${name}`),
  'viewer-toolbar.tsx', 'debug/inspection-view.tsx',
];
const tools = ['activity', 'concepts', 'documentRecord', 'documents', 'folderExplorer', 'folderResults', 'folders',
  'generatedView', 'handleExplorer', 'handles', 'release', 'sessionInspector', 'sessions', 'taskRecord', 'tasks', 'viewLibrary'];

function visit(path, inspect) {
  const text = readFileSync(join(source, path), 'utf8');
  const ast = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  function walk(node) {
    const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    inspect(node, `${path}:${line + 1}`);
    ts.forEachChild(node, walk);
  }
  walk(ast);
}

test('every registered Gyld view uses fixed Grip names and delegates state and I/O', () => {
  const registrations = new Set();
  for (const file of views) {
    visit(file, (node, place) => {
      if (ts.isIdentifier(node)) {
        assert.ok(!prohibitedHooks.has(node.text), `${place} uses ${node.text}`);
        assert.ok(!['BaseTap', 'fetch', 'indexedDB', 'localStorage', 'sessionStorage', 'CATALOG',
          'READ_PLAN', 'READ_RESULT', 'READ_STATUS', 'READ_REFRESH', 'CONCEPTS_RESULT', 'CONCEPTS_PROBLEM',
          'WRITE', 'DESKTOP_WINDOWS_TAP', 'DESKTOP_FOCUSED_TAP'].includes(node.text), `${place} uses ${node.text}`);
      }
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText();
        assert.ok(!/^create\w*Tap$/.test(name), `${place} constructs a Tap in the view module`);
        if (name === 'defineGrip') assert.ok(ts.isStringLiteral(node.arguments[0]), `${place} creates a dynamic Grip`);
      }
      if (ts.isComputedPropertyName(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.expression.getText() === 'TOOL') registrations.add(node.expression.name.text);
    });
  }
  assert.deepEqual([...registrations].sort(), tools);
});

test('the viewer uses static Grip declarations and supplied Taps throughout its source', () => {
  const names = new Set();
  for (const file of readdirSync(source, { recursive: true }).filter(name =>
    /\.[tj]sx?$/.test(name) && !name.includes('node_modules'))) {
    visit(file, (node, place) => {
      if (ts.isCallExpression(node) && node.expression.getText() === 'defineGrip') {
        assert.ok(ts.isStringLiteral(node.arguments[0]), `${place} creates a dynamic Grip`);
        const name = node.arguments[0].text;
        assert.ok(!names.has(name), `${place} redeclares ${name}`);
        names.add(name);
      }
      if (ts.isClassDeclaration(node)) {
        assert.ok(!node.heritageClauses?.some(clause => clause.getText().includes('Tap')), `${place} implements a custom Tap`);
      }
    });
  }
  assert.ok(names.size > 20);
});
