import { useRef, useState } from 'react';
import type { GyldRequest } from './live-connection';
import { DocumentSectionFields, ExistingSectionFields } from './document-sections';
import type { DocumentSectionDraft } from './live-stream';
import { priorityLabel } from './requirement-priority';
import { useWorkspaceMetadata } from './workspace-views';

const documentTypes = {
  Document: 'Document',
  RequirementsDocument: 'Requirements',
  Design: 'Design',
  PlanDocument: 'Plan',
  InstructionsDocument: 'Instructions',
  NoteDocument: 'Note',
} as const;

type DocumentType = keyof typeof documentTypes;

interface DocumentFields {
  id?: string;
  sectioned?: boolean;
  concept?: string;
  body?: string | null;
  description?: string | null;
}

function documentType(value: FormDataEntryValue | null): DocumentType {
  if (typeof value !== 'string' || !Object.hasOwn(documentTypes, value)) {
    throw new Error('Choose a document type.');
  }
  return value as DocumentType;
}

function initialRequirements(data: FormData) {
  const statements = data.getAll('requirement_statement');
  const criteria = data.getAll('requirement_criteria');
  const priority = data.getAll('requirement_priority');
  if (!statements.length) {
    throw new Error('Add at least one requirement.');
  }
  return statements.map((value, index) => {
    const statement = String(value).trim();
    const acceptanceCriteria = String(criteria[index] ?? '').trim();
    if (!statement || !acceptanceCriteria) {
      throw new Error(`Enter a statement and acceptance criteria for Requirement ${index + 1}.`);
    }
    const rank = String(priority[index] ?? '');
    return {
      statement,
      acceptance_criteria: acceptanceCriteria,
      ...(rank ? { priority: rank } : {}),
    };
  });
}

export function documentArgs(data: FormData, record?: DocumentFields): GyldRequest['args'] {
  const concept = record ? record.concept : documentType(data.get('concept'));
  const description = String(data.get('description') ?? '');
  if (concept === 'RequirementsDocument' && !description.trim()) {
    throw new Error('Describe what the requirements are for.');
  }
  const sectionRevision = data.get('section_revision');
  if (record?.sectioned && typeof sectionRevision !== 'string') {
    throw new Error('Load the current sections before saving this document.');
  }
  const draft = data.get('section_changes');
  const sections = typeof draft === 'string' ? JSON.parse(draft) as DocumentSectionDraft[] : [];
  return {
    body: String(data.get('body') ?? ''),
    ...(record || description.trim() ? { description } : {}),
    ...(!record && concept && concept !== 'Document' ? { concept } : {}),
    ...(!record && concept === 'RequirementsDocument' ? { requirements: initialRequirements(data) } : {}),
    ...(!record && sections.length ? { sections } : {}),
    ...(record?.sectioned && sections.length && typeof sectionRevision === 'string'
      ? { section_edit: { expected_revision: sectionRevision, items: sections } } : {}),
  };
}

export function DocumentFormFields({ record }: { record?: DocumentFields }) {
  const { metadata } = useWorkspaceMetadata();
  const priority = metadata?.requirement_priority;
  const [concept, setConcept] = useState<DocumentType>('Document');
  const [rows, setRows] = useState([0]);
  const nextRow = useRef(1);
  const isRequirements = (record ? record.concept : concept) === 'RequirementsDocument';

  function addRequirement() {
    const id = nextRow.current++;
    setRows(previous => [...previous, id]);
  }

  return <>
    {!record && <label>Document type
      <select name="concept" value={concept} onChange={event => setConcept(documentType(event.target.value))}>
        {Object.entries(documentTypes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>}
    <label>Body<textarea name="body" rows={8} defaultValue={record?.body ?? ''} /></label>
    <label>{isRequirements ? 'Description' : 'Description (optional)'}
      <input name="description" required={isRequirements} defaultValue={record?.description ?? ''} />
    </label>
    {record?.sectioned && record.id && <ExistingSectionFields recordId={record.id} />}
    {!record && <fieldset hidden={isRequirements} disabled={isRequirements} className="gyld-new-document-sections">
      <DocumentSectionFields />
    </fieldset>}
    {!record && <div hidden={!isRequirements}>
      <fieldset disabled={!isRequirements}>
        <legend>Requirements</legend>
        {rows.map((id, index) => (
          <fieldset key={id} className="gyld-requirement-input">
            <legend>Requirement {index + 1}</legend>
            <label>Statement
              <textarea name="requirement_statement" rows={2} required />
            </label>
            <label>Acceptance criteria
              <textarea name="requirement_criteria" rows={3} required />
            </label>
            <label>Priority
              {priority?.choices ? <select name="requirement_priority" defaultValue="" required={priority.required}>
                <option value="" disabled={priority.required}>{priority.required ? 'Choose priority' : 'Unspecified'}</option>
                {priority.choices.map(value => <option key={value} value={value}>{priorityLabel(value)}</option>)}
              </select> : <input name="requirement_priority" required={priority?.required} />}
            </label>
            <div className="gyld-actions">
              <button type="button" disabled={rows.length === 1}
                onClick={() => setRows(previous => previous.filter(row => row !== id))}>
                Remove requirement {index + 1}
              </button>
            </div>
          </fieldset>
        ))}
        <div className="gyld-actions">
          <button type="button" onClick={addRequirement}>Add requirement</button>
        </div>
      </fieldset>
    </div>}
  </>;
}
