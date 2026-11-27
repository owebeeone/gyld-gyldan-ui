import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { TOOL, locationLink } from '../tool-links';
import type { IndexedViewer } from '../indexed-viewer';
import { documentsTabTaps, DOCUMENT_VIEW, DOCUMENT_INTENT, DOCUMENT_REPORT, DOCUMENT_UUID, MORE_DOCUMENTS, DIAGRAMS, types, type DocumentView, type Draft, type Row, type Intent, type Concept } from './clean-documents-taps';
import { READ_RESULT, READ_STATUS, READ_REFRESH } from '../catalog-reads';
import type { RequirementDraft } from '../live-stream';
import { priorityLabel } from '../requirement-priority';
import { RecordHandles } from '../record-handles';
import { writeFolderDrag } from '../folder-drag';
import '../live-records.css';
import '../requirements-document.css';

export const DOCUMENTS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Documents.Plugin');

export function registerCleanDocuments(storage: IndexedViewer) {
  addEntry(DOCUMENTS_PLUGIN, { tools: {
    [TOOL.documents]: { label: 'Documents', role: 'detail', defaultSize: { w: 700, h: 600 },
      linkFields: [locationLink], windowComponent: Documents, tabTaps: tabId => documentsTabTaps(storage, tabId),
    },
  } });
}

