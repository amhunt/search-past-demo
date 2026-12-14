interface Option<T extends string> {
  value: T;
  label: string;
}

/**
 * Compact radio group styled as a segmented control; real radios keep native keyboard behaviour. `label` names
 * the group for assistive tech (sr-only legend); `prefix` additionally shows a short visible label inside the
 * control for groups whose options do not explain themselves ("From: Any / Me / Them").
 */
export function Segmented<T extends string>({
  label,
  prefix,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  prefix?: string;
  name: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="inline-flex h-8 items-stretch rounded-md border border-line bg-surface p-0.5 pointer-coarse:h-10">
      <legend className="sr-only">{label}</legend>
      {prefix && (
        <span aria-hidden="true" className="flex select-none items-center pl-1.5 pr-1 text-[11px] text-muted">
          {prefix}
        </span>
      )}
      {options.map((o) => (
        <label key={o.value} className="relative flex" title={`${label}: ${o.label}`}>
          <input
            type="radio"
            className="peer sr-only"
            name={name}
            value={o.value}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
          />
          <span className="flex cursor-pointer select-none items-center rounded px-2 text-xs text-muted hover:text-ink peer-checked:bg-surface-2 peer-checked:font-medium peer-checked:text-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-accent">
            {o.label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
