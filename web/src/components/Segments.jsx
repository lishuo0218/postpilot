export function Segments({ label, value, options, onChange }) {
  return <div className="segments" role="group" aria-label={label}>
    {options.map(([id, title]) => <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>{title}</button>)}
  </div>
}
