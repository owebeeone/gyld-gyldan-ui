import assert from 'node:assert/strict';
import test from 'node:test';
import { canSplitFolderResults, folderMemberType, hasVerticalSplit, readFolderResults } from '../src/folder-results-model.ts';

test('folder type labels distinguish document subtypes and artifact subtypes', () => {
  for (const [concept, label] of Object.entries({
    Document: 'Documents', RequirementsDocument: 'Requirements', Design: 'Designs',
    PlanDocument: 'Plans', InstructionsDocument: 'Instructions', NoteDocument: 'Notes',
    CustomDocument: 'CustomDocument',
  })) {
    assert.equal(folderMemberType({ id: concept, kind: 'document', concept }), label);
  }
  assert.equal(folderMemberType({ id: 't', kind: 'task' }), 'Tasks');
  assert.equal(folderMemberType({ id: 't', kind: 'artifact', concept: 'DocumentTemplate' }), 'Document templates');
  assert.equal(folderMemberType({ id: 'a', kind: 'artifact', concept: 'Artifact' }), 'Artifacts');
  assert.equal(folderMemberType({ id: 'a', kind: 'artifact', concept: 'CustomArtifact' }), 'CustomArtifact');
});

test('results inspect later pages and deduplicate without mixing types', async () => {
  const calls = [];
  const design = { id: 'design', title: 'Design', kind: 'document', concept: 'Design' };
  const result = await readFolderResults(async after => {
    calls.push(after);
    if (after === undefined) {
      return { items: [{ id: 'plan', kind: 'document', concept: 'PlanDocument' }], next_after: 'one', folder_title: 'Project' };
    }
    if (after === 'one') {
      return { items: [design], next_after: 'two' };
    }
    return { items: [design, { id: 'note', kind: 'document', concept: 'NoteDocument' }], next_after: null };
  }, 'Designs', new AbortController().signal);
  assert.deepEqual(calls, [undefined, 'one', 'two']);
  assert.deepEqual(result, { items: [design], folderTitle: 'Project' });
});

test('repeated pages and read failures are errors, not empty folders', async () => {
  await assert.rejects(readFolderResults(async () => ({ items: [], next_after: 'repeat' }),
    'Designs', new AbortController().signal), /repeated a page/);
  await assert.rejects(readFolderResults(async () => { throw new Error('Offline'); },
    'Designs', new AbortController().signal), /Offline/);
});

test('handle switch cancellation discards a late page', async () => {
  const controller = new AbortController();
  let reads = 0;
  await assert.rejects(readFolderResults(async () => {
    reads++;
    controller.abort();
    return { items: [{ id: 'old', kind: 'document', concept: 'Design' }], next_after: 'more' };
  }, 'Designs', controller.signal), { name: 'AbortError' });
  assert.equal(reads, 1);
});

test('split requires unobscured unused lower space and useful pane sizes', () => {
  assert.equal(canSplitFolderResults(800, 280, false, false), true);
  assert.equal(canSplitFolderResults(500, 180, false, false), false);
  assert.equal(canSplitFolderResults(800, 430, false, false), false);
  assert.equal(canSplitFolderResults(800, 280, true, false), false);
  assert.equal(canSplitFolderResults(800, 280, false, true), false);
});

test('existing vertical split is detected only along the explorer path', () => {
  const tree = { id: 'root', direction: 'row', children: [
    { id: 'navigation' },
    { id: 'other', direction: 'column', children: [{ id: 'detail' }, { id: 'activity' }] },
  ] };
  assert.equal(hasVerticalSplit(tree, 'navigation'), false);
  assert.equal(hasVerticalSplit(tree, 'detail'), true);
  assert.equal(hasVerticalSplit(tree, 'missing'), false);
});
