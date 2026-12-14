// Filter-state helpers for the web app (web/src/search-state.ts). Pure module; no DOM needed.

import { describe, expect, test } from 'bun:test';
import {
  EMPTY_FILTERS,
  activeFilterCount,
  appliedSort,
  changedControlCount,
  clearedFilters,
  filtersEqual,
  hasAnyConstraint,
  isSearchable,
  type Filters,
} from '../web/src/search-state.ts';

const withPatch = (patch: Partial<Filters>): Filters => ({ ...EMPTY_FILTERS, ...patch });

describe('activeFilterCount / changedControlCount', () => {
  test('the empty state has nothing active', () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(changedControlCount(EMPTY_FILTERS)).toBe(0);
  });

  test('narrowing filters count once each; a date range counts once however many bounds are set', () => {
    expect(activeFilterCount(withPatch({ party: ['c:1', 'h:2'] }))).toBe(1);
    expect(activeFilterCount(withPatch({ chat: 3 }))).toBe(1);
    expect(activeFilterCount(withPatch({ from: 'me' }))).toBe(1);
    expect(activeFilterCount(withPatch({ after: 1 }))).toBe(1);
    expect(activeFilterCount(withPatch({ before: 2 }))).toBe(1);
    expect(activeFilterCount(withPatch({ after: 1, before: 2 }))).toBe(1);
    expect(activeFilterCount(withPatch({ kind: 'group' }))).toBe(1);
    expect(activeFilterCount(withPatch({ attachments: 'no' }))).toBe(1);
    expect(
      activeFilterCount(withPatch({ party: ['c:1'], chat: 3, from: 'them', after: 1, before: 2, kind: 'direct', attachments: 'yes' })),
    ).toBe(6);
  });

  test('text, sort and the reactions toggle are not narrowing filters', () => {
    expect(activeFilterCount(withPatch({ q: 'coffee' }))).toBe(0);
    expect(activeFilterCount(withPatch({ sort: 'oldest' }))).toBe(0);
    expect(activeFilterCount(withPatch({ reactions: true }))).toBe(0);
  });

  test('changedControlCount also counts an explicit sort and the reactions toggle (what "Clear all" resets)', () => {
    expect(changedControlCount(withPatch({ sort: 'newest' }))).toBe(1);
    expect(changedControlCount(withPatch({ reactions: true }))).toBe(1);
    expect(changedControlCount(withPatch({ sort: 'newest', reactions: true }))).toBe(2);
    expect(changedControlCount(withPatch({ sort: 'newest', reactions: true, from: 'me', after: 1 }))).toBe(4);
    // text alone still does not count
    expect(changedControlCount(withPatch({ q: 'coffee' }))).toBe(0);
  });
});

describe('hasAnyConstraint / isSearchable', () => {
  test('text or any narrowing filter is a constraint', () => {
    expect(hasAnyConstraint(EMPTY_FILTERS)).toBe(false);
    expect(hasAnyConstraint(withPatch({ q: 'a' }))).toBe(true);
    expect(hasAnyConstraint(withPatch({ q: '   ' }))).toBe(false);
    expect(hasAnyConstraint(withPatch({ kind: 'direct' }))).toBe(true);
    expect(hasAnyConstraint(withPatch({ sort: 'oldest' }))).toBe(false);
  });

  test('debounced searches need two characters or a narrowing filter', () => {
    expect(isSearchable(withPatch({ q: 'a' }))).toBe(false);
    expect(isSearchable(withPatch({ q: 'ab' }))).toBe(true);
    expect(isSearchable(withPatch({ q: ' a ' }))).toBe(false);
    expect(isSearchable(withPatch({ q: 'a', from: 'me' }))).toBe(true);
    expect(isSearchable(withPatch({ reactions: true }))).toBe(false);
  });
});

describe('clearedFilters / filtersEqual', () => {
  test('clearing keeps the text and resets everything else, including sort and reactions', () => {
    const cleared = clearedFilters(withPatch({ q: 'hi', party: ['c:1'], sort: 'oldest', reactions: true, after: 5 }));
    expect(cleared).toEqual({ ...EMPTY_FILTERS, q: 'hi' });
  });

  test('equality is structural, including party order', () => {
    expect(filtersEqual(withPatch({ party: ['c:1', 'h:2'] }), withPatch({ party: ['c:1', 'h:2'] }))).toBe(true);
    expect(filtersEqual(withPatch({ party: ['c:1', 'h:2'] }), withPatch({ party: ['h:2', 'c:1'] }))).toBe(false);
    expect(filtersEqual(withPatch({ sort: null }), withPatch({ sort: 'newest' }))).toBe(false);
    expect(filtersEqual(withPatch({ reactions: true }), withPatch({ reactions: false }))).toBe(false);
  });
});

describe('appliedSort', () => {
  test('reads a valid SearchResponse.sort', () => {
    expect(appliedSort({ sort: 'newest' })).toBe('newest');
    expect(appliedSort({ sort: 'oldest' })).toBe('oldest');
    expect(appliedSort({ sort: 'relevance' })).toBe('relevance');
  });

  test('is null for servers that do not echo it or send something unexpected', () => {
    expect(appliedSort({})).toBeNull();
    expect(appliedSort({ sort: undefined })).toBeNull();
    expect(appliedSort({ sort: null })).toBeNull();
    expect(appliedSort({ sort: 'sideways' })).toBeNull();
    expect(appliedSort({ sort: 3 })).toBeNull();
    expect(appliedSort(null)).toBeNull();
    expect(appliedSort(undefined)).toBeNull();
    expect(appliedSort('newest')).toBeNull();
  });
});
