import type { TaskFieldChanges } from './live-stream';
import { fieldLabel } from './record-presentation';

export type ReferenceChoice = Readonly<{ id: string; label: string; detail?: string }>;
export type TaskFieldValue = string | readonly ReferenceChoice[];
export type TaskFieldValues = Readonly<Record<string, TaskFieldValue>>;
export type TaskEditField = Readonly<{ name: string; label: string; value: TaskFieldValue; target?: string; blocked?: boolean }>;

export function readTaskFields(value: unknown): TaskEditField[] {
  if (!Array.isArray(value)) return [];
  const fields: TaskEditField[] = [];
  for (const entry of value) {
    if (!entry || typeof entry.name !== 'string' || !entry.name) continue;
    const label = fieldLabel(entry.name);
    if (entry.shape === 'scalar' && entry.type === 'string' && typeof entry.value === 'string') {
      fields.push({ name: entry.name, label, value: entry.value });
    }
    if (entry.shape === 'list' && entry.type === 'concept_instance') {
      const target = typeof entry.target === 'string' ? entry.target : undefined;
      if (entry.blocked === true) fields.push({ name: entry.name, label, value: [], target, blocked: true });
      else if (Array.isArray(entry.value) && entry.value.every(isChoice)) {
        fields.push({ name: entry.name, label, value: entry.value, target });
      }
    }
  }
  return fields;
}

export function isChoice(value: unknown): value is ReferenceChoice {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<ReferenceChoice>;
  return typeof row.id === 'string' && typeof row.label === 'string'
    && (row.detail === undefined || typeof row.detail === 'string');
}

export function taskFieldChanges(before?: TaskFieldValues, after?: TaskFieldValues): TaskFieldChanges {
  const patch: TaskFieldChanges = {};
  for (const [name, value] of Object.entries(after ?? {})) {
    const original = before?.[name];
    if (original === undefined || typeof original !== typeof value) continue;
    if (typeof value === 'string') {
      if (value !== original) patch[name] = value;
    } else if (Array.isArray(original) && (value.length !== original.length || value.some((item, index) => item.id !== original[index]?.id))) {
      patch[name] = value.map(item => item.id);
    }
  }
  return patch;
}
