import { useEffect, useMemo, useState } from 'react';
import { ConceptGraph, type ConceptGraphItem } from '../concept-graph';
import { useConceptWatch } from '../concept-watch';
import { registerView, TOOL } from '../links';
import { useGyldConnection } from '../live-connection';
import { Empty, View } from '../ui';
import { RecordHandles } from '../record-handles';
import { useWorkspaceList, useWorkspaceMetadata, WorkspaceList } from '../workspace-views';
import './concepts.css';

function conceptName(concept: ConceptGraphItem) {
  return concept.title || 'Unnamed concept';
}

function ConceptReferences({ title, links, select }: {
  title: string;
  links: { property: string; concept: ConceptGraphItem }[];
  select: (id: string) => void;
}) {
  if (!links.length) {
    return null;
  }
  return <div>
    <h3>{title}</h3>
    <ul className="gyld-list">
      {links.map(({ property, concept }) => <li key={`${property}:${concept.id}`}>
        <code>{property}</code>
        <button type="button" onClick={() => select(concept.id)}>{conceptName(concept)}</button>
      </li>)}
    </ul>
  </div>;
}

function Concepts() {
  const { metadata } = useWorkspaceMetadata();
  const { watchConcepts } = useGyldConnection();
  const legacy = useWorkspaceList('concepts', undefined, !watchConcepts);
  const watch = useConceptWatch(watchConcepts);
  const result = watchConcepts ? { ...watch, folderTitle: undefined, loadMore: undefined } : legacy;
  const [graph, setGraph] = useState(false);
  const [selectedId, select] = useState<string>();
  const concepts = useMemo(() => [...(result.items ?? [])].sort((a, b) =>
    conceptName(a).localeCompare(conceptName(b)) || a.id.localeCompare(b.id)), [result.items]);
  const byId = useMemo(() => new Map(concepts.map(concept => [concept.id, concept])), [concepts]);
  const selected = selectedId ? byId.get(selectedId) : undefined;

  useEffect(() => {
    if (!result.busy && !result.error) {
      result.loadMore?.();
    }
  }, [result.busy, result.error, result.loadMore]);

  function parentConcepts(concept: ConceptGraphItem) {
    return (concept.parent_ids ?? []).flatMap(id => byId.get(id) ?? []);
  }

  function openGraph(conceptId: string) {
    select(conceptId);
    setGraph(true);
  }

  const selectedParents = selected ? parentConcepts(selected) : [];
  const selectedReferences = (selected?.references ?? []).flatMap(reference => {
    const target = byId.get(reference.target_id);
    return target ? [{ property: reference.property, concept: target }] : [];
  });
  const subtypes = selected ? concepts.filter(concept => concept.parent_ids?.includes(selected.id)) : [];
  const inbound = selected ? concepts.flatMap(concept => (concept.references ?? [])
    .filter(reference => reference.target_id === selected.id && concept.id !== selected.id)
    .map(({ property }) => ({ property, concept }))) : [];
  return (
    <View title="Concepts" subtitle={metadata?.handle.label} actions={
      <button type="button" onClick={() => setGraph(current => !current)}>{graph ? 'List view' : 'Graph view'}</button>
    }>
      {!graph ? <WorkspaceList result={{ ...result, items: result.items && concepts,
        loadMore: result.error ? result.loadMore : undefined }} empty="This handle has no visible concepts."
        renderTitle={concept => {
          const parents = parentConcepts(concept);
          return <>
            <button type="button" data-concept-list-id={concept.id} onClick={() => openGraph(concept.id)}>{conceptName(concept)}</button>
            {parents.length > 0 && <p className="gyld-meta">Inherits {parents.map(conceptName).join(', ')}</p>}
          </>;
        }} /> : <>
          <div className="gyld-actions gyld-concept-controls">
            <label>Focus concept<select value={selected?.id ?? ''} disabled={!concepts.length}
              onChange={event => select(event.target.value || undefined)}>
              <option value="">All concepts</option>
              {concepts.map(concept => <option key={concept.id} value={concept.id}>{conceptName(concept)}</option>)}
            </select></label>
            {selected && <button type="button" onClick={() => select(undefined)}>Show all concepts</button>}
            <button type="button" disabled={result.busy} onClick={() => void result.refresh()}>Refresh concepts</button>
          </div>
          {result.error && <p role="alert">{result.error}</p>}
          {result.busy && <p role="status">Loading concepts…</p>}
          {result.items?.length === 0 && <Empty>This handle has no visible concepts.</Empty>}
          {concepts.length > 0 && <ConceptGraph concepts={concepts} selectedId={selected?.id} onSelect={select} />}
          {selected && <section className="gyld-section gyld-concept-details" aria-label="Concept relationships">
            <h2>{conceptName(selected)}</h2>
            <RecordHandles record={selected} />
            {!!selectedParents.length && <div>
              <h3>Inherits</h3>
              <div className="gyld-actions">
                {selectedParents.map(parent => <button key={parent.id} type="button"
                  onClick={() => select(parent.id)}>{conceptName(parent)}</button>)}
              </div>
            </div>}
            {!!subtypes.length && <div>
              <h3>Direct subtypes</h3>
              <div className="gyld-actions">
                {subtypes.map(subtype => <button key={subtype.id} type="button"
                  onClick={() => select(subtype.id)}>{conceptName(subtype)}</button>)}
              </div>
            </div>}
            <ConceptReferences title="References" links={selectedReferences} select={select} />
            <ConceptReferences title="Referenced by" links={inbound} select={select} />
            {!selectedParents.length && !subtypes.length && !selectedReferences.length && !inbound.length &&
              <Empty>No direct concept relationships.</Empty>}
          </section>}
        </>}
    </View>
  );
}

registerView(TOOL.concepts, 'Concepts', 'detail', Concepts);
