import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { GripInput, GripTextarea, useGrip } from '@owebeeone/grip-react';
import { gripTextField } from '../grip-text-field';
import type { IndexedViewer } from '../indexed-viewer';
import { RecordFields } from '../record-fields';
import { fieldLabel } from '../record-presentation';
import { priorityLabel } from '../requirement-priority';
import { TOOL } from '../tool-links';
import { GENERATED_PANEL, GENERATED_TITLE_SYNC, VIEW_LIBRARY, generatedPanelTaps, generatedTabLabel, generatedViewLink,
  registerViewPackageTap, viewLibraryTaps, type PanelState } from './generated-views-taps';
import { RECORD_RECONCILED, type RecordEditor, type RecordEditorField } from './record-editor-taps';

const PLUGIN = defineGrip<GrythPlugin>('Gyld.Views.Plugin');

export function registerGeneratedViews(storage: IndexedViewer) {
  registerViewPackageTap();
  addEntry(PLUGIN, { tools: {
    [TOOL.viewLibrary]: {
      label: 'Views', role: 'navigation', defaultSize: { w: 440, h: 480 },
      windowComponent: ViewLibrary, tabTaps: viewLibraryTaps,
    },
    [TOOL.generatedView]: {
      label: 'Generated view', role: 'detail', defaultSize: { w: 700, h: 600 },
      labelForTab: generatedTabLabel,
      windowComponent: GeneratedPanel, tabTaps: tabId => generatedPanelTaps(storage, tabId),
      linkFields: [generatedViewLink],
    },
  } });
}

function ViewLibrary() {
  const library = useGrip(VIEW_LIBRARY);
  const categories = [...new Set(library?.entries.map(view => view.category))];
  return <section className="gyld-view" data-generated-library>
    <header className="gyld-view-header"><h2>Views</h2>
      {library?.browseConcepts && <button type="button" onClick={library.browseConcepts}>Browse concepts</button>}
    </header>
    {library?.error ? <p role="alert">Views are unavailable. {library.error}</p> :
      categories.length ? categories.map(category => <section key={category} className="gyld-section">
        <h3>{category}</h3>
        <ul className="gyld-list">{library?.entries.filter(view => view.category === category).map(view =>
          <li key={view.id}><button onClick={() => library.open(view.id)}>{view.label}</button></li>)}</ul>
      </section>) : <p role="status">{library?.ready ? 'No views are available on this handle.' : 'Loading views…'}</p>}
  </section>;
}

