import type { ParsedQuery } from '@shared/api-types';
import { formatDate } from '../lib/dates';

interface ChipSpec {
  label: string;
  kind: 'term' | 'phrase' | 'prefix' | 'filter';
}

function describe(parsed: ParsedQuery): ChipSpec[] {
  const chips: ChipSpec[] = [];
  for (const term of parsed.terms) {
    if (/\s/.test(term)) chips.push({ label: `“${term}”`, kind: 'phrase' });
    else if (term.endsWith('*')) chips.push({ label: term, kind: 'prefix' });
    else chips.push({ label: term, kind: 'term' });
  }
  const f = parsed.filters;
  if (f.from) chips.push({ label: f.from === 'me' ? 'sent by you' : 'received', kind: 'filter' });
  for (const n of f.fromName ?? []) chips.push({ label: `from ${n}`, kind: 'filter' });
  for (const n of f.withName ?? []) chips.push({ label: `with ${n}`, kind: 'filter' });
  for (const n of f.inChat ?? []) chips.push({ label: `in “${n}”`, kind: 'filter' });
  if (f.after !== undefined) chips.push({ label: `after ${formatDate(f.after)}`, kind: 'filter' });
  if (f.before !== undefined) chips.push({ label: `before ${formatDate(f.before)}`, kind: 'filter' });
  if (f.kind) chips.push({ label: f.kind === 'group' ? 'group chats' : 'direct chats', kind: 'filter' });
  for (const h of f.has ?? []) chips.push({ label: `has ${h}`, kind: 'filter' });
  for (const s of f.service ?? []) chips.push({ label: `via ${s}`, kind: 'filter' });
  if (!parsed.ftsMatch && parsed.excludeMatch) chips.push({ label: 'exclusions only', kind: 'filter' });
  return chips;
}

const CHIP_CLASS: Record<ChipSpec['kind'], string> = {
  term: 'bg-surface-2 text-ink',
  phrase: 'bg-surface-2 text-ink italic',
  prefix: 'bg-surface-2 text-ink font-mono',
  filter: 'bg-accent-soft text-ink',
};

/** Human-readable interpretation of the server's parse (the chips under the result count). */
export function ParsedChips({ parsed }: { parsed: ParsedQuery | null }) {
  if (!parsed) return null;
  const chips = describe(parsed);
  if (chips.length === 0) return null;
  return (
    <ul aria-label="How your query was understood" className="flex flex-wrap items-center gap-1">
      {chips.map((c, i) => (
        <li key={`${c.kind}:${c.label}:${i}`} className={`rounded-full px-2 py-0.5 text-xs ${CHIP_CLASS[c.kind]}`}>
          {c.label}
        </li>
      ))}
    </ul>
  );
}

/** Parser warnings ("ignored unknown field …"). Rendered under the search box, where the spec and README put them. */
export function ParseWarnings({ warnings }: { warnings: readonly string[] }) {
  if (warnings.length === 0) return null;
  return (
    <ul role="status" className="flex flex-col gap-0.5">
      {warnings.map((w) => (
        <li key={w} className="rounded bg-warn px-2 py-0.5 text-xs text-warn-fg">
          {w}
        </li>
      ))}
    </ul>
  );
}
