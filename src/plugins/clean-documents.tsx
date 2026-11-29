import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { GripInput, GripTextarea, useGrip } from '@owebeeone/grip-react';
import { TOOL, locationLink } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { documentListTaps, documentRecordTaps, DOCUMENT_LIST, DOCUMENT_LIST_INTENT, DOCUMENT_LIST_ERROR,
  DOCUMENT_VIEW, DOCUMENT_DRAFT, DOCUMENT_INTENT, DOCUMENT_REPORT, DOCUMENT_UUID, DOCUMENT_SYNC, MORE_DOCUMENTS,
  DIAGRAMS, LEGACY_DOCUMENT, types, type Concept } from './clean-documents-taps';
import { READ_STATUS, READ_REFRESH } from '../catalog-reads';
import type { RequirementDraft } from '../live-stream';
import { priorityLabel, type RequirementPriorityDefinition } from '../requirement-priority';
import { RecordHandles } from '../record-handles';
import { writeFolderDrag } from '../folder-drag';
import { gripTextField } from '../grip-text-field';
import '../live-records.css';
import '../requirements-document.css';

export const DOCUMENTS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Documents.Plugin');

export function registerCleanDocuments(storage: IndexedViewer) {
  addEntry(DOCUMENTS_PLUGIN, { tools: {
    [TOOL.documents]: { label: 'Document List', role: 'navigation', defaultSize: { w: 650, h: 560 },
      linkFields: [locationLink], windowComponent: DocumentListEntry,
      tabTaps: (tabId, params) => documentListTaps(storage, tabId, params),
    },
    [TOOL.documentRecord]: { label: 'Document Viewer/Editor', role: 'detail', defaultSize: { w: 700, h: 600 },
      linkFields: [locationLink], windowComponent: DocumentRecord, tabTaps: tabId => documentRecordTaps(storage, tabId),
    },
  } });
}

function DocumentListEntry() {
  return useGrip(LEGACY_DOCUMENT) ? <DocumentRecord /> : <DocumentList />;
}

function DocumentList() {
  const list = useGrip(DOCUMENT_LIST);
  const act = useGrip(DOCUMENT_LIST_INTENT);
  const error = useGrip(DOCUMENT_LIST_ERROR);
  const refresh = useGrip(READ_REFRESH);
  const status = useGrip(READ_STATUS)?.state;
  const paging = useGrip(MORE_DOCUMENTS);
  const openId = useGrip(DOCUMENT_UUID);
  if (!list || !act) return <section className="gyld-view"><h2>Document List</h2><p>Connect to Gyldan to view documents.</p></section>;
  return <section className="gyld-view">
    <header className="gyld-view-header"><div><h2>Document List</h2><p>{list.title}</p></div>
      {list.writable && <button type="button" onClick={() => act({ kind: 'new' })}>New Document</button>}
    </header>
    <section className="gyld-section" aria-label="Project documents"><h3>Project documents</h3>
      <button type="button" onClick={() => refresh?.refresh(true)}>Refresh documents</button>
      {(status?.type === 'error' || status?.type === 'stale-with-error') && <p role="alert">{status.error.message}</p>}
      {list.rows ? list.rows.length ? <ul className="gyld-list">{list.rows.map(row => <li key={row.id}>
        <button type="button" draggable={list.writable} onDragStart={event => writeFolderDrag(event, list.mount, row.id)}
          onClick={() => act({ kind: 'open', value: row.id })}>{row.title ?? 'Untitled document'}</button><RecordHandles record={row} />
      </li>)}</ul> : <p>No documents.</p> : <p role="status">Loading documents…</p>}
      {list.next && <button type="button" onClick={paging}>Load more documents</button>}
      <form className="gyld-record-form" onSubmit={event => { event.preventDefault(); act({ kind: 'open-id' }); }}>
        <label>Record ID<GripInput {...gripTextField(DOCUMENT_UUID, openId ?? '', value => act({ kind: 'uuid', value }))} /></label>
        <button type="submit">Open document</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
  </section>;
}

