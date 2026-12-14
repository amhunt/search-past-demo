// Filter state <-> URL query string. Keys: q, party, chat, from, after, before, kind, attachments, reactions, sort.
import type { PartyKey } from '@shared/api-types';
import {
  EMPTY_FILTERS,
  isAttachmentFilter,
  isChatKind,
  isDirection,
  isPartyKey,
  isSortMode,
  type Filters,
} from './search-state';

/** Plain decimal digits only: `Number()` would also accept `1e3`, `0x2a` or padded strings. */
function positiveInt(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function parseFilters(search: string): Filters {
  const p = new URLSearchParams(search);
  const party = (p.get('party') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is PartyKey => isPartyKey(s));
  const from = p.get('from') ?? '';
  const kind = p.get('kind') ?? '';
  const attachments = p.get('attachments') ?? '';
  const sort = p.get('sort') ?? '';
  return {
    q: (p.get('q') ?? '').trim(),
    party: Array.from(new Set(party)),
    chat: positiveInt(p.get('chat')),
    from: isDirection(from) ? from : EMPTY_FILTERS.from,
    after: positiveInt(p.get('after')),
    before: positiveInt(p.get('before')),
    kind: isChatKind(kind) ? kind : EMPTY_FILTERS.kind,
    attachments: isAttachmentFilter(attachments) ? attachments : EMPTY_FILTERS.attachments,
    reactions: p.get('reactions') === '1',
    sort: isSortMode(sort) ? sort : null,
  };
}

/** Query string (without `?`), only non-default keys, in a stable order. */
export function serializeFilters(f: Filters): string {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.party.length) p.set('party', f.party.join(','));
  if (f.chat !== null) p.set('chat', String(f.chat));
  if (f.from !== 'any') p.set('from', f.from);
  if (f.after !== null) p.set('after', String(f.after));
  if (f.before !== null) p.set('before', String(f.before));
  if (f.kind !== 'any') p.set('kind', f.kind);
  if (f.attachments !== 'any') p.set('attachments', f.attachments);
  if (f.reactions) p.set('reactions', '1');
  if (f.sort !== null) p.set('sort', f.sort);
  return p.toString();
}

export function readFiltersFromLocation(): Filters {
  return parseFilters(window.location.search);
}

/**
 * Write filters to the address bar. `replace` while typing (no history spam), `push` on explicit submit or a
 * filter change. A no-op when the URL already matches, so Enter after the debounce does not duplicate an entry.
 */
export function writeFiltersToLocation(f: Filters, mode: 'push' | 'replace'): void {
  const qs = serializeFilters(f);
  const next = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
  const current = `${window.location.pathname}${window.location.search}`;
  if (next === current) return;
  if (mode === 'push') window.history.pushState(null, '', next);
  else window.history.replaceState(null, '', next);
}

/** Subscribe to back/forward navigation. Returns an unsubscribe function. */
export function onLocationChange(callback: () => void): () => void {
  window.addEventListener('popstate', callback);
  return () => window.removeEventListener('popstate', callback);
}
