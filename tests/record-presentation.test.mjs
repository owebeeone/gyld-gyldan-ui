import assert from 'node:assert/strict';
import test from 'node:test';
import { presentRecord } from '../src/record-presentation.ts';

test('default fields use the concept type and shape while keeping authorized links actionable', () => {
  const opened = [];
  const row = { instructions: 'First\nSecond', presentation: { concept: 'InspectionWork', fields: [
    { name: 'review_required', type: 'boolean', shape: 'scalar', value: false },
    { name: 'objective', type: 'string', shape: 'scalar', source: 'instructions' },
    { name: 'attempt_count', type: 'bigint', shape: 'scalar', value: '9007199254740993' },
    { name: 'labels', type: 'string', shape: 'map', value: [{ key: 'phase', value: 'inspect' }] },
    { name: 'follows_up', type: 'concept_instance', shape: 'list', value: [
      { label: 'Previous task', kind: 'task', id: 'task-a' }, { label: 'Checklist' },
    ] },
    { name: 'scope', type: 'string', shape: 'scalar', value: '   ' },
  ] } };
  const view = presentRecord(row, (kind, id) => opened.push([kind, id]));
  assert.equal(view.concept, 'Inspection Work');
  assert.deepEqual(view.fields.map(field => field.name), ['review_required', 'objective', 'attempt_count', 'labels', 'follows_up']);
  assert.deepEqual(view.fields.map(field => field.entries.map(entry => entry.text)), [
    ['No'], ['First\nSecond'], ['9007199254740993'], ['inspect'], ['Previous task', 'Checklist'],
  ]);
  assert.equal(view.fields[3].entries[0].key, 'phase');
  assert.equal(view.fields[4].entries[1].open, undefined);
  view.fields[4].entries[0].open();
  assert.deepEqual(opened, [['task', 'task-a']]);
  assert.equal(presentRecord({ instructions: 'Older reply' }), undefined);
});