function GeneratedPanel() {
  const panel = useGrip(GENERATED_PANEL);
  useGrip(GENERATED_TITLE_SYNC);
  if (!panel) return <section className="gyld-view"><p role="status">Loading view…</p></section>;
  const { act, draft, collection } = panel;
  return <section className="gyld-view" data-generated-panel={panel.kind ?? ''}>
    <header className="gyld-view-header"><h2>{panel.title}</h2>
      {panel.editor === 'task' && !panel.taskDraft && <button onClick={() => act({ kind: 'edit' })}>Edit task</button>}
      {panel.editor === 'requirements' && !draft && <button onClick={() => act({ kind: 'edit' })}>Edit document</button>}
      {panel.recordEditor && !panel.recordEditor.editing && <button disabled={panel.recordEditor.disabled}
        onClick={() => panel.recordEditor?.act({ kind: 'edit' })}>Edit {panel.recordEditor.concept}</button>}
      {panel.editRecord && <button onClick={panel.editRecord.open}>{panel.editRecord.label}</button>}
    </header>
    {panel.error && <p role="alert">{panel.error} <button onClick={() => act({ kind: 'retry' })}>Retry</button></p>}
    {panel.loading ? <p role="status">Loading view…</p> : panel.kind === 'list' ?
      (panel.rows?.length ? <ul className="gyld-list">{panel.rows.map(row =>
        <li key={row.id}>
          {row.title && <button onClick={() => act({ kind: 'open', id: row.id })}>{row.title}</button>}
          {row.record && <RecordFields presentation={row.record} />}
        </li>)}</ul>
        : !panel.error && <p>{panel.empty ?? 'No matching records on this page.'}</p>) : <>
        {panel.recordEditor?.editing ? <RecordDetailsEditor editor={panel.recordEditor} />
          : panel.taskDraft ? <TaskDetailsEditor panel={panel} />
          : !draft && panel.record && <RecordFields presentation={panel.record} />}
        {collection && <section className="gyld-section" aria-label={collection.label}>
          {draft ? <form className="gyld-record-form" aria-label="Edit requirements document"
            onSubmit={event => { event.preventDefault(); act({ kind: 'save' }); }}>
            {panel.outdated && <p role="alert">The document or schema changed. Cancel and reopen the editor to start from the current version.</p>}
            <fieldset disabled={panel.saving || panel.outdated}>
              <label>Title<GripInput name="title" required {...gripTextField(GENERATED_PANEL, draft.title,
                value => act({ kind: 'document-field', field: 'title', value }))} /></label>
              <label>Description<GripTextarea required {...gripTextField(GENERATED_PANEL, draft.description ?? '',
                value => act({ kind: 'document-field', field: 'description', value }))} /></label>
              <label>Body<GripTextarea {...gripTextField(GENERATED_PANEL, draft.body,
                value => act({ kind: 'document-field', field: 'body', value }))} /></label>
            </fieldset>
            <h3>{collection.label}</h3>
            {draft.rows.map((row, index) => <fieldset key={row.record_id} disabled={panel.saving || panel.outdated}>
              <label>Statement<GripInput name="statement" required {...gripTextField(GENERATED_PANEL, row.statement,
                value => act({ kind: 'field', index, field: 'statement', value }))} /></label>
              <label>Acceptance criteria<GripTextarea required {...gripTextField(GENERATED_PANEL, row.acceptance_criteria,
                value => act({ kind: 'field', index, field: 'acceptance_criteria', value }))} /></label>
              <label>Priority{panel.priority?.choices ? <select value={row.priority} required={panel.priority.required}
                onChange={event => act({ kind: 'field', index, field: 'priority', value: event.currentTarget.value })}>
                <option value="" disabled={panel.priority.required}>{panel.priority.required ? 'Choose priority' : 'Unspecified'}</option>
                {row.priority && !panel.priority.choices.includes(row.priority) &&
                  <option value={row.priority} disabled>{row.priority} (invalid)</option>}
                {panel.priority.choices.map(choice => <option key={choice} value={choice}>{priorityLabel(choice)}</option>)}
              </select> : <GripInput required={panel.priority?.required} {...gripTextField(GENERATED_PANEL, row.priority,
                value => act({ kind: 'field', index, field: 'priority', value }))} />}</label>
            </fieldset>)}
            <div className="gyld-actions">
              <button disabled={panel.saving || panel.outdated} type="submit">Save document</button>
              <button disabled={panel.saving} type="button" onClick={() => act({ kind: 'cancel' })}>Cancel</button>
            </div>
          </form> : <CollectionContents collection={collection} />}
        </section>}
        {panel.incoming?.map(related => <section className="gyld-section" aria-label={related.label} key={related.label}>
          <CollectionContents collection={related} />
        </section>)}
      </>}
    {panel.more && <button onClick={() => act({ kind: 'more' })}>Load more</button>}
  </section>;
}

function CollectionContents({ collection }: { collection: NonNullable<PanelState['collection']> }) {
  return <>
    <h3>{collection.label}</h3>
    {collection.unavailable ? <p role="status">{collection.unavailable}</p> : collection.rows.length ?
      <ul className="gyld-list">{collection.rows.map(row =>
        <li key={row.id}><RecordFields presentation={row.record} /></li>)}</ul> : <p>No entries.</p>}
  </>;
}

