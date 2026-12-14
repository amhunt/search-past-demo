import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ParsedQuery, SearchHit, SortMode } from '@shared/api-types';
import { api, isAbortError } from '../api';
import { appliedSort, hasAnyConstraint, isSearchable, type Filters } from '../search-state';
import { serializeFilters } from '../url-state';
import { useLatest } from './useLatest';

export type SearchStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SearchState {
  status: SearchStatus;
  /** Accumulated hits (first page + any "load more" pages). Kept visible while the next query loads. */
  hits: SearchHit[];
  total: number;
  parsed: ParsedQuery | null;
  /** The sort the server applied to the current result set; null until a response says. */
  sort: SortMode | null;
  tookMs: number;
  error: unknown;
  /** Which request produced `error`: the query itself, or a "load more" page. */
  errorKind: 'search' | 'more' | null;
  /** True while a new query is in flight and `hits` still belong to the previous one. */
  stale: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  /** Changes whenever a fresh result set (offset 0) arrives — used to reset selection. */
  generation: number;
}

export interface SearchController extends SearchState {
  loadMore: () => void;
  retry: () => void;
}

const INITIAL: SearchState = {
  status: 'idle',
  hits: [],
  total: 0,
  parsed: null,
  sort: null,
  tookMs: 0,
  error: null,
  errorKind: null,
  stale: false,
  loadingMore: false,
  hasMore: false,
  generation: 0,
};

function appendUnique(existing: SearchHit[], more: SearchHit[]): SearchHit[] {
  const seen = new Set(existing.map((h) => h.id));
  const fresh = more.filter((h) => !seen.has(h.id));
  return fresh.length ? [...existing, ...fresh] : existing;
}

/**
 * Runs /api/search for the committed filters.
 *  - fires when the state is searchable (≥2 chars or an active filter), or when `submitNonce` changes
 *    (explicit Enter) and there is any constraint at all;
 *  - aborts the previous request and ignores stale responses (AbortController + sequence counter);
 *  - never clears previous hits while the next query loads.
 */
export function useSearch(filters: Filters, submitNonce: number): SearchController {
  const [state, setState] = useState<SearchState>(INITIAL);
  const [retryNonce, setRetryNonce] = useState(0);
  const key = useMemo(() => serializeFilters(filters), [filters]);
  const filtersRef = useLatest(filters);
  const stateRef = useLatest(state);
  const seqRef = useRef(0);
  const moreAbortRef = useRef<AbortController | null>(null);
  const forcedKeyRef = useRef<string | null>(null);
  const lastNonceRef = useRef(submitNonce);

  if (submitNonce !== lastNonceRef.current) {
    lastNonceRef.current = submitNonce;
    forcedKeyRef.current = key;
  }

  const active = isSearchable(filters) || (forcedKeyRef.current === key && hasAnyConstraint(filters));

  useEffect(() => {
    moreAbortRef.current?.abort();
    moreAbortRef.current = null;
    const seq = ++seqRef.current;

    if (!active) {
      setState((s) => (s.status === 'idle' && s.hits.length === 0 ? s : { ...INITIAL, generation: s.generation + 1 }));
      return;
    }

    const controller = new AbortController();
    setState((s) => ({
      ...s,
      status: 'loading',
      error: null,
      errorKind: null,
      stale: s.hits.length > 0,
      loadingMore: false,
    }));

    api
      .search(filtersRef.current, 0, controller.signal)
      .then((res) => {
        if (seq !== seqRef.current) return;
        setState((s) => ({
          status: 'ready',
          hits: res.results,
          total: res.total,
          parsed: res.parsed,
          sort: appliedSort(res),
          tookMs: res.tookMs,
          error: null,
          errorKind: null,
          stale: false,
          loadingMore: false,
          hasMore: res.offset + res.results.length < res.total,
          generation: s.generation + 1,
        }));
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || seq !== seqRef.current) return;
        setState((s) => ({ ...s, status: 'error', error: err, errorKind: 'search', stale: false, loadingMore: false }));
      });

    return () => controller.abort();
    // `key` is the serialized form of `filters`; `active` is derived from it and the submit nonce.
  }, [key, active, submitNonce, retryNonce, filtersRef]);

  const loadMore = useCallback(() => {
    const s = stateRef.current;
    if (s.status !== 'ready' || s.loadingMore || !s.hasMore) return;
    const seq = seqRef.current;
    const controller = new AbortController();
    moreAbortRef.current?.abort();
    moreAbortRef.current = controller;
    setState((cur) => ({ ...cur, loadingMore: true, error: null, errorKind: null }));
    api
      .search(filtersRef.current, s.hits.length, controller.signal)
      .then((res) => {
        if (seq !== seqRef.current) return;
        setState((cur) => ({
          ...cur,
          hits: appendUnique(cur.hits, res.results),
          total: res.total,
          tookMs: res.tookMs,
          loadingMore: false,
          hasMore: res.results.length > 0 && res.offset + res.results.length < res.total,
        }));
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || seq !== seqRef.current) return;
        setState((cur) => ({ ...cur, loadingMore: false, error: err, errorKind: 'more' }));
      });
  }, [filtersRef, stateRef]);

  const retry = useCallback(() => setRetryNonce((n) => n + 1), []);

  return { ...state, loadMore, retry };
}
