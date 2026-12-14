import type { AttachmentFilter, ChatKind, Direction, PartyKey, SortMode } from '@shared/api-types';

/** Everything the user can set in the UI. Mirrors the URL query string one-to-one. */
export interface Filters {
  /** Raw query text (trimmed when committed). */
  q: string;
  /** Party keys, OR-ed ("with" semantics). */
  party: PartyKey[];
  /** Restrict to one conversation. */
  chat: number | null;
  from: Direction;
  /** unix seconds, inclusive. */
  after: number | null;
  /** unix seconds, exclusive. */
  before: number | null;
  kind: ChatKind;
  attachments: AttachmentFilter;
  /** includeReactions */
  reactions: boolean;
  /** null = let the server pick (relevance when there is text, else newest). */
  sort: SortMode | null;
}

export const EMPTY_FILTERS: Filters = {
  q: '',
  party: [],
  chat: null,
  from: 'any',
  after: null,
  before: null,
  kind: 'any',
  attachments: 'any',
  reactions: false,
  sort: null,
};

const DIRECTIONS: readonly Direction[] = ['any', 'me', 'them'];
const KINDS: readonly ChatKind[] = ['any', 'direct', 'group'];
const ATTACHMENTS: readonly AttachmentFilter[] = ['any', 'yes', 'no'];
const SORTS: readonly SortMode[] = ['relevance', 'newest', 'oldest'];

export const isDirection = (v: string): v is Direction => (DIRECTIONS as readonly string[]).includes(v);
export const isChatKind = (v: string): v is ChatKind => (KINDS as readonly string[]).includes(v);
export const isAttachmentFilter = (v: string): v is AttachmentFilter => (ATTACHMENTS as readonly string[]).includes(v);
export const isSortMode = (v: string): v is SortMode => (SORTS as readonly string[]).includes(v);
export const isPartyKey = (v: string): v is PartyKey => /^[ch]:\d+$/.test(v);

/** Number of narrowing filters active (excludes the text, sort and the reactions modifier). */
export function activeFilterCount(f: Filters): number {
  let n = 0;
  if (f.party.length) n++;
  if (f.chat !== null) n++;
  if (f.from !== 'any') n++;
  if (f.after !== null || f.before !== null) n++;
  if (f.kind !== 'any') n++;
  if (f.attachments !== 'any') n++;
  return n;
}

export const hasActiveFilter = (f: Filters): boolean => activeFilterCount(f) > 0;

/**
 * Every control changed from its default, i.e. what "Clear all" resets: the narrowing filters plus the
 * reactions toggle and an explicit sort. The mobile "Filters (n)" badge counts these.
 */
export function changedControlCount(f: Filters): number {
  return activeFilterCount(f) + (f.reactions ? 1 : 0) + (f.sort !== null ? 1 : 0);
}

/**
 * The sort the server reports having applied (`SearchResponse.sort`), read defensively so a server that does
 * not echo it yet (or sends something unexpected) simply yields null.
 */
export function appliedSort(response: unknown): SortMode | null {
  if (typeof response !== 'object' || response === null) return null;
  const sort: unknown = (response as { sort?: unknown }).sort;
  return typeof sort === 'string' && isSortMode(sort) ? sort : null;
}

/** True when the state carries any constraint at all (text or filter). */
export const hasAnyConstraint = (f: Filters): boolean => f.q.trim().length > 0 || hasActiveFilter(f);

/** Debounced searches run only for ≥2 characters, or whenever a filter narrows the set. */
export const isSearchable = (f: Filters): boolean => f.q.trim().length >= 2 || hasActiveFilter(f);

/** Everything except the text reset to defaults. */
export function clearedFilters(f: Filters): Filters {
  return { ...EMPTY_FILTERS, q: f.q };
}

export function filtersEqual(a: Filters, b: Filters): boolean {
  return (
    a.q === b.q &&
    a.party.length === b.party.length &&
    a.party.every((k, i) => k === b.party[i]) &&
    a.chat === b.chat &&
    a.from === b.from &&
    a.after === b.after &&
    a.before === b.before &&
    a.kind === b.kind &&
    a.attachments === b.attachments &&
    a.reactions === b.reactions &&
    a.sort === b.sort
  );
}
