import type { ReadPlan } from './catalog-reads';
import { presentRecord, type RecordPresentation } from './record-presentation';

export type Row = Record<string, unknown>;
type NamedOperation = 'task.list' | 'task.get' | 'workspace.list' | 'document.get' | 'document.requirements';
type Read = { rows: string | null; arguments: [string, string][] } & (
  { operation: NamedOperation } | { operation: 'query.run'; query_id: string; bindings: [string, 'record_id'][] }
);
type Field = { name: string; type: string; shape: string };
export type Collection = { label: string; concept: string; read: Read; unavailable?: string | null };
export type View = {
  id: string; label: string; concept: string; read: Read; category?: string | null;
  target?: string | null; filter_concept?: string | null; collection?: Collection | null;
  save?: 'document.update' | 'task.update' | null; unavailable?: string | null;
};
export type Form = { order: string[]; single_line: string[] };
export type ViewPackage = {
  revision: string; views: View[]; concepts: Record<string, Field[]>; forms?: Record<string, Form>;
  incoming?: Record<string, Collection[]>; concept_ids?: Record<string, string>;
};

const names = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');

const reads: ReadonlySet<string> = new Set([
  'task.list', 'task.get', 'workspace.list', 'document.get', 'document.requirements',
]);
export const text = (value: unknown) => typeof value === 'string' ? value : '';

function object(value: unknown): Row | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}

function validRead(value: unknown): value is Read {
  const read = object(value);
  if (!read || (read.rows !== null && typeof read.rows !== 'string') || !Array.isArray(read.arguments) ||
      !read.arguments.every(pair => Array.isArray(pair) && pair.length === 2 &&
        typeof pair[0] === 'string' && typeof pair[1] === 'string')) return false;
  if (read.operation !== 'query.run') return reads.has(text(read.operation));
  if (!text(read.query_id) || !read.rows || read.arguments.length || !Array.isArray(read.bindings)) return false;
  const seen = new Set<string>();
  return read.bindings.every(pair => {
    if (!Array.isArray(pair) || pair.length !== 2 || !text(pair[0]) || pair[1] !== 'record_id' || seen.has(pair[0])) return false;
    seen.add(pair[0]);
    return true;
  });
}

export function viewPackage(value: unknown): ViewPackage {
  const data = object(value);
  const concepts = object(data?.concepts);
  if (!data || !concepts || !text(data.revision) || !Array.isArray(data.views) ||
      Object.values(concepts).some(fields => !Array.isArray(fields) || fields.some(value => {
        const field = object(value);
        return !field || !text(field.name) || !text(field.type) || !text(field.shape);
      })) || (data.forms !== undefined && (!object(data.forms) || Object.values(object(data.forms)!).some(value => {
        const form = object(value);
        return !form || !names(form.order) || !names(form.single_line);
      })))) throw new Error('Glade returned an invalid view catalog.');
  const validReason = (value: unknown) => value == null || Boolean(text(value));
  const validCollection = (value: unknown) => {
    const collection = object(value);
    return collection && text(collection.label) && text(collection.concept) && validReason(collection.unavailable) &&
      (collection.unavailable || Object.hasOwn(concepts, text(collection.concept))) &&
      validRead(collection.read) && collection.read.rows;
  };
  const incoming = object(data.incoming);
  const conceptIds = object(data.concept_ids);
  if ((data.incoming !== undefined && (!incoming || Object.values(incoming).some(collections =>
      !Array.isArray(collections) || !collections.every(validCollection)))) ||
      (data.concept_ids !== undefined && (!conceptIds || Object.values(conceptIds).some(id => !text(id))))) {
    throw new Error('Glade returned invalid related view metadata.');
  }
  const ids = new Set<string>();
  for (const candidate of data.views) {
    const row = object(candidate);
    const id = text(row?.id);
    if (!row || !id || ids.has(id) || !text(row.label) || !validReason(row.unavailable) ||
        (!row.unavailable && !Object.hasOwn(concepts, text(row.concept))) ||
        !validRead(row.read) || (row.save != null &&
          !(row.save === 'document.update' && row.read.operation === 'document.get') &&
          !(row.save === 'task.update' && row.read.operation === 'task.get')) ||
        (row.collection != null && !validCollection(row.collection))) {
      throw new Error('Glade returned an invalid view definition.');
    }
    ids.add(id);
  }
  return data as unknown as ViewPackage;
}

