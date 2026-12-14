import { useEffect, useId, useState, type ChangeEvent } from 'react';
import {
  addLocalDays,
  currentYear,
  fromDateInputValue,
  startOfToday,
  startOfYear,
  toDateInputValue,
} from '../lib/dates';

interface Props {
  after: number | null;
  /** exclusive upper bound (unix seconds) */
  before: number | null;
  onChange: (range: { after: number | null; before: number | null }) => void;
}

type Preset = 'last30' | 'thisYear' | 'lastYear' | 'all';

const PRESETS: { value: Preset; label: string }[] = [
  { value: 'last30', label: 'Last 30 days' },
  { value: 'thisYear', label: 'This year' },
  { value: 'lastYear', label: 'Last year' },
  { value: 'all', label: 'All time' },
];

function presetRange(preset: Preset): { after: number | null; before: number | null } {
  const year = currentYear();
  switch (preset) {
    case 'last30':
      return { after: addLocalDays(startOfToday(), -30), before: null };
    case 'thisYear':
      return { after: startOfYear(year), before: null };
    case 'lastYear':
      return { after: startOfYear(year - 1), before: startOfYear(year) };
    case 'all':
      return { after: null, before: null };
  }
}

/**
 * Two date inputs + presets. The "to" input shows the inclusive end day; the wire value is the start of the
 * following day (`before` is exclusive). Only complete, plausible dates are committed, so half-typed years
 * never fire a search.
 */
export function DateRange({ after, before, onChange }: Props) {
  const id = useId();
  const [afterText, setAfterText] = useState(() => toDateInputValue(after));
  const [beforeText, setBeforeText] = useState(() => (before ? toDateInputValue(addLocalDays(before, -1)) : ''));

  useEffect(() => setAfterText(toDateInputValue(after)), [after]);
  useEffect(() => setBeforeText(before ? toDateInputValue(addLocalDays(before, -1)) : ''), [before]);

  // Derived from the committed bounds (not the typed text) so an inverted range pasted into the URL is flagged
  // too. The bounds are still committed independently: blocking or swapping would fight a user who moves a
  // whole window forward by editing From first.
  const inverted = after !== null && before !== null && after >= before;
  const rangeErrorId = `${id}-range-error`;

  const commitAfter = (text: string) => {
    if (text === '') {
      if (after !== null) onChange({ after: null, before });
      return;
    }
    const parsed = fromDateInputValue(text);
    if (parsed !== null && parsed !== after) onChange({ after: parsed, before });
  };

  const commitBefore = (text: string) => {
    if (text === '') {
      if (before !== null) onChange({ after, before: null });
      return;
    }
    const endDay = fromDateInputValue(text);
    if (endDay === null) return;
    const exclusive = addLocalDays(endDay, 1);
    if (exclusive !== before) onChange({ after, before: exclusive });
  };

  const handlePreset = (e: ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value as Preset | '';
    if (value) onChange(presetRange(value));
    e.target.value = '';
  };

  const inputBase =
    'h-8 rounded-md border bg-surface px-1.5 text-xs text-ink tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40 pointer-coarse:h-10';
  const inputClass = `${inputBase} border-line`;
  const invalidInputClass = `${inputBase} border-danger`;

  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Date range">
      <label htmlFor={`${id}-after`} className="sr-only">
        From date
      </label>
      <input
        id={`${id}-after`}
        type="date"
        min="1990-01-01"
        max="2100-12-31"
        value={afterText}
        onChange={(e) => {
          setAfterText(e.target.value);
          commitAfter(e.target.value);
        }}
        onBlur={(e) => commitAfter(e.target.value)}
        className={inputClass}
        title="From date"
      />
      <span className="text-faint" aria-hidden="true">
        –
      </span>
      <label htmlFor={`${id}-before`} className="sr-only">
        To date
      </label>
      <input
        id={`${id}-before`}
        type="date"
        min="1990-01-01"
        max="2100-12-31"
        value={beforeText}
        onChange={(e) => {
          setBeforeText(e.target.value);
          commitBefore(e.target.value);
        }}
        onBlur={(e) => commitBefore(e.target.value)}
        className={inverted ? invalidInputClass : inputClass}
        aria-invalid={inverted || undefined}
        aria-describedby={inverted ? rangeErrorId : undefined}
        title="To date (inclusive)"
      />
      <label htmlFor={`${id}-preset`} className="sr-only">
        Date presets
      </label>
      <select id={`${id}-preset`} defaultValue="" onChange={handlePreset} className={`${inputClass} pr-6`}>
        <option value="">Range…</option>
        {PRESETS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
      {inverted && (
        <p id={rangeErrorId} role="status" className="basis-full text-xs text-danger">
          From date is after To date, so no messages can match.
        </p>
      )}
    </div>
  );
}
