import { useCallback, useState } from 'react';
import { useGyldConnection, type GyldRequest } from './live-connection';
import type { DocumentSectionDraft, SectionDiagramDraft } from './live-stream';
import { useWorkspaceRead } from './workspace-views';
import { GraphvizPreview } from './graphviz-preview';

type SavedSection = DocumentSectionDraft & { id: string };
type SectionPage = { items: SavedSection[]; revision: string; next_after: string | null };
type DiagramRow = SectionDiagramDraft & { key: string };
type SectionRow = Omit<DocumentSectionDraft, 'diagrams'> & { key: string; diagrams: DiagramRow[] };
type Invoke = ReturnType<typeof useGyldConnection>['invoke'];

async function readSections(invoke: Invoke, recordId: string, signal: AbortSignal) {
  const items: SavedSection[] = [];
  const cursors = new Set<string>();
  let revision: string | undefined;
  let after: string | null = null;
  do {
    const args: GyldRequest['args'] = { record_id: recordId };
    if (after) args.after = after;
    if (revision) args.expected_revision = revision;
    const page: SectionPage = await invoke<SectionPage>({ v: 1, op: 'document.sections', args }, signal);
    signal.throwIfAborted();
    if (revision && page.revision !== revision) throw new Error('The document sections changed while loading.');
    revision = page.revision;
    items.push(...page.items);
    after = page.next_after;
    if (after) {
      if (cursors.has(after)) throw new Error('The section listing repeated a page.');
      cursors.add(after);
    }
  } while (after);
  return { items, revision };
}

function useSections(recordId: string) {
  const { invoke, mount } = useGyldConnection();
  const request = useCallback((signal: AbortSignal) => readSections(invoke, recordId, signal), [invoke, recordId]);
  return useWorkspaceRead(mount && `${mount.mountId}:document.sections:${recordId}`, request);
}

function nextSectionNumber(rows: SectionRow[], parent: string) {
  let last = 0n;
  for (const row of rows) {
    const parts = row.section_number.split('.');
    const ordinal = parts.pop() ?? '';
    if (parts.join('.') === parent && /^[1-9][0-9]*$/.test(ordinal)) {
      const position = BigInt(ordinal);
      if (position > last) last = position;
    }
  }
  return `${parent ? `${parent}.` : ''}${last + 1n}`;
}

const sectionPattern = '[1-9][0-9]*(\\.[1-9][0-9]*)*';
const validSectionNumber = new RegExp(`^${sectionPattern}$`);