function plannedRead(spec: Read, revision: string, recordId: string | undefined, max: number | 'all'): ReadPlan[string] {
  return {
    request: spec.operation === 'query.run' ? { op: spec.operation, args: {
      query_id: spec.query_id, package_revision: revision,
      inputs: Object.fromEntries(spec.bindings.flatMap(([input]) => recordId ? [[input, recordId]] : [])),
    } } : { op: spec.operation, args: { ...Object.fromEntries(spec.arguments), ...(recordId ? { record_id: recordId } : {}) } },
    ...(spec.rows ? { rows: spec.rows, pages: max } : {}),
    bindingRevision: revision,
  };
}

export const relatedKey = (index: number) => `related-${index}`;

export function relatedReads(collections: Collection[], revision: string, recordId: string, pages: number): ReadPlan {
  return Object.fromEntries(collections.flatMap((collection, index) => collection.unavailable ? [] : [[relatedKey(index), {
    ...plannedRead(collection.read, revision, recordId, pages),
    when: { result: 'record', field: 'id', value: recordId },
  }]]));
}

export function readPlan(view: View, definition: ViewPackage, recordId: string | undefined, pages: number): ReadPlan {
  const { revision } = definition;
  const plan: ReadPlan = {
    record: plannedRead(view.read, revision, recordId, pages),
    definition: { request: { op: 'workspace.views', args: {} }, bindingRevision: revision },
  };
  if (view.collection && !view.collection.unavailable) {
    const requirements = view.collection.read.operation === 'document.requirements';
    plan.related = {
      ...plannedRead(view.collection.read, revision, recordId, requirements ? 'all' : pages),
      ...(requirements ? {
        when: { result: 'record', field: 'concept', value: view.concept },
        argsFrom: { expected_revision: { result: 'record', field: 'revision' } },
      } : {}),
    };
  }
  return recordId && !view.read.rows
    ? { ...plan, ...relatedReads(definition.incoming?.[view.concept] ?? [], revision, recordId, pages) } : plan;
}

export function queryPresentation(
  row: Row, definition: ViewPackage, open: Parameters<typeof presentRecord>[1], openConcept: Parameters<typeof presentRecord>[2],
): RecordPresentation | undefined {
  const concept = text(row.concept);
  const values = object(row.fields);
  const fields = Object.hasOwn(definition.concepts, concept) ? definition.concepts[concept] : undefined;
  if (!values || !fields) return undefined;
  return presentRecord({ presentation: { concept, fields: fields.flatMap(field => Object.hasOwn(values, field.name)
    ? [{ ...field, value: values[field.name] }] : []) } }, open, openConcept);
}

export function schemaPresentation(
  row: Row | undefined, concept: string, fields: Field[] | undefined,
  open?: (kind: 'task' | 'document', id: string) => void,
): RecordPresentation | undefined {
  if (!row || !fields) return undefined;
  const known = object(row.presentation);
  const projected = Array.isArray(known?.fields) ? known.fields : [];
  return presentRecord({ ...row, presentation: { concept, fields: fields.flatMap(field => {
    if (field.name === 'title') return [];
    const existing = projected.map(object).find(item => item?.name === field.name);
    if (existing?.shape === field.shape && existing.type === field.type) return [existing];
    return field.type === 'concept_instance' || !Object.hasOwn(row, field.name)
      ? [] : [{ ...field, source: field.name }];
  }) } }, open);
}
