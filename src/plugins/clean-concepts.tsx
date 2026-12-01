import { addEntry, defineGrip, type GrythPlugin } from '@grythjs/plugin-api';
import { useGrip } from '@owebeeone/grip-react';
import { useId } from 'react';
import type { IndexedViewer } from '../indexed-viewer';
import { RecordHandles } from '../record-handles';
import { locationLink, TOOL } from '../tool-links';
import { conceptTitle } from './clean-concept-layout';
import { CONCEPT_LOAD, CONCEPT_VIEW, INTENT, PREFERENCES, conceptTab, maxZoom, minZoom, zoomStep,
  type ConceptCount, type ConceptView, type Intent } from './clean-concepts-taps';
import '../concept-graph.css';
import '../concept-graph-camera.css';
import './concepts.css';

export const CONCEPTS_PLUGIN = defineGrip<GrythPlugin>('Gyld.Plugin.gyld.concepts');

function Concepts() {
  const view = useGrip(CONCEPT_VIEW);
  const send = useGrip(INTENT);
  const preferences = useGrip(PREFERENCES);
  const { handleLabel, issue, busy, refresh, openRecords, counts, countIssue } = useGrip(CONCEPT_LOAD) ?? {};
  const graph = preferences?.graph ?? false;
  const choose = (id?: string) => send?.({ type: 'focus', id });

  return <article className="gyld-view">
    <header className="gyld-view-header">
      <h1>Concepts</h1>{handleLabel && <p>{handleLabel}</p>}
      <div className="gyld-view-controls"><button type="button" disabled={!send}
        onClick={() => send?.({ type: 'mode', graph: !graph })}>{graph ? 'List view' : 'Graph view'}</button></div>
    </header>
    <div className="gyld-view-body">
      <div className="gyld-actions gyld-concept-controls">
        {graph && <label>Focus concept<select disabled={!view?.concepts.length} value={view?.selected?.id ?? ''}
          onChange={event => choose(event.currentTarget.value || undefined)}>
          <option value="">All concepts</option>
          {view?.concepts.map(({ concept }) => <option key={concept.id} value={concept.id}>{conceptTitle(concept)}</option>)}
        </select></label>}
        {graph && view?.selected && <button type="button" onClick={() => choose()}>Show all concepts</button>}
        <button type="button" disabled={!refresh} onClick={refresh}>{graph ? 'Refresh concepts' : 'Refresh'}</button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {countIssue && <p role="status">Record counts are unavailable. {countIssue}</p>}
      {busy && <p role="status">Loading concepts…</p>}
      {view?.concepts.length === 0 && <p className="gyld-empty">This handle has no visible concepts.</p>}
      {!graph && !!view?.concepts.length && <ul className="gyld-list">{view.concepts.map(({ concept, parents }) =>
        <li className="gyld-row" key={concept.id}><div className="gyld-row-main">
          <button type="button" data-concept-list-id={concept.id} onClick={() => choose(concept.id)}>{conceptTitle(concept)}</button>
          {openRecords && <button type="button" aria-label={`Browse records for ${conceptTitle(concept)}`}
            onClick={() => openRecords(concept)}>Browse records</button>}
          <RecordCount count={counts?.get(concept.id)} />
          <RecordHandles record={concept} />
          {!!parents.length && <p className="gyld-meta">Inherits {parents.map(conceptTitle).join(', ')}</p>}
        </div></li>)}</ul>}
      {graph && view?.picture && send && <ConceptPicture picture={view.picture} camera={view.camera} selected={view.selected?.id} send={send} counts={counts} />}
      {graph && view?.selected && <section className="gyld-section gyld-concept-details" aria-label="Concept relationships">
        <header className="gyld-concept-details-header">
          <div>
            <h2>{conceptTitle(view.selected)}</h2>
            <RecordCount count={counts?.get(view.selected.id)} />
            <RecordHandles record={view.selected} />
          </div>
          {openRecords && <button type="button" aria-label={`Browse records for ${conceptTitle(view.selected)}`}
            onClick={() => openRecords(view.selected!)}>Browse records</button>}
        </header>
        {view.groups.length ? <table className="gyld-concept-links">
          <thead><tr>
            <th scope="col">Field</th><th scope="col">Concept</th><th scope="col" className="gyld-number">Records</th>
            <th scope="col"><span className="gyld-visually-hidden">Actions</span></th>
          </tr></thead>
          {view.groups.map(group => <tbody key={group.label}>
            <tr className="gyld-concept-links-group"><th scope="rowgroup" colSpan={4}>{group.label}</th></tr>
            {group.links.map(({ concept, property }) => <tr key={JSON.stringify([concept.id, property])}>
              <td>{property ? <code>{property}</code> : <span className="gyld-meta">—</span>}</td>
              <td><button type="button" className="gyld-link-button" title={`Focus ${conceptTitle(concept)}`}
                onClick={() => choose(concept.id)}>{conceptTitle(concept)}</button></td>
              <td className="gyld-number" data-record-count={counts?.get(concept.id)?.count}>
                {counts?.get(concept.id)?.count ?? <span className="gyld-meta" title="Not browsable in this project">—</span>}</td>
              <td>{openRecords && <button type="button" aria-label={`Browse records for ${conceptTitle(concept)}`}
                onClick={() => openRecords(concept)}>Browse records</button>}</td>
            </tr>)}
          </tbody>)}
        </table> : <p className="gyld-empty">No direct concept relationships.</p>}
      </section>}
    </div>
  </article>;
}

