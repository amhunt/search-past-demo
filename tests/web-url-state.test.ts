// URL ↔ filter-state round trips for the web app (web/src/url-state.ts). Pure module; no DOM needed.

import { describe, expect, test } from 'bun:test';
import { EMPTY_FILTERS, type Filters } from '../web/src/search-state.ts';
import { parseFilters, serializeFilters } from '../web/src/url-state.ts';

const FULL: Filters = {
  q: 'dinner from:alex "see you" OR coff*',
  party: ['c:12', 'h:7'],
  chat: 39,
  from: 'them',
  after: 1_700_000_000,
  before: 1_710_000_000,
  kind: 'group',
  attachments: 'yes',
  reactions: true,
  sort: 'oldest',
};

/** One non-default value per key, so each key is exercised on its own. */
const PER_KEY: Partial<Filters>[] = [
  { q: 'coffee' },
  { party: ['c:1'] },
  { party: ['h:2', 'c:1'] },
  { chat: 1 },
  { from: 'me' },
  { from: 'them' },
  { after: 1_600_000_000 },
  { before: 1_600_000_000 },
  { kind: 'direct' },
  { kind: 'group' },
  { attachments: 'yes' },
  { attachments: 'no' },
  { reactions: true },
  { sort: 'relevance' },
  { sort: 'newest' },
  { sort: 'oldest' },
];

describe('parseFilters', () => {
  test('an empty query string is the empty state', () => {
    expect(parseFilters('')).toEqual(EMPTY_FILTERS);
    expect(parseFilters('?')).toEqual(EMPTY_FILTERS);
  });

  test('accepts the string with or without the leading "?"', () => {
    expect(parseFilters('?q=hi&from=me')).toEqual(parseFilters('q=hi&from=me'));
  });

  test('trims the query text', () => {
    expect(parseFilters('q=%20%20hello%20world%20').q).toBe('hello world');
  });

  test('party keys are validated, trimmed and de-duplicated in order', () => {
    expect(parseFilters('party=c:1,%20h:2%20,c:1,bogus,x:3,c:,h:2').party).toEqual(['c:1', 'h:2']);
    expect(parseFilters('party=').party).toEqual([]);
  });

  test('numeric keys accept positive integers only', () => {
    for (const key of ['chat', 'after', 'before'] as const) {
      expect(parseFilters(`${key}=42`)[key]).toBe(42);
      for (const bad of ['0', '-3', '1.5', 'abc', '', '1e3', '0x2a', ' 42', '+7', 'Infinity']) {
        expect(parseFilters(`${key}=${bad}`)[key]).toBeNull();
      }
    }
  });

  test('enum keys fall back to their defaults on unknown values', () => {
    expect(parseFilters('from=sideways').from).toBe('any');
    expect(parseFilters('kind=weird').kind).toBe('any');
    expect(parseFilters('attachments=maybe').attachments).toBe('any');
    expect(parseFilters('sort=random').sort).toBeNull();
    // Case matters: the wire values are lower-case.
    expect(parseFilters('from=ME').from).toBe('any');
  });

  test('reactions is only on for the literal "1"', () => {
    expect(parseFilters('reactions=1').reactions).toBe(true);
    for (const v of ['0', 'true', 'yes', '']) expect(parseFilters(`reactions=${v}`).reactions).toBe(false);
  });

  test('unknown keys are ignored', () => {
    expect(parseFilters('foo=bar&tz=UTC&limit=5')).toEqual(EMPTY_FILTERS);
  });
});

describe('serializeFilters', () => {
  test('the empty state serializes to nothing', () => {
    expect(serializeFilters(EMPTY_FILTERS)).toBe('');
  });

  test('emits only non-default keys, in a stable order', () => {
    const keys = Array.from(new URLSearchParams(serializeFilters(FULL)).keys());
    expect(keys).toEqual(['q', 'party', 'chat', 'from', 'after', 'before', 'kind', 'attachments', 'reactions', 'sort']);
  });

  test('default values never appear', () => {
    const qs = serializeFilters({ ...EMPTY_FILTERS, from: 'any', kind: 'any', attachments: 'any', sort: null });
    expect(qs).toBe('');
  });

  test('the query text survives URL encoding', () => {
    const q = 'a+b "c d" & e=f?';
    expect(new URLSearchParams(serializeFilters({ ...EMPTY_FILTERS, q })).get('q')).toBe(q);
  });
});

describe('round trip', () => {
  test('a fully populated state parses back identically', () => {
    expect(parseFilters(`?${serializeFilters(FULL)}`)).toEqual(FULL);
  });

  test.each(PER_KEY.map((patch) => [Object.keys(patch).join(','), patch] as const))('key %s round-trips', (_name, patch) => {
    const state: Filters = { ...EMPTY_FILTERS, ...patch };
    const qs = serializeFilters(state);
    expect(qs).not.toBe('');
    expect(parseFilters(qs)).toEqual(state);
    // Serializing the parsed state again is a fixed point.
    expect(serializeFilters(parseFilters(qs))).toBe(qs);
  });

  test('parse → serialize drops junk and keeps the valid parts', () => {
    const qs = serializeFilters(parseFilters('q=hi&party=c:1,junk&chat=0&from=me&sort=nope&reactions=1&extra=1'));
    expect(qs).toBe('q=hi&party=c%3A1&from=me&reactions=1');
  });
});
