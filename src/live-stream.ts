export { GyldCommandError } from './catalog-command-error';

export type WorkspaceView = 'documents' | 'folders' | 'folder-entries' | 'sessions' | 'concepts' | 'activity' | 'release';

export interface RequirementDraft {
  statement: string;
  acceptance_criteria: string;
  priority?: string;
}

export interface RequirementUpdate extends RequirementDraft {
  record_id: string;
  expected_revision: string;
  priority: string;
}

export interface SectionDiagramDraft {
  id?: string;
  format: 'graphviz-dot';
  source: string;
}

export interface DocumentSectionDraft {
  id?: string;
  section_number: string;
  title: string;
  body: string;
  diagrams: SectionDiagramDraft[];
}

export interface DocumentSectionEdit {
  expected_revision: string;
  items: DocumentSectionDraft[];
}

export type TaskFieldChanges = Record<string, string | string[]>;
export type RecordChanges = Record<string, { property_id: string; base: string | null; value: string | null }>;
type QueryInputs = Record<string, string | number | boolean>;

export type GyldRequest = {
  v: 1;
  op: 'task.create' | 'document.create' | 'task.update' | 'document.update'
    | 'task.get' | 'task.list' | 'task.history' | 'task.references' | 'task.note' | 'task.transition'
    | 'document.get' | 'document.requirements' | 'document.sections' | 'workspace.get' | 'workspace.list' | 'workspace.views'
    | 'concept.records' | 'concept.record' | 'concept.counts' | 'query.run' | 'record.update' | 'record.references'
    | 'handle.create' | 'handle.list' | 'record.provenance' | 'session.inspect'
    | 'folder.create' | 'folder.move' | 'folder.remove' | 'command.status';
  args: Record<string, string | number | boolean | RequirementDraft[] | RequirementUpdate | DocumentSectionDraft[] | DocumentSectionEdit | TaskFieldChanges | RecordChanges | QueryInputs>;
  request_id?: string;
};

export type GyldSelection = { handleId: string | null; revision: number };