function DocumentRecord() {
  const state = useGrip(DOCUMENT_VIEW);
  const draft = useGrip(DOCUMENT_DRAFT);
  const act = useGrip(DOCUMENT_INTENT);
  const report = useGrip(DOCUMENT_REPORT);
  useGrip(DOCUMENT_SYNC);
  const load = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const images = useGrip(DIAGRAMS);
  if (!state || !act) return <section className="gyld-view"><h2>Document Viewer/Editor</h2><p>Connect to Gyldan to view this document.</p></section>;
  return <section className="gyld-view">
    <header className="gyld-view-header"><div><h2>Document Viewer/Editor</h2><p>{state.title}</p></div>
      <button type="button" onClick={() => act({ kind: 'back' })}>Back to documents</button>
    </header>
    {report?.message && <p role="status">{report.message}</p>}
    {report?.error && (!draft || !state.requirementRows.some(item => item.record.id === report.requirement)) && <p role="alert">{report.error}</p>}
    {(load?.type === 'error' || load?.type === 'stale-with-error') && <p role="alert">{load.error.message} <button type="button" onClick={() => refresh?.retry(true)}>Retry</button></p>}
    {state.wrongHandle ? <p>This document belongs to a different handle. Return to that handle to open it.</p>
      : draft ? <DocumentEditor key={state.newDocument ? state.mount : draft.id} />
      : state.row ? <section className="gyld-section" aria-label="Document details">
        <h3>{state.row.title ?? 'Untitled document'}</h3><RecordHandles record={state.row} />
        <p>{state.row.description}</p><p className="gyld-record-instructions">{state.row.body}</p>
        <dl className="gyld-fields"><dt>Record ID</dt><dd><code>{state.row.id}</code></dd><dt>Revision</dt><dd>{state.row.revision}</dd></dl>
        {state.row.editable && state.canWrite && <button type="button" onClick={() => act({ kind: 'edit' })}>Edit Document</button>}
        {state.row.sectioned && <section aria-label="Document sections"><h4>Sections</h4>
          {state.sections.map(section => <section className="gyld-section" key={section.id ?? section.section_number}>
            <h5>{section.section_number} {section.title}</h5><p className="gyld-record-instructions">{section.body}</p>
            {section.diagrams.map((diagram, index) => <figure key={diagram.id ?? index}>
              <Diagram source={diagram.source} preview={images?.[diagram.source]} />
              <details><summary>Graphviz DOT source</summary><pre>{diagram.source}</pre></details>
            </figure>)}
          </section>)}
        </section>}
        {state.row.concept === 'RequirementsDocument' && <section aria-label="Linked requirements">
          <h4>Linked requirements</h4>
          {state.requirements.length ? <ul>{state.requirements.map(req => <li key={req.id}>
            <strong>{req.statement}</strong><RecordHandles record={req} /><p>{req.acceptance_criteria}</p>
            <p>{req.priority} {req.status}</p></li>)}</ul> : <p>No requirements are linked to this document.</p>}
        </section>}
      </section> : state.selected ? <p role="status">Opening document…</p> : <p>Choose a document from the list.</p>}
  </section>;
}

function Diagram({ source, preview }: { source: string; preview?: Readonly<{ url?: string; error?: string }> }) {
  return preview?.url ? <img alt="Graphviz diagram" src={preview.url} style={{ maxWidth: '100%' }} />
    : preview?.error ? <p role="alert">{preview.error}</p> : source.trim() ? <p role="status">Rendering diagram…</p> : null;
}

