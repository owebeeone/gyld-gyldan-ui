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

export type GyldRequest = {
  v: 1;
  op: 'task.create' | 'document.create' | 'task.update' | 'document.update'
    | 'task.get' | 'task.list' | 'task.history' | 'task.note' | 'task.transition'
    | 'document.get' | 'document.requirements' | 'document.sections' | 'workspace.get' | 'workspace.list'
    | 'handle.create' | 'handle.list' | 'record.provenance'
    | 'folder.create' | 'folder.move' | 'folder.remove' | 'command.status';
  args: Record<string, string | boolean | RequirementDraft[] | RequirementUpdate | DocumentSectionDraft[] | DocumentSectionEdit>;
  request_id?: string;
};

export type GyldSelection = { handleId: string | null; revision: number };
