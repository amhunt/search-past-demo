import type { AttachmentFilter, ChatKind, Direction, PartyKey, PartySummary, SortMode } from '@shared/api-types';
import { changedControlCount, type Filters as FilterState } from '../search-state';
import { DateRange } from './DateRange';
import { PartyPicker } from './PartyPicker';
import { Segmented } from './Segmented';
import { Button, Chip } from './ui';

interface Props {
  filters: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  onClear: () => void;
  partyNameFor: (key: PartyKey) => string | undefined;
  onPartiesSeen: (parties: PartySummary[]) => void;
  chatTitle: string | undefined;
  /** What the server will use when `filters.sort` is null. */
  defaultSort: SortMode;
}

const DIRECTION_OPTIONS = [
  { value: 'any', label: 'Any' },
  { value: 'me', label: 'Me' },
  { value: 'them', label: 'Them' },
] as const satisfies readonly { value: Direction; label: string }[];

const KIND_OPTIONS = [
  { value: 'any', label: 'All chats' },
  { value: 'direct', label: 'Direct' },
  { value: 'group', label: 'Groups' },
] as const satisfies readonly { value: ChatKind; label: string }[];

const selectClass =
  'h-8 rounded-md border border-line bg-surface px-1.5 pr-6 text-xs text-ink focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40 pointer-coarse:h-10';

export function Filters({ filters, onChange, onClear, partyNameFor, onPartiesSeen, chatTitle, defaultSort }: Props) {
  const anythingToClear = changedControlCount(filters) > 0;
  const chatLabel = filters.chat !== null ? (chatTitle ?? `chat #${filters.chat}`) : null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <PartyPicker
        selected={filters.party}
        nameFor={partyNameFor}
        onChange={(party) => onChange({ party })}
        onSeen={onPartiesSeen}
      />

      {chatLabel !== null && (
        // Capped so a long group title does not push the other filters onto extra rows; the tooltip has it in full.
        <Chip
          tone="neutral"
          label={`In: ${chatLabel}`}
          title={`Only this conversation: ${chatLabel}`}
          className="max-w-xs"
          onRemove={() => onChange({ chat: null })}
        />
      )}

      <DateRange after={filters.after} before={filters.before} onChange={(range) => onChange(range)} />

      <Segmented
        label="From"
        prefix="From"
        name="direction"
        value={filters.from}
        options={DIRECTION_OPTIONS}
        onChange={(from) => onChange({ from })}
      />

      <Segmented
        label="Conversation type"
        name="kind"
        value={filters.kind}
        options={KIND_OPTIONS}
        onChange={(kind) => onChange({ kind })}
      />

      <label className="sr-only" htmlFor="filter-attachments">
        Attachments
      </label>
      <select
        id="filter-attachments"
        value={filters.attachments}
        onChange={(e) => onChange({ attachments: e.target.value as AttachmentFilter })}
        className={selectClass}
        title="Attachments"
      >
        <option value="any">Attachments: any</option>
        <option value="yes">With attachments</option>
        <option value="no">Without attachments</option>
      </select>

      <button
        type="button"
        aria-pressed={filters.reactions}
        onClick={() => onChange({ reactions: !filters.reactions })}
        title="Include tapback reactions in results"
        className={`h-8 rounded-md border px-2 text-xs pointer-coarse:h-10 ${
          filters.reactions
            ? 'border-accent bg-accent-soft text-ink'
            : 'border-line bg-surface text-muted hover:text-ink'
        }`}
      >
        Reactions
      </button>

      <label className="sr-only" htmlFor="filter-sort">
        Sort
      </label>
      <select
        id="filter-sort"
        value={filters.sort ?? defaultSort}
        onChange={(e) => onChange({ sort: e.target.value as SortMode })}
        className={selectClass}
        title="Sort order"
      >
        <option value="relevance">Best match</option>
        <option value="newest">Newest first</option>
        <option value="oldest">Oldest first</option>
      </select>

      {anythingToClear && (
        <Button variant="ghost" onClick={onClear} className="text-xs">
          Clear all
        </Button>
      )}
    </div>
  );
}