function DocumentEditor() {
  const state = useGrip(DOCUMENT_VIEW);
  const draft = useGrip(DOCUMENT_DRAFT);
  const act = useGrip(DOCUMENT_INTENT);
  const report = useGrip(DOCUMENT_REPORT);
  const images = useGrip(DIAGRAMS);
  if (!state || !act || !draft) return null;
  const requirements = draft.concept === 'RequirementsDocument';
  const busy = Boolean(report?.busy);
  const lock = busy || state.locked;
  return <form className="gyld-section gyld-record-form" noValidate
    aria-label={state.newDocument ? 'New Document' : requirements ? 'Edit requirements document' : 'Edit document'}
    onSubmit={event => { event.preventDefault(); act({ kind: 'save' }); }}>
    <h3>{state.newDocument ? `Create in ${state.title}` : 'Edit Document'}</h3>
    <fieldset disabled={lock}>
      {state.newDocument && <label>Document type<select value={draft.concept}
        onChange={event => act({ kind: 'type', value: event.currentTarget.value as Concept })}>
        {Object.entries(types).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>}
      <label>Title<GripInput name="title" required
        {...gripTextField(DOCUMENT_DRAFT, draft.title, value => act({ kind: 'field', name: 'title', value }))} /></label>
      <label>Description<GripTextarea name="description" required={requirements}
        {...gripTextField(DOCUMENT_DRAFT, draft.description, value => act({ kind: 'field', name: 'description', value }))} /></label>
      <label>Body (Markdown)<GripTextarea name="body"
        {...gripTextField(DOCUMENT_DRAFT, draft.body, value => act({ kind: 'field', name: 'body', value }))} /></label>
      {draft.sectioned && <section aria-label="Document sections"><h4>Sections</h4>
        {draft.sections.map((section, index) => <fieldset className="gyld-requirement-input" key={section.id ?? index}>
          <legend>Section {section.section_number}</legend>
          <label>Section number<GripInput {...gripTextField(DOCUMENT_DRAFT, section.section_number,
            value => act({ kind: 'section', index, field: 'section_number', value }))} /></label>
          <label>Section title<GripInput {...gripTextField(DOCUMENT_DRAFT, section.title,
            value => act({ kind: 'section', index, field: 'title', value }))} /></label>
          <label>Section Markdown<GripTextarea {...gripTextField(DOCUMENT_DRAFT, section.body,
            value => act({ kind: 'section', index, field: 'body', value }))} /></label>
          {section.diagrams.map((diagram, i) => <fieldset key={diagram.id ?? i}><legend>Diagram</legend>
            <label>Diagram format<select value={diagram.format} onChange={() => {}}><option value="graphviz-dot">Graphviz DOT</option></select></label>
            <label>DOT source<GripTextarea {...gripTextField(DOCUMENT_DRAFT, diagram.source,
              source => act({ kind: 'diagram', index, diagram: i, source }))} /></label>
            <Diagram source={diagram.source} preview={images?.[diagram.source]} />
            <button type="button" onClick={() => act({ kind: 'remove-diagram', index, diagram: i })}>Remove diagram</button>
          </fieldset>)}
          <button type="button" onClick={() => act({ kind: 'add-diagram', index })}>Add diagram</button>
          <button type="button" onClick={() => act({ kind: 'remove-section', index })}>Remove section</button>
        </fieldset>)}
        <button type="button" onClick={() => act({ kind: 'add-section' })}>Add section</button>
      </section>}
      {requirements && <section aria-label="Linked requirements">
        <h4>Linked requirements</h4>
        {state.newDocument ? <>
          {draft.requirements.map((req, index) => <fieldset key={index}><legend>Requirement {index + 1}</legend>
            <RequirementFields requirement={req} definition={state.priority} change={(field, value) => act({ kind: 'requirement', field, value, index })} />
            <button type="button" onClick={() => act({ kind: 'remove-requirement', index })}>Remove requirement</button></fieldset>)}
          <button type="button" onClick={() => act({ kind: 'add-requirement' })}>Add requirement</button>
        </> : state.requirementRows.map(({ record, values, stale, validPriority }, index) =>
          <fieldset key={record.id} data-requirement-id={record.id} className="gyld-requirement-input">
            <legend>Requirement {index + 1}</legend>
            {report?.requirement === record.id && report.error && <p role="alert">{report.error}</p>}
            <RecordHandles record={record} />{record.status && <p>{record.status}</p>}
            <RequirementFields requirement={values} definition={state.priority} invalidPriority={!validPriority}
              change={(field, value) => act({ kind: 'requirement-field', id: record.id, field, value })} />
            {!validPriority && <p className="gyld-meta">Invalid stored priority. Choose a valid priority before saving this requirement.</p>}
            {stale && <div><p>This requirement changed on Gyldan.</p>
              <button type="button" onClick={() => act({ kind: 'reset-requirement', id: record.id })}>Use current requirement values</button></div>}
          </fieldset>)}
      </section>}
      {state.missingRequirements.map(id => <div key={id}>
        <p>Draft for unavailable requirement {id}</p>
        <button type="button" onClick={() => act({ kind: 'reset-requirement', id })}>Discard unavailable requirement draft</button>
      </div>)}
      {state.staleDocument && <div><p>The document fields changed on Gyldan.</p>
        <button type="button" onClick={() => act({ kind: 'reset-document' })}>Use current document values</button></div>}
      <div className="gyld-actions">
        <button type="submit" disabled={requirements && !state.newDocument && !state.dirty}>
          {state.newDocument ? 'Create document' : requirements ? 'Save' : 'Save document'}</button>
        <button type="button" onClick={() => act({ kind: 'cancel' })}>{requirements && !state.newDocument ? 'Discard remaining edits' : 'Cancel'}</button>
      </div>
    </fieldset>
    {(draft.recovery || !state.newDocument && !draft.attempt) && <button type="button" disabled={busy} onClick={() => act({ kind: 'reload' })}>
      {draft.recovery && requirements ? 'Reload current values; keep drafts' : 'Reload document'}</button>}
    {!busy && draft.attempt && !draft.recovery && !report?.message && <p role="status">Use Pending saves to check the save outcome.</p>}
  </form>;
}

function RequirementFields({ requirement, change, definition, invalidPriority }: {
  requirement: RequirementDraft; change: (field: keyof RequirementDraft, value: string) => void;
  definition?: RequirementPriorityDefinition; invalidPriority?: boolean;
}) {
  const priority = requirement.priority ?? '';
  const choices = definition?.choices;
  return <><label>Statement<GripTextarea name="statement" required
    {...gripTextField(DOCUMENT_VIEW, requirement.statement, value => change('statement', value))} /></label>
    <label>Acceptance criteria<GripTextarea name="acceptance_criteria" required
      {...gripTextField(DOCUMENT_VIEW, requirement.acceptance_criteria, value => change('acceptance_criteria', value))} /></label>
    <label>Priority{choices ? <select name="priority" required={definition.required} value={priority} onChange={event => change('priority', event.currentTarget.value)}>
      <option value="" disabled={definition.required}>{definition.required ? 'Choose priority' : 'Unspecified'}</option>
      {invalidPriority && priority && !choices.includes(priority) && <option value={priority} disabled>Invalid stored priority: {priority}</option>}
      {choices.map(value => <option key={value} value={value}>{priorityLabel(value)}</option>)}</select>
      : <GripInput name="priority" required={definition?.required}
        {...gripTextField(DOCUMENT_VIEW, priority, value => change('priority', value))} />}</label></>;
}
