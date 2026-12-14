import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PartyKey, PartySummary, SearchHit, SortMode } from '@shared/api-types';
import { ContextPanel } from './components/ContextPanel';
import { EmptyState } from './components/EmptyState';
import { Filters } from './components/Filters';
import { FilterIcon } from './components/Icons';
import { ParseWarnings } from './components/ParsedChips';
import { Results, type ResultsHandle } from './components/Results';
import { SearchBar } from './components/SearchBar';
import { useLatest } from './hooks/useLatest';
import { useNameStore } from './hooks/useNameStore';
import { useSearch } from './hooks/useSearch';
import { useStats } from './hooks/useStats';
import { useUrlLabels } from './hooks/useUrlLabels';
import { shortcutsBlocked } from './lib/keyboard';
import {
  changedControlCount,
  clearedFilters,
  filtersEqual,
  hasActiveFilter,
  hasAnyConstraint,
  type Filters as FilterState,
} from './search-state';
import { onLocationChange, readFiltersFromLocation, writeFiltersToLocation } from './url-state';

const TYPING_DEBOUNCE_MS = 300;

interface PanelState {
  hit: SearchHit;
  returnFocus: HTMLElement | null;
}

export default function App() {
  const [filters, setFilters] = useState<FilterState>(readFiltersFromLocation);
  const [draftQ, setDraftQ] = useState(filters.q);
  const [submitNonce, setSubmitNonce] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [panel, setPanel] = useState<PanelState | null>(null);
  const filtersRef = useLatest(filters);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<ResultsHandle>(null);

  const partyNames = useNameStore();
  const chatTitles = useNameStore();
  const search = useSearch(filters, submitNonce);
  const stats = useStats();

  // ---- committing state (URL is the source of truth) ----
  const commit = useCallback(
    (next: FilterState, mode: 'push' | 'replace') => {
      if (filtersEqual(next, filtersRef.current)) return;
      setFilters(next);
      writeFiltersToLocation(next, mode);
    },
    [filtersRef],
  );

  const updateFilters = useCallback(
    (patch: Partial<FilterState>) => commit({ ...filtersRef.current, ...patch }, 'push'),
    [commit, filtersRef],
  );

  // Debounce typed text into the committed state (replaceState so history is not spammed).
  useEffect(() => {
    const trimmed = draftQ.trim();
    if (trimmed === filtersRef.current.q) return;
    const timer = window.setTimeout(() => commit({ ...filtersRef.current, q: trimmed }, 'replace'), TYPING_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draftQ, commit, filtersRef]);

  // Back/forward.
  useEffect(
    () =>
      onLocationChange(() => {
        const next = readFiltersFromLocation();
        setFilters(next);
        setDraftQ(next.q);
      }),
    [],
  );

  const submit = useCallback(() => {
    commit({ ...filtersRef.current, q: draftQ.trim() }, 'push');
    setSubmitNonce((n) => n + 1);
  }, [commit, draftQ, filtersRef]);

  const insertSyntax = useCallback((text: string) => {
    setDraftQ((cur) => (cur.trim() ? `${cur.replace(/\s+$/, '')} ${text}` : text));
    const input = searchInputRef.current;
    if (input) {
      input.focus();
      requestAnimationFrame(() => input.setSelectionRange(input.value.length, input.value.length));
    }
  }, []);

  // ---- label caches for keys that only live in the URL ----
  // Depend on the stable `remember` functions (not the store objects) so these callbacks keep their identity
  // when the caches fill up; ContextPanel and PartyPicker use them as effect dependencies.
  const rememberPartyNames = partyNames.remember;
  const rememberChatTitles = chatTitles.remember;
  const rememberParties = useCallback(
    (parties: PartySummary[]) => rememberPartyNames(parties.map((p) => [p.key, p.name] as const)),
    [rememberPartyNames],
  );

  useEffect(() => {
    if (stats.data) rememberParties(stats.data.topParties);
  }, [stats.data, rememberParties]);

  useEffect(() => {
    const partyEntries: Array<readonly [string, string]> = [];
    const chatEntries: Array<readonly [string, string]> = [];
    for (const hit of search.hits) {
      if (!hit.sender.isMe) {
        if (hit.sender.contactId !== null) partyEntries.push([`c:${hit.sender.contactId}`, hit.sender.name]);
        else if (hit.sender.handleId !== null) partyEntries.push([`h:${hit.sender.handleId}`, hit.sender.name]);
      }
      if (hit.chat.id !== null) chatEntries.push([String(hit.chat.id), hit.chat.title]);
    }
    rememberPartyNames(partyEntries);
    rememberChatTitles(chatEntries);
  }, [search.hits, rememberPartyNames, rememberChatTitles]);

  const partyNameFor = useCallback((key: PartyKey) => partyNames.get(key), [partyNames]);
  const chatTitleFor = useCallback((id: number) => chatTitles.get(String(id)), [chatTitles]);
  const rememberChatTitle = useCallback(
    (id: number, title: string) => rememberChatTitles([[String(id), title]]),
    [rememberChatTitles],
  );
  // Keys that arrive via the URL (reload, bookmark, back/forward) get their labels looked up once.
  useUrlLabels({
    partyKeys: filters.party,
    chatId: filters.chat,
    partyNameFor,
    chatTitleFor,
    onParties: rememberParties,
    onChatTitle: rememberChatTitle,
  });

  // ---- context panel ----
  const openContext = useCallback((hit: SearchHit, trigger: HTMLElement) => setPanel({ hit, returnFocus: trigger }), []);

  const closeContext = useCallback(() => {
    setPanel((cur) => {
      const target = cur?.returnFocus;
      requestAnimationFrame(() => {
        if (target?.isConnected) target.focus();
        else searchInputRef.current?.focus();
      });
      return null;
    });
  }, []);

  const searchInChat = useCallback(
    (chatId: number, title: string) => {
      rememberChatTitles([[String(chatId), title]]);
      setPanel(null);
      updateFilters({ chat: chatId, party: [] });
      requestAnimationFrame(() => searchInputRef.current?.focus());
    },
    [rememberChatTitles, updateFilters],
  );

  // ---- global shortcuts ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || panel) return;
      if (shortcutsBlocked(e)) return;
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [panel]);

  useEffect(() => {
    document.title = filters.q ? `${filters.q} — search-past` : 'search-past';
  }, [filters.q]);

  // ---- derived ----
  const showEmptyState = search.status === 'idle' && !hasAnyConstraint(filters);
  const hasText = filters.q.trim().length > 0;
  // The Sort select shows what the server actually applied when the user has not chosen; until a response
  // says, fall back to the documented default (relevance with text, newest otherwise).
  const defaultSort: SortMode =
    search.sort ?? (search.parsed ? (search.parsed.ftsMatch ? 'relevance' : 'newest') : hasText ? 'relevance' : 'newest');
  const rangeEmpty = filters.after !== null && filters.before !== null && filters.after >= filters.before;
  const filterCount = changedControlCount(filters);
  const chatTitle = filters.chat !== null ? chatTitles.get(String(filters.chat)) : undefined;
  const filterToggle = useMemo(
    () => (
      <button
        type="button"
        onClick={() => setFiltersOpen((v) => !v)}
        aria-expanded={filtersOpen}
        aria-controls="filters"
        className={`inline-flex h-9 items-center gap-1 rounded-md border px-2 text-xs md:hidden ${
          filterCount > 0 ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-muted'
        }`}
      >
        <FilterIcon size={14} />
        Filters
        {filterCount > 0 && <span className="tabular-nums">({filterCount})</span>}
      </button>
    ),
    [filtersOpen, filterCount],
  );

  return (
    <div className="flex h-dvh flex-col bg-bg text-ink">
      <header className="shrink-0 border-b border-line bg-bg">
        <div className="mx-auto flex max-w-4xl flex-col gap-2 px-4 py-3">
          <SearchBar
            value={draftQ}
            onChange={setDraftQ}
            onSubmit={submit}
            onArrowDown={() => resultsRef.current?.focusFirst()}
            onInsertSyntax={insertSyntax}
            inputRef={searchInputRef}
            trailing={filterToggle}
          />
          {/* Directly under the input and inside the non-scrolling header, so they stay visible while the list scrolls.
              Hidden on a failed query: `parsed` would still describe the previous, successful one. */}
          {!showEmptyState && search.status !== 'error' && <ParseWarnings warnings={search.parsed?.warnings ?? []} />}
          <div id="filters" className={filtersOpen ? 'block' : 'hidden md:block'}>
            <Filters
              filters={filters}
              onChange={updateFilters}
              onClear={() => commit(clearedFilters(filtersRef.current), 'push')}
              partyNameFor={partyNameFor}
              onPartiesSeen={rememberParties}
              chatTitle={chatTitle}
              defaultSort={defaultSort}
            />
          </div>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 py-4">
          {showEmptyState ? (
            <EmptyState
              stats={stats}
              onPickParty={(p) => {
                rememberParties([p]);
                updateFilters({ party: [p.key] });
              }}
              onInsertSyntax={insertSyntax}
            />
          ) : search.status === 'idle' ? (
            <p className="py-10 text-center text-sm text-muted">Keep typing — searches start at two characters, or press Enter.</p>
          ) : (
            <Results
              search={search}
              hasFilters={hasActiveFilter(filters)}
              rangeEmpty={rangeEmpty}
              keyboardSuspended={panel !== null}
              onOpen={openContext}
              onClearFilters={() => commit(clearedFilters(filtersRef.current), 'push')}
              handle={resultsRef}
            />
          )}
        </div>
      </main>

      {panel && (
        <ContextPanel
          key={panel.hit.id}
          hit={panel.hit}
          onClose={closeContext}
          onSearchInChat={searchInChat}
          onPartiesSeen={rememberParties}
        />
      )}
    </div>
  );
}