function RecordDetailsEditor({ editor }: { editor: RecordEditor }) {
  useGrip(RECORD_RECONCILED);
  const { concept, fields, act, disabled, saving, unavailable, error, picker } = editor;
  return <form className="gyld-record-form" aria-label={`Edit ${concept}`} onSubmit={event => {
    event.preventDefault();
    act({ kind: 'save' });
  }}>
    {unavailable && <p role="alert">The {concept} or its editable fields are unavailable. Cancel and reopen the editor.</p>}
    {error && <p role="alert">{error}</p>}
    <fieldset disabled={saving || unavailable}>
      {fields.map(field => {
        const change = (value: string) => act({ kind: 'record-field', name: field.name, value });
        const common = { required: field.required, 'aria-invalid': field.conflict || undefined, name: field.name };
        const value = field.draft ?? '';
        if (field.target) return <div key={field.property_id} role="group" aria-label={field.label} data-reference-field={field.name}>
          <p className="gyld-reference-label">{field.label}</p>
          <p><output aria-invalid={field.conflict || undefined}>{field.draftLabel ?? 'None'}</output>{' '}
            <button type="button" onClick={() => act({ kind: 'record-pick', name: field.name })}>Choose {field.label.toLowerCase()}</button>
            {!field.required && field.draft !== null && <button type="button"
              onClick={() => act({ kind: 'record-field', name: field.name, value: '' })}>Clear {field.label.toLowerCase()}</button>}</p>
          {picker?.field === field.name && <div className="gyld-reference-picker" role="dialog" aria-label={`Choose ${field.label}`}>
            <label>Search {field.target}<input type="search" value={picker.search} autoFocus
              onChange={event => act({ kind: 'record-search', value: event.currentTarget.value })} /></label>
            {picker.error && <p role="alert">{picker.error}</p>}
            {picker.loading ? <p role="status">Loading choices…</p> : picker.items.length
              ? <ul className="gyld-list">{picker.items.map(choice => <li key={choice.id}>
                <button type="button" onClick={() => act({ kind: 'record-choose', name: field.name, choice })}>{choice.label}</button>
              </li>)}</ul> : <p>No matching records.</p>}
            <div className="gyld-actions">
              {picker.more && <button type="button" onClick={() => act({ kind: 'record-more' })}>More choices</button>}
              <button type="button" onClick={() => act({ kind: 'record-close' })}>Close choices</button>
            </div>
          </div>}
          {field.conflict && <ConflictChoice act={act} field={field} latest={field.savedLabel} />}
        </div>;
        return <div key={field.property_id}>
          <label>{field.label}{field.choices ? <select {...common} value={value}
            onChange={event => change(event.currentTarget.value)}>
            <option value="" disabled={field.required}>{field.required ? `Choose ${field.label.toLowerCase()}` : 'Unspecified'}</option>
            {value && !field.choices.includes(value) && <option value={value} disabled>{value} (invalid)</option>}
            {field.choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
          </select> : field.multiline ? <textarea {...common} value={value} onChange={event => change(event.currentTarget.value)} />
            : <input {...common} value={value} onChange={event => change(event.currentTarget.value)} />}</label>
          {field.conflict && <ConflictChoice act={act} field={field} latest={field.value} />}
        </div>;
      })}
    </fieldset>
    <div className="gyld-actions">
      <button type="submit" disabled={disabled}>Save {concept}</button>
      <button type="button" disabled={saving} onClick={() => act({ kind: 'cancel' })}>Cancel {concept} edit</button>
    </div>
  </form>;
}

function ConflictChoice({ act, field, latest }: {
  act: RecordEditor['act']; field: RecordEditorField; latest?: string | null;
}) {
  return <div className="gyld-field-conflict" role="group" aria-label={`${field.label} conflict`}>
    <p role="alert">Latest saved value</p>
    <p className="gyld-record-instructions">{latest || '(empty)'}</p>
    <div className="gyld-actions">
      <button type="button" onClick={() => act({ kind: 'record-resolve', name: field.name, keep: true })}>Keep mine</button>
      <button type="button" onClick={() => act({ kind: 'record-resolve', name: field.name, keep: false })}>Use latest</button>
    </div>
  </div>;
}

function TaskDetailsEditor({ panel }: { panel: PanelState }) {
  const { act, editor, outdated, saving, taskDraft } = panel;
  if (!taskDraft) return null;
  const disabled = saving || outdated || editor !== 'task';
  return <form className="gyld-record-form" aria-label="Edit task" onSubmit={event => {
    event.preventDefault();
    act({ kind: 'save' });
  }}>
    {outdated && <p role="alert">The task or schema changed. Cancel and reopen the editor to start from the current version.</p>}
    {!outdated && editor !== 'task' && <p role="status">Editing is unavailable for this task.</p>}
    <fieldset disabled={disabled}>
      <label>Title<GripInput required {...gripTextField(GENERATED_PANEL, taskDraft.title,
        value => act({ kind: 'task-field', field: 'title', value }))} /></label>
      <label>Instructions<GripTextarea required {...gripTextField(GENERATED_PANEL, taskDraft.instructions,
        value => act({ kind: 'task-field', field: 'instructions', value }))} /></label>
    </fieldset>
    <div className="gyld-actions">
      <button disabled={disabled} type="submit">Save task</button>
      <button disabled={saving} type="button" onClick={() => act({ kind: 'cancel' })}>Cancel task edit</button>
    </div>
  </form>;
}
