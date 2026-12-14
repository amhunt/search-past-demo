import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import type { SearchHit } from '@shared/api-types';
import type { SearchController } from '../hooks/useSearch';
import { errorMessage } from '../api';
import { formatNumber, pluralize } from '../lib/format';
import { shortcutsBlocked } from '../lib/keyboard';
import { ParsedChips } from './ParsedChips';
import { ResultItem } from './ResultItem';
import { Button, ErrorBlock, SkeletonRows, Spinner } from './ui';

export interface ResultsHandle {
  /** Move focus to the first result (used by ArrowDown from the search box). */
  focusFirst: () => void;
}

interface Props {
  search: SearchController;
  hasFilters: boolean;
  /** When true (e.g. the context panel is open) global j/k/arrow handling is suspended. */
  keyboardSuspended: boolean;
  onOpen: (hit: SearchHit, trigger: HTMLElement) => void;
  onClearFilters: () => void;
  /** The date range is inverted (From after To), so the empty state should say so instead of blaming the words. */
  rangeEmpty?: boolean;
  handle?: Ref<ResultsHandle>;
}

export function Results({ search, hasFilters, keyboardSuspended, onOpen, onClearFilters, rangeEmpty = false, handle }: Props) {
  const { hits, total, tookMs, parsed, status, stale, loadingMore, hasMore, error, errorKind, generation } = search;
  const buttonsRef = useRef(new Map<number, HTMLButtonElement>());
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const focusAfterLoadRef = useRef<number | null>(null);
  const headingId = useId();
  const hintId = useId();

  // New result set → drop the selection.
  useEffect(() => setSelectedId(null), [generation]);

  // After "Load more", move focus to the first newly appended row without scrolling.
  useEffect(() => {
    const index = focusAfterLoadRef.current;
    if (index === null || loadingMore) return;
    const hit = hits[index];
    focusAfterLoadRef.current = null;
    if (hit) buttonsRef.current.get(hit.id)?.focus({ preventScroll: true });
  }, [hits, loadingMore]);

  const focusIndex = useCallback(
    (index: number) => {
      const hit = hits[Math.max(0, Math.min(index, hits.length - 1))];
      if (hit) buttonsRef.current.get(hit.id)?.focus();
    },
    [hits],
  );

  useImperativeHandle(handle, () => ({ focusFirst: () => focusIndex(0) }), [focusIndex]);

  // j/k and ↑/↓ move focus between rows; Enter is the button's native activation.
  useEffect(() => {
    if (keyboardSuspended || hits.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || shortcutsBlocked(e)) return;
      const delta = e.key === 'j' || e.key === 'ArrowDown' ? 1 : e.key === 'k' || e.key === 'ArrowUp' ? -1 : 0;
      if (delta === 0) return;
      e.preventDefault();
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const currentId = focused?.dataset.resultId ? Number(focused.dataset.resultId) : selectedId;
      const currentIndex = currentId === null ? -1 : hits.findIndex((h) => h.id === currentId);
      if (currentIndex === -1) focusIndex(delta > 0 ? 0 : hits.length - 1);
      else focusIndex(currentIndex + delta);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [keyboardSuspended, hits, selectedId, focusIndex]);

  const registerButton = useCallback(
    (id: number) => (el: HTMLButtonElement | null) => {
      if (el) buttonsRef.current.set(id, el);
      else buttonsRef.current.delete(id);
    },
    [],
  );

  const handleLoadMore = () => {
    focusAfterLoadRef.current = hits.length;
    search.loadMore();
  };

  const terms = parsed?.terms ?? [];

  if (status === 'error' && errorKind === 'search') {
    // The query itself failed: whatever is in `hits` belongs to a previous query, so do not show it as results.
    return <ErrorBlock title="Search failed" detail={errorMessage(error)} onRetry={search.retry} />;
  }

  if (status === 'loading' && hits.length === 0) {
    return (
      <div aria-busy="true">
        <h1 className="sr-only">Search results</h1>
        <p className="mb-2 flex items-center gap-2 text-sm text-muted">
          <Spinner label="Searching" /> Searching…
        </p>
        <SkeletonRows />
      </div>
    );
  }

  if (status === 'ready' && hits.length === 0) {
    return (
      <div className="py-12 text-center">
        <h1 className="text-base font-medium">No messages match</h1>
        <ParsedChipsCentered>{parsed && <ParsedChips parsed={parsed} />}</ParsedChipsCentered>
        <ul className="mx-auto mt-4 max-w-sm space-y-1 text-sm text-muted">
          {rangeEmpty && <li className="text-danger">The From date is after the To date, so the range is empty.</li>}
          <li>Try fewer or different words.</li>
          <li>
            Use a prefix: <code className="rounded bg-surface-2 px-1 font-mono text-xs">coff*</code>
          </li>
          <li>Exact phrases need the words in that order.</li>
          {hasFilters && (
            <li>
              <Button variant="secondary" onClick={onClearFilters} className="mt-1">
                Remove filters
              </Button>
            </li>
          )}
        </ul>
      </div>
    );
  }

  return (
    <section aria-labelledby={headingId} className={stale ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
      {/* A stable heading (not the changing count line) so heading navigation lands on the results. */}
      <h1 id={headingId} className="sr-only">
        Search results
      </h1>
      <header className="mb-2 flex flex-col gap-1">
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted" aria-live="polite">
          <span>
            <span className="font-semibold tabular-nums text-ink">{formatNumber(total)}</span> {total === 1 ? 'result' : 'results'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{tookMs} ms</span>
          {stale && <Spinner label="Updating results" />}
        </p>
        <ParsedChips parsed={parsed} />
      </header>

      {/* One shared description for every row keeps each row's accessible name to its own content. */}
      <p id={hintId} className="sr-only">
        Opens the conversation around this message.
      </p>
      <ol className="divide-y divide-line" aria-busy={stale || loadingMore}>
        {hits.map((hit) => (
          <ResultItem
            key={hit.id}
            hit={hit}
            hintId={hintId}
            terms={terms}
            selected={hit.id === selectedId}
            onSelect={setSelectedId}
            onOpen={onOpen}
            buttonRef={registerButton(hit.id)}
          />
        ))}
      </ol>

      <footer className="flex flex-col items-center justify-center gap-3 py-4 text-sm text-muted">
        {errorKind === 'more' && (
          <ErrorBlock title="Could not load more results" detail={errorMessage(error)} onRetry={handleLoadMore} />
        )}
        {hasMore ? (
          <Button variant="secondary" onClick={handleLoadMore} disabled={loadingMore}>
            {loadingMore ? <Spinner label="Loading more" /> : null}
            Load more
            <span className="text-faint">({pluralize(Math.max(0, total - hits.length), 'remaining', 'remaining')})</span>
          </Button>
        ) : (
          hits.length > 0 && <span>End of results</span>
        )}
      </footer>
    </section>
  );
}

function ParsedChipsCentered({ children }: { children: ReactNode }) {
  return <div className="mt-2 flex justify-center">{children}</div>;
}
