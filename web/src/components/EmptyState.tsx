import type { PartySummary } from '@shared/api-types';
import type { StatsState } from '../hooks/useStats';
import { errorMessage } from '../api';
import { formatMonthYear } from '../lib/dates';
import { formatNumber, pluralize } from '../lib/format';
import { CheatSheet } from './SyntaxHelp';
import { ErrorBlock } from './ui';

interface Props {
  stats: StatsState;
  onPickParty: (party: PartySummary) => void;
  onInsertSyntax: (text: string) => void;
}

export function EmptyState({ stats, onPickParty, onInsertSyntax }: Props) {
  const data = stats.data;
  return (
    <div className="flex flex-col gap-8 py-2">
      <section aria-labelledby="empty-title">
        <h1 id="empty-title" className="text-lg font-semibold">
          Search your messages
        </h1>
        {stats.loading && !data && (
          <p className="mt-1 text-sm text-muted" role="status">
            Loading library stats…
          </p>
        )}
        {!!stats.error && !data && (
          <div className="mt-2">
            <ErrorBlock title="Could not load library stats" detail={errorMessage(stats.error)} onRetry={stats.retry} />
          </div>
        )}
        {data && (
          <p className="mt-1 text-sm text-muted">
            <span className="font-medium text-ink">{pluralize(data.totalMessages, 'message')}</span> in{' '}
            {pluralize(data.totalChats, 'conversation')} with {pluralize(data.totalParties, 'person', 'people')}
            {data.minDate && data.maxDate && (
              <>
                , {formatMonthYear(data.minDate)} – {formatMonthYear(data.maxDate)}
              </>
            )}
            .
          </p>
        )}
        <p className="mt-2 text-xs text-faint">
          Type at least two characters to search. <kbd className="rounded border border-line px-1 font-mono">/</kbd> focuses the
          search box, <kbd className="rounded border border-line px-1 font-mono">j</kbd>/
          <kbd className="rounded border border-line px-1 font-mono">k</kbd> move through results,{' '}
          <kbd className="rounded border border-line px-1 font-mono">Enter</kbd> opens the conversation.
        </p>
      </section>

      {data && data.topParties.length > 0 && (
        <section aria-labelledby="top-people-title">
          <h2 id="top-people-title" className="text-sm font-semibold text-muted">
            People you message most
          </h2>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {data.topParties.map((p) => (
              <li key={p.key}>
                <button
                  type="button"
                  onClick={() => onPickParty(p)}
                  title={`Filter by ${p.name}`}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs hover:border-accent hover:bg-accent-soft"
                >
                  <span className="truncate">{p.name}</span>
                  <span className="tabular-nums text-faint">{formatNumber(p.messageCount)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="syntax-title">
        <h2 id="syntax-title" className="text-sm font-semibold text-muted">
          Search syntax
        </h2>
        <div className="mt-2 rounded-md border border-line bg-surface px-3 py-1">
          <CheatSheet onInsert={onInsertSyntax} />
        </div>
      </section>
    </div>
  );
}
