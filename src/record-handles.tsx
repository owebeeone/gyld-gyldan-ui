export interface HandlePresence {
  id: string;
  label: string;
  mounted: boolean;
}

export interface RecordPresence {
  present_in?: HandlePresence[];
  differs_from_parent?: boolean;
  definition_from?: HandlePresence;
}

export function RecordHandles({ record }: { record: RecordPresence }) {
  const handles = record.present_in;
  if (!handles?.length) {
    return null;
  }
  const current = handles[handles.length - 1];
  const source = record.definition_from ?? (record.differs_from_parent ? current : handles[handles.length - 2] ?? current);
  if (source.id === current.id) {
    return null;
  }
  return <span className="gyld-record-handles gyld-meta"
    title={`Visible in ${handles.map(handle => handle.label).join(' → ')}. ${record.definition_from
      ? `Effective definition from ${record.definition_from.label}, using captured schema views.`
      : 'Ancestry above the mounted project is not included.'}${record.differs_from_parent ? ' Changed here compared with the nearest visible ancestor.' : ''}`}>
    <span data-record-handle-id={source.id}>From {source.label}</span>
  </span>;
}

import './record-handles.css';