/** The visible record count here, and in each handle this one inherits from when they differ. */
function RecordCount({ count }: { count?: ConceptCount }) {
  if (!count) return null;
  const layers = count.handles.length > 1 ? count.handles.map(handle => `${handle.label}: ${handle.count}`).join(' · ') : '';
  return <p className="gyld-meta gyld-record-count" data-record-count={count.count}>
    {count.count} {count.count === 1 ? 'record' : 'records'}{layers && <> ({layers})</>}
  </p>;
}

/** Let a concept name such as RequirementsDocument wrap between its words without changing its text. */
function conceptWords(title: string) {
  return title.split(/(?=[A-Z][a-z])/).flatMap((word, index) => index ? [<wbr key={index} />, word] : [word]);
}

function ConceptPicture({ picture, camera, selected, send, counts }: {
  picture: NonNullable<ConceptView['picture']>; camera: ConceptView['camera']; selected?: string; send: (intent: Intent) => void;
  counts?: ReadonlyMap<string, ConceptCount>;
}) {
  const legend = useId();
  const inherit = useId();
  const reference = useId();
  const coordinates = (event: { clientX: number; clientY: number }) => ({ x: event.clientX, y: event.clientY });
  const scrollPosition = (element: HTMLElement) => ({ x: element.scrollLeft, y: element.scrollTop });
  return <div className="gyld-concept-graph">
    <div className="gyld-concept-graph-toolbar">
      <ul id={legend} className="gyld-concept-legend">
        <li data-edge-kind="inheritance">Inheritance</li><li data-edge-kind="reference">Typed reference</li>
        {!selected && <li className="gyld-concept-hint">Point at a concept to show its references. Select it to focus.</li>}
      </ul>
      <div className="gyld-concept-camera" role="group" aria-label="Graph zoom">
        <button type="button" aria-label="Zoom out" disabled={camera.scale <= Math.min(camera.fit, minZoom) + 0.001}
          onClick={() => send({ type: 'zoom', factor: 1 / zoomStep })}>−</button>
        <output aria-label="Graph zoom level">{Math.max(1, Math.round(camera.scale * 100))}%</output>
        <button type="button" aria-label="Zoom in" disabled={camera.scale >= maxZoom - 0.001}
          onClick={() => send({ type: 'zoom', factor: zoomStep })}>+</button>
        <button type="button" onClick={() => send({ type: 'fit' })}>Fit graph</button>
      </div>
    </div>
    <section className="gyld-concept-viewport" aria-label="Concept relationship graph" aria-describedby={legend}
      data-graph-panning={camera.dragging ? 'true' : undefined} tabIndex={0}
      ref={element => {
        if (!element) return;
        const pane = element.closest<HTMLElement>('.gyld-view');
        const measure = () => {
          // The viewport shrinks to a small graph, so fit against the height it may grow to.
          let available = element.clientHeight;
          if (pane && pane.clientHeight > 0) {
            const inset = (element.getBoundingClientRect().top - pane.getBoundingClientRect().top) / (element.currentCSSZoom || 1);
            available = Math.max(160, Math.floor(pane.clientHeight - inset - 8));
            element.style.maxBlockSize = `${available}px`;
          }
          const font = Number.parseFloat(getComputedStyle(element).fontSize);
          send({ type: 'measure', viewport: { x: element.clientWidth, y: Math.max(available, element.clientHeight) },
            diagram: { x: picture.width * font, y: picture.height * font } });
        };
        element.scrollTo(camera.scroll.x, camera.scroll.y);
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        if (pane) observer.observe(pane);
        return () => observer.disconnect();
      }}
      onScroll={event => send({ type: 'scroll', position: scrollPosition(event.currentTarget) })}
      onPointerDown={event => {
        const element = event.currentTarget;
        if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' ||
            (event.target instanceof Element && event.target.closest('button')) ||
            (element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight)) return;
        event.preventDefault();
        element.setPointerCapture(event.pointerId);
        send({ type: 'begin', id: event.pointerId, cursor: coordinates(event), scroll: scrollPosition(element),
          cssZoom: element.currentCSSZoom || 1 });
      }}
      onPointerMove={event => send({ type: 'move', id: event.pointerId, cursor: coordinates(event) })}
      onPointerUp={event => send({ type: 'end', id: event.pointerId, cursor: coordinates(event) })}
      onPointerCancel={event => send({ type: 'cancel', id: event.pointerId })}
      onLostPointerCapture={event => send({ type: 'cancel', id: event.pointerId })}>
      <div className="gyld-concept-canvas" style={{ inlineSize: `${picture.width}em`, blockSize: `${picture.height}em`, zoom: camera.scale }}>
        <svg className="gyld-concept-edges" viewBox={`0 0 ${picture.width} ${picture.height}`} aria-hidden="true">
          <defs>{[[inherit, 'inheritance'], [reference, 'reference']].map(([id, kind]) => <marker key={id} id={id}
            viewBox="0 0 6 6" refX="5.6" refY="3" markerWidth="0.5" markerHeight="0.5" markerUnits="userSpaceOnUse" orient="auto">
            <path className={`gyld-${kind}-arrow`} d="M0 0 6 3 0 6z" />
          </marker>)}</defs>
          {picture.edges.map(edge => <path key={JSON.stringify([edge.kind, edge.source, edge.target, edge.property])}
            className="gyld-concept-edge" data-edge-kind={edge.kind} data-emphasis={edge.emphasis}
            data-source-id={edge.source} data-target-id={edge.target} data-reference-property={edge.property}
            d={edge.path} markerEnd={`url(#${edge.kind === 'inheritance' ? inherit : reference})`}>
            {edge.property && <title>{edge.property}</title>}
          </path>)}
          {picture.edges.filter(edge => edge.label).map(({ label, ...edge }) => <text key={JSON.stringify(['label', edge.kind,
            edge.source, edge.target, edge.property])} className="gyld-concept-edge-label" data-emphasis={edge.emphasis}
            x={label!.x} y={label!.y} textAnchor={label!.anchor}>{label!.text}</text>)}
        </svg>
        <ul className="gyld-concept-nodes">{picture.nodes.map(({ concept, position, related, local }) => {
          const count = counts?.get(concept.id)?.count;
          return <li key={concept.id} style={{ left: `${position.x}em`, top: `${position.y}em` }}>
            <button type="button" data-concept-id={concept.id} data-local={local ? 'true' : undefined}
              title={[conceptTitle(concept), count === undefined ? 'Not browsable in this project' : `${count} visible ${count === 1 ? 'record' : 'records'}`,
                local ? 'Defined or changed on this handle' : ''].filter(Boolean).join('\n')}
              data-related={related ? 'true' : undefined} aria-pressed={concept.id === selected}
              onPointerEnter={() => send({ type: 'hover', id: concept.id })} onPointerLeave={() => send({ type: 'hover' })}
              onFocus={() => send({ type: 'keyboard', id: concept.id })} onBlur={() => send({ type: 'keyboard' })}
              onClick={() => send({ type: 'focus', id: concept.id })}>
              <span className="gyld-concept-name">{conceptWords(conceptTitle(concept))}</span>
              {count !== undefined && <span className="gyld-concept-count" data-record-count={count}>{count}</span>}
            </button>
          </li>;
        })}</ul>
      </div>
    </section>
  </div>;
}

export function registerCleanConcepts(storage: IndexedViewer) {
  addEntry(CONCEPTS_PLUGIN, { tools: { [TOOL.concepts]: {
    label: 'Concepts', role: 'detail', defaultSize: { w: 660, h: 560 },
    windowComponent: Concepts, linkFields: [locationLink], tabTaps: tabId => conceptTab(storage, tabId),
  } } });
}