function Documents() {
  const state = useGrip(DOCUMENT_VIEW);
  const act = useGrip(DOCUMENT_INTENT);
  const report = useGrip(DOCUMENT_REPORT);
  const data = useGrip(READ_RESULT);
  const load = useGrip(READ_STATUS)?.state;
  const refresh = useGrip(READ_REFRESH);
  const paging = useGrip(MORE_DOCUMENTS);
  const openId = useGrip(DOCUMENT_UUID);
  const images = useGrip(DIAGRAMS);
  if (!state || !act) return <section className="gyld-view"><h2>Documents</h2><p>Connect to Gyldan to view documents.</p></section>;
  const rows = (data?.list?.items ?? []) as Row[];
  return <section className="gyld-view">
    <header className="gyld-view-header"><div><h2>Documents</h2><p>{state.title}</p></div>
      {!state.draft && <div className="gyld-actions">
        {state.selected && <button onClick={() => act({ kind: 'back' })}>Back to documents</button>}
        {state.canWrite && <button onClick={() => act({ kind: 'new' })}>New Document</button>}
      </div>}
    </header>
    {report?.message && <p role="status">{report.message}</p>}
    {report?.error && <p role="alert">{report.error}</p>}
    {load?.type === 'error' && <p role="alert">{load.error.message} <button onClick={() => refresh?.retry(true)}>Retry</button></p>}
    {state.draft ? <DocumentEditor {...{ state, act, images }} draft={state.draft} busy={Boolean(report?.busy)} />
      : state.selected ? state.row ? <section className="gyld-section" aria-label="Document details">
        <h3>{state.row.title ?? 'Untitled document'}</h3><RecordHandles record={state.row} />
        <p>{state.row.description}</p><p className="gyld-record-instructions">{state.row.body}</p>
        <dl className="gyld-fields"><dt>Record ID</dt><dd><code>{state.row.id}</code></dd><dt>Revision</dt><dd>{state.row.revision}</dd></dl>
        {state.row.editable && <button onClick={() => act({ kind: 'edit' })}>Edit Document</button>}
        {state.row.sectioned && <section aria-label="Document sections"><h4>Sections</h4>
          {state.sections.map(section => <section className="gyld-section" key={section.id ?? section.section_number}>
            <h5>{section.section_number} {section.title}</h5><p className="gyld-record-instructions">{section.body}</p>
            {section.diagrams.map((diagram, index) => <figure key={diagram.id ?? index}>
              <Diagram source={diagram.source} images={images} />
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
      </section> : <p role="status">Opening document…</p>
      : <section className="gyld-section" aria-label="Project documents"><h3>Project documents</h3>
        <button onClick={() => refresh?.refresh(true)}>Refresh documents</button>
        {data?.list ? rows.length ? <ul className="gyld-list">{rows.map(row => <li key={row.id}>
          <button draggable={state.canWrite} onDragStart={event => writeFolderDrag(event, state.mount, row.id)}
            onClick={() => act({ kind: 'open', value: row.id })}>{row.title ?? 'Untitled document'}</button><RecordHandles record={row} />
        </li>)}</ul> : <p>No documents.</p> : <p role="status">Loading documents…</p>}
        {Boolean(data?.list?.next_after) && <button onClick={paging}>Load more documents</button>}
        <form className="gyld-record-form" onSubmit={event => { event.preventDefault(); act({ kind: 'open-id' }); }}>
          <label>Record ID<input value={openId ?? ''} onChange={event => act({ kind: 'uuid', value: event.currentTarget.value })} /></label>
          <button type="submit">Open document</button>
        </form>
      </section>}
  </section>;
}

type Images = Readonly<Record<string, { url?: string; error?: string }>>;
function Diagram({ source, images }: { source: string; images?: Images }) {
  const preview = images?.[source];
  return preview?.url ? <img alt="Graphviz diagram" src={preview.url} style={{ maxWidth: '100%' }} />
    : preview?.error ? <p role="alert">{preview.error}</p> : source.trim() ? <p role="status">Rendering diagram…</p> : null;
}

function DocumentEditor({ state, draft, act, images, busy }: {
  state: DocumentView; draft: Draft; act: (intent: Intent) => void; images?: Images; busy: boolean;
}) {
  return <form className="gyld-section gyld-record-form" onSubmit={event => { event.preventDefault(); act({ kind: 'save' }); }}>
    <h3>{state.newDocument ? `Create in ${state.title}` : 'Edit Document'}</h3>
    <fieldset disabled={busy}>
      {state.newDocument && <label>Document type<select value={draft.concept}
        onChange={event => act({ kind: 'type', value: event.currentTarget.value as Concept })}>
        {Object.entries(types).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>}
      <label>Title<input required value={draft.title}
        onChange={event => act({ kind: 'field', name: 'title', value: event.currentTarget.value })} /></label>
      <label>Description<textarea value={draft.description}
        onChange={event => act({ kind: 'field', name: 'description', value: event.currentTarget.value })} /></label>
      <label>Body (Markdown)<textarea value={draft.body}
        onChange={event => act({ kind: 'field', name: 'body', value: event.currentTarget.value })} /></label>
      {draft.sectioned && <section aria-label="Document sections"><h4>Sections</h4>
        {draft.sections.map((section, index) => <fieldset className="gyld-requirement-input" key={section.id ?? index}>
          <legend>Section {section.section_number}</legend>
          <label>Section number<input value={section.section_number} onChange={event =>
            act({ kind: 'section', index, field: 'section_number', value: event.currentTarget.value })} /></label>
          <label>Section title<input value={section.title} onChange={event =>
            act({ kind: 'section', index, field: 'title', value: event.currentTarget.value })} /></label>
          <label>Section Markdown<textarea value={section.body} onChange={event =>
            act({ kind: 'section', index, field: 'body', value: event.currentTarget.value })} /></label>
          {section.diagrams.map((diagram, i) => <fieldset key={diagram.id ?? i}><legend>Diagram</legend>
            <label>Diagram format<select value={diagram.format} onChange={() => {}}><option value="graphviz-dot">Graphviz DOT</option></select></label>
            <label>DOT source<textarea value={diagram.source} onChange={event =>
              act({ kind: 'diagram', index, diagram: i, source: event.currentTarget.value })} /></label>
            <Diagram source={diagram.source} images={images} />
            <button type="button" onClick={() => act({ kind: 'remove-diagram', index, diagram: i })}>Remove diagram</button>
          </fieldset>)}
          <button type="button" onClick={() => act({ kind: 'add-diagram', index })}>Add diagram</button>
          <button type="button" onClick={() => act({ kind: 'remove-section', index })}>Remove section</button>
        </fieldset>)}
        <button type="button" onClick={() => act({ kind: 'add-section' })}>Add section</button>
      </section>}
      {draft.concept === 'RequirementsDocument' && <section aria-label="Linked requirements">
        <h4>Linked requirements</h4>
        {state.newDocument ? <>
          {draft.requirements.map((req, index) => <fieldset key={index}><legend>Requirement {index + 1}</legend>
            <RequirementFields requirement={req} change={(field, value) => act({ kind: 'requirement', field, value, index })} />
            <button type="button" onClick={() => act({ kind: 'remove-requirement', index })}>Remove requirement</button></fieldset>)}
          <button type="button" onClick={() => act({ kind: 'add-requirement' })}>Add requirement</button>
        </> : <>
          {state.requirements.map(req => <button key={req.id} type="button" onClick={() => act({ kind: 'edit-requirement', id: req.id })}>
            Edit {req.statement}</button>)}
          {draft.requirement && <RequirementFields requirement={draft.requirement} choices={state.row?.requirement_priority?.choices}
            change={(field, value) => act({ kind: 'requirement-field', field, value })} />}
        </>}
      </section>}
      <div className="gyld-actions">
        <button type="submit">{state.newDocument ? 'Create document' : 'Save document'}</button>
        <button type="button" onClick={() => act({ kind: 'cancel' })}>Cancel</button>
        {!state.newDocument && <button type="button" onClick={() => act({ kind: 'reload' })}>Reload document</button>}
      </div>
    </fieldset>
  </form>;
}

function RequirementFields({ requirement, change, choices }: {
  requirement: RequirementDraft; change: (field: keyof RequirementDraft, value: string) => void; choices?: string[] | null;
}) {
  return <><label>Statement<textarea required value={requirement.statement}
    onChange={event => change('statement', event.currentTarget.value)} /></label>
    <label>Acceptance criteria<textarea required value={requirement.acceptance_criteria}
      onChange={event => change('acceptance_criteria', event.currentTarget.value)} /></label>
    <label>Priority{choices ? <select value={requirement.priority ?? ''} onChange={event => change('priority', event.currentTarget.value)}>
      <option value="">Choose priority</option>{choices.map(value => <option key={value} value={value}>{priorityLabel(value)}</option>)}</select>
      : <input value={requirement.priority ?? ''} onChange={event => change('priority', event.currentTarget.value)} />}</label></>;
}
