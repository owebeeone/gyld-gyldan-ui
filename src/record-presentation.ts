type OpenReference = (kind: 'task' | 'document', id: string) => void;
/** Opens any other browsable record, which the supplier labels with its concept. */
type OpenConceptRecord = (conceptId: string, id: string, label: string) => void;

interface DisplayValue {
  text: string;
  open?: () => void;
}

export interface RecordPresentation {
  concept: string;
  fields: ReadonlyArray<{
    name: string;
    label: string;
    type: string;
    shape: 'scalar' | 'list' | 'map';
    entries: ReadonlyArray<DisplayValue & { key?: string }>;
  }>;
}

export function fieldLabel(name: string) {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function displayValue(type: string, value: unknown, open?: OpenReference, openConcept?: OpenConceptRecord): DisplayValue | undefined {
  switch (type) {
    case 'string': return typeof value === 'string' && value.trim() ? { text: value } : undefined;
    case 'boolean': return typeof value === 'boolean' ? { text: value ? 'Yes' : 'No' } : undefined;
    case 'number':
      if (typeof value === 'number' && Number.isFinite(value)) return { text: String(value) };
      // Gyldan can return an exact integer outside JavaScript's safe range.
      if (typeof value === 'string' && /^-?\d+$/.test(value)) return { text: value };
      return undefined;
    case 'bigint': return typeof value === 'string' && /^-?\d+$/.test(value) ? { text: value } : undefined;
    case 'concept_instance': {
      const ref = object(value);
      if (typeof ref?.label !== 'string' || !ref.label.trim()) return undefined;
      const { label: text, id, kind, concept_id: conceptId } = ref;
      const action = open && typeof id === 'string' && (kind === 'task' || kind === 'document')
        ? () => open(kind, id)
        : openConcept && kind === 'record' && typeof id === 'string' && typeof conceptId === 'string'
          ? () => openConcept(conceptId, id, text) : undefined;
      return { text, open: action };
    }
    default: return undefined;
  }
}

export function presentRecord(record: object | undefined, open?: OpenReference,
  openConcept?: OpenConceptRecord): RecordPresentation | undefined {
  const row = object(record);
  const presentation = object(row?.presentation);
  if (!row || typeof presentation?.concept !== 'string' || !Array.isArray(presentation.fields)) return undefined;
  const fields: Array<RecordPresentation['fields'][number]> = [];
  for (const candidate of presentation.fields) {
    const field = object(candidate);
    if (!field || typeof field.name !== 'string' || typeof field.type !== 'string') continue;
    const { name, type, shape } = field;
    if (shape !== 'scalar' && shape !== 'list' && shape !== 'map') continue;
    const value = typeof field.source === 'string' && Object.hasOwn(row, field.source) ? row[field.source] : field.value;
    const values = shape === 'scalar' ? [value] : Array.isArray(value) ? value : [];
    const entries: Array<DisplayValue & { key?: string }> = [];
    for (const item of values) {
      const pair = shape === 'map' ? object(item) : undefined;
      const display = displayValue(type, shape === 'map' ? pair?.value : item, open, openConcept);
      if (display) entries.push({ ...display, key: typeof pair?.key === 'string' ? pair.key : undefined });
    }
    if (entries.length) fields.push({ name, label: fieldLabel(name), type, shape, entries });
  }
  return { concept: fieldLabel(presentation.concept), fields };
}