export function DocumentSectionFields({ initial = [], revision }: { initial?: SavedSection[]; revision?: string }) {
  const [rows, setRows] = useState<SectionRow[]>(() => initial.map(row => ({
    ...row, key: row.id, diagrams: row.diagrams.map(diagram => ({ ...diagram, key: diagram.id ?? crypto.randomUUID() })),
  })));
  const [base] = useState(() => new Map(initial.map(row => [row.id, JSON.stringify(row)])));
  const [baseRevision] = useState(revision);
  const changed = rows.map(({ key: _key, diagrams, ...row }) => ({
    ...row, diagrams: diagrams.map(({ key: _diagramKey, ...diagram }) => diagram),
  })).filter(row => !row.id || base.get(row.id) !== JSON.stringify(row));

  function update(key: string, patch: Partial<SectionRow>) {
    setRows(previous => previous.map(row => row.key === key ? { ...row, ...patch } : row));
  }

  function addSection(parent = '') {
    const key = crypto.randomUUID();
    setRows(previous => {
      const number = nextSectionNumber(previous, parent);
      const row = { key, section_number: number, title: '', body: '', diagrams: [] };
      if (!parent) return [...previous, row];
      const index = previous.reduce((last, item, position) =>
        item.section_number === parent || item.section_number.startsWith(`${parent}.`) ? position : last, -1);
      return [...previous.slice(0, index + 1), row, ...previous.slice(index + 1)];
    });
  }

  return <fieldset className="gyld-document-sections">
    <legend>Sections</legend>
    <input type="hidden" name="section_changes" value={JSON.stringify(changed)} />
    {baseRevision && <input type="hidden" name="section_revision" value={baseRevision} />}
    {rows.map(row => <fieldset key={row.key} className="gyld-requirement-input" aria-label={`Section ${row.section_number || 'draft'}`}>
      <legend>Section {row.section_number || 'draft'}</legend>
      <label>Section number <input value={row.section_number} required pattern={sectionPattern} readOnly={Boolean(row.id)}
        onChange={event => update(row.key, { section_number: event.target.value })} /></label>
      <label>Section title (optional) <input value={row.title} onChange={event => update(row.key, { title: event.target.value })} /></label>
      <label>Section Markdown <textarea rows={5} value={row.body} onChange={event => update(row.key, { body: event.target.value })} /></label>
      {row.diagrams.map((diagram, index) => <fieldset key={diagram.key} className="gyld-requirement-input">
        <legend>Diagram {index + 1}</legend>
        <label>Diagram format <select defaultValue={diagram.format}>
          <option value="graphviz-dot">Graphviz DOT</option>
        </select></label>
        <label>Diagram source <textarea rows={4} required value={diagram.source} onChange={event => update(row.key, {
          diagrams: row.diagrams.map(item => item.key === diagram.key ? { ...item, source: event.target.value } : item),
        })} /></label>
        <GraphvizPreview source={diagram.source} label={`Diagram ${index + 1} for section ${row.section_number}`} editing />
        {!diagram.id && <div className="gyld-actions"><button type="button" onClick={() => update(row.key, {
          diagrams: row.diagrams.filter(item => item.key !== diagram.key),
        })}>Remove draft diagram</button></div>}
      </fieldset>)}
      <div className="gyld-actions">
        <button type="button" disabled={!validSectionNumber.test(row.section_number)}
          onClick={() => addSection(row.section_number)}>Add subsection</button>
        <button type="button" onClick={() => update(row.key, { diagrams: [...row.diagrams,
          { key: crypto.randomUUID(), format: 'graphviz-dot', source: '' }] })}>Add diagram</button>
        {!row.id && <button type="button" onClick={() => setRows(previous => previous.filter(item =>
          item.key !== row.key && (item.id || !item.section_number.startsWith(`${row.section_number}.`))))}>Remove draft section</button>}
      </div>
    </fieldset>)}
    <div className="gyld-actions"><button type="button" onClick={() => addSection()}>Add section</button></div>
  </fieldset>;
}

export function ExistingSectionFields({ recordId }: { recordId: string }) {
  const sections = useSections(recordId);
  if (sections.data) return <DocumentSectionFields initial={sections.data.items} revision={sections.data.revision} />;
  return sections.error ? <div className="gyld-actions">
    <p role="alert">{sections.error}</p><button type="button" onClick={() => void sections.load()}>Retry sections</button>
  </div> : <p role="status">Loading document sections…</p>;
}

export function DocumentSections({ recordId }: { recordId: string }) {
  const sections = useSections(recordId);
  if (sections.error) return <div className="gyld-actions">
    <p role="alert">{sections.error}</p><button type="button" onClick={() => void sections.load()}>Retry sections</button>
  </div>;
  if (!sections.data) return <p role="status">Loading document sections…</p>;
  if (!sections.data.items.length) return null;
  return <section aria-label="Document sections" className="gyld-document-sections">
    {sections.data.items.map(section => <section key={section.id} id={`section-${section.id}`}>
      <div role="heading" aria-level={section.section_number.split('.').length + 2} className="gyld-section-heading">
        {section.section_number}{section.title ? ` ${section.title}` : ''}
      </div>
      {section.body && <pre className="gyld-document-body">{section.body}</pre>}
      {section.diagrams.map((diagram, index) => <div className="gyld-section-diagram" key={diagram.id}>
        <GraphvizPreview source={diagram.source}
          label={`Diagram ${index + 1} for section ${section.section_number}${section.title ? ` ${section.title}` : ''}`} />
        <details><summary>Graphviz DOT source</summary><pre className="gyld-document-body">{diagram.source}</pre></details>
      </div>)}
    </section>)}
  </section>;
}
