import assert from 'node:assert/strict';
import test from 'node:test';
import { readEditableRequirements } from '../src/requirements-edit-model.ts';

test('editing loads every page at the document revision with full values and identities', async () => {
  const calls = [];
  const long = 'Full requirement text. '.repeat(300);
  const rows = [{ id: 'a', revision: '1', statement: long }, { id: 'b', revision: '2', acceptance_criteria: long }];
  const result = await readEditableRequirements(async request => {
    calls.push(request);
    return { items: request.args.after ? [rows[0], rows[1]] : [rows[0]],
      document_revision: 'document-1', next_after: request.args.after ? null : 'a' };
  }, 'document', 'document-1');
  assert.deepEqual(result, rows);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.args.expected_revision === 'document-1'));
});

test('a changed document, repeated cursor or missing requirement version refuses editing', async () => {
  await assert.rejects(readEditableRequirements(async () => ({ items: [], document_revision: 'new' }), 'd', 'old'), /changed/);
  await assert.rejects(readEditableRequirements(async () => ({
    items: [{ id: 'a', revision: '1' }], document_revision: 'v', next_after: 'a',
  }), 'd', 'v'), /repeated/);
  await assert.rejects(readEditableRequirements(async () => ({
    items: [{ id: 'a' }], document_revision: 'v', next_after: null,
  }), 'd', 'v'), /revision is missing/);
});

test('a handle switch aborts an outstanding editor read', async () => {
  const controller = new AbortController();
  await assert.rejects(readEditableRequirements(async () => {
    controller.abort();
    return { items: [], document_revision: 'v', next_after: null };
  }, 'd', 'v', controller.signal), { name: 'AbortError' });
});
