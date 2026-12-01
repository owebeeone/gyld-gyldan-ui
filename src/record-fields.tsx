import type { RecordPresentation } from './record-presentation';

export function RecordFields({ presentation }: { presentation: RecordPresentation }) {
  return <div className="gyld-record-presentation">
    <p className="gyld-record-concept">{presentation.concept}</p>
    <dl className="gyld-fields">
      {presentation.fields.map(({ name, label, type, shape, entries }) => <div key={name} data-record-field={name} data-record-type={type}>
        <dt>{label}</dt>
        <dd>
          {shape === 'scalar' ? <FieldValue {...entries[0]} /> : <ul>
            {entries.map((entry, index) => <li key={index}>
              {entry.key !== undefined && <><code>{entry.key}</code>{' '}</>}
              <FieldValue {...entry} />
            </li>)}
          </ul>}
        </dd>
      </div>)}
    </dl>
  </div>;
}

function FieldValue({ text, open }: { text: string; open?: () => void }) {
  return open ? <button type="button" className="gyld-record-reference" onClick={open}>{text}</button>
    : <span className="gyld-record-instructions">{text}</span>;
}
