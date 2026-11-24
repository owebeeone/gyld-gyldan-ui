import type { GyldRequest } from './live-stream';
import type { RecordPresence } from './record-handles';
import type { RequirementPriorityDefinition } from './requirement-priority';

export interface EditableRequirement extends RecordPresence {
  id: string;
  revision: string;
  statement: string | null;
  acceptance_criteria: string | null;
  priority: string | null;
  status: string | null;
}

export interface RequirementValues {
  statement: string;
  acceptance_criteria: string;
  priority: string;
}

export interface EditableDocument {
  id: string;
  title: string | null;
  body?: string | null;
  description?: string | null;
  revision: string;
  requirement_priority?: RequirementPriorityDefinition;
}

export function requirementValues(row: EditableRequirement): RequirementValues {
  return { statement: row.statement ?? '', acceptance_criteria: row.acceptance_criteria ?? '', priority: row.priority ?? '' };
}

export function documentValues(row: EditableDocument) {
  return { title: row.title ?? '', body: row.body ?? '', description: row.description ?? '' };
}

export async function readEditableRequirements(
  invoke: <T>(request: GyldRequest, signal?: AbortSignal) => Promise<T>,
  documentId: string, revision: string, signal?: AbortSignal,
) {
  const items = new Map<string, EditableRequirement>();
  const cursors = new Set<string>();
  let after: string | undefined;
  do {
    signal?.throwIfAborted();
    const page = await invoke<{ items: EditableRequirement[]; next_after: string | null; document_revision: string }>({
      v: 1, op: 'document.requirements',
      args: { record_id: documentId, expected_revision: revision, ...(after ? { after } : {}) },
    }, signal);
    signal?.throwIfAborted();
    if (page.document_revision !== revision) {
      throw new Error('The document changed while its requirements were loading. Reload it to continue.');
    }
    for (const row of page.items) {
      if (typeof row.revision !== 'string' || !row.revision) {
        throw new Error('The requirement revision is missing. Reload the document to continue.');
      }
      items.set(row.id, row);
    }
    after = page.next_after ?? undefined;
    if (after) {
      if (cursors.has(after)) {
        throw new Error('The requirements listing repeated a page.');
      }
      cursors.add(after);
    }
  } while (after);
  return [...items.values()];
}
