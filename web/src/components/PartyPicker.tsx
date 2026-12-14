import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from 'react';
import type { PartyKey, PartySummary } from '@shared/api-types';
import { api, errorMessage, isAbortError } from '../api';
import { formatNumber, partyKeyFallback } from '../lib/format';
import { CheckIcon, PersonIcon } from './Icons';
import { Chip } from './ui';

interface Props {
  selected: PartyKey[];
  nameFor: (key: PartyKey) => string | undefined;
  onChange: (keys: PartyKey[]) => void;
  /** Lets the app cache names for keys it later sees only in the URL. */
  onSeen: (parties: PartySummary[]) => void;
}

const DEBOUNCE_MS = 200;
const LIMIT = 20;

/**
 * Multi-select combobox over /api/parties (ARIA 1.2 pattern: input[role=combobox] + ul[role=listbox],
 * highlight via aria-activedescendant, selection state via aria-selected).
 */
export function PartyPicker({ selected, nameFor, onChange, onSeen }: Props) {
  const id = useId();
  const listId = `${id}-listbox`;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<PartySummary[]>([]);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cacheRef = useRef(new Map<string, PartySummary[]>());
  const seqRef = useRef(0);

  // Debounced autocomplete; results are cached per query string.
  useEffect(() => {
    if (!open) return;
    const q = text.trim();
    const cached = cacheRef.current.get(q);
    if (cached) {
      setOptions(cached);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++seqRef.current;
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        setLoading(true);
        setError(null);
        api
          .parties(q, LIMIT, controller.signal)
          .then((res) => {
            if (seq !== seqRef.current) return;
            cacheRef.current.set(q, res.parties);
            onSeen(res.parties);
            setOptions(res.parties);
            setLoading(false);
          })
          .catch((err: unknown) => {
            if (isAbortError(err) || seq !== seqRef.current) return;
            setError(errorMessage(err));
            setLoading(false);
          });
      },
      q === '' ? 0 : DEBOUNCE_MS,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, open, onSeen]);

  useEffect(() => {
    if (!open) setActive(-1);
  }, [open, options]);

  // Keep the highlighted option scrolled into view.
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, id]);

  const toggle = useCallback(
    (party: PartySummary) => {
      onSeen([party]);
      const next = selected.includes(party.key)
        ? selected.filter((k) => k !== party.key)
        : [...selected, party.key];
      onChange(next);
      setText('');
      inputRef.current?.focus();
    },
    [onChange, onSeen, selected],
  );

  const remove = (key: PartyKey) => {
    onChange(selected.filter((k) => k !== key));
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        if (!open) setOpen(true);
        else if (options.length) setActive((i) => (i + 1) % options.length);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (!open) setOpen(true);
        else if (options.length) setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
        break;
      case 'Home':
        if (open && options.length) {
          e.preventDefault();
          setActive(0);
        }
        break;
      case 'End':
        if (open && options.length) {
          e.preventDefault();
          setActive(options.length - 1);
        }
        break;
      case 'Enter': {
        const option = open && active >= 0 ? options[active] : undefined;
        if (option) {
          e.preventDefault();
          toggle(option);
          // Enter picks one person and closes the list (focus stays in the input, so typing reopens it);
          // Shift+Enter keeps it open for picking several in a row. Mouse clicks keep it open as before.
          if (!e.shiftKey) setOpen(false);
        } else if (open) {
          e.preventDefault();
        }
        break;
      }
      case 'Escape':
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
        } else if (text) {
          e.preventDefault();
          setText('');
        }
        break;
      case 'Backspace':
        if (text === '' && selected.length) {
          e.preventDefault();
          onChange(selected.slice(0, -1));
        }
        break;
      case 'Tab':
        setOpen(false);
        break;
    }
  };

  const handleBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!rootRef.current?.contains(e.relatedTarget)) setOpen(false);
  };

  const activeId = open && active >= 0 ? `${id}-opt-${active}` : undefined;

  return (
    <div
      ref={rootRef}
      onBlur={handleBlur}
      className="relative flex min-h-8 min-w-0 max-w-full flex-1 basis-56 flex-wrap items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-0.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/40 pointer-coarse:min-h-10"
      onClick={() => inputRef.current?.focus()}
    >
      <PersonIcon size={14} className="shrink-0 text-faint" />
      {selected.map((key) => (
        <Chip key={key} label={nameFor(key) ?? partyKeyFallback(key)} onRemove={() => remove(key)} />
      ))}
      <input
        ref={inputRef}
        id={`${id}-input`}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        aria-label="Filter by person"
        aria-describedby={`${id}-hint`}
        autoComplete="off"
        spellCheck={false}
        placeholder={selected.length ? 'Add person…' : 'Person…'}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        className="h-6 min-w-20 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-faint"
      />
      <span id={`${id}-hint`} className="sr-only">
        Type to search people. Use arrow keys to browse, Enter to add the highlighted person and close the list,
        Shift+Enter to add and keep the list open, Backspace to remove the last one.
      </span>
      <ul
        id={listId}
        role="listbox"
        aria-label="People"
        aria-multiselectable="true"
        hidden={!open}
        className="absolute left-0 top-full z-20 mt-1 max-h-72 w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-md border border-line bg-surface py-1 text-sm shadow-lg"
      >
        {options.map((p, i) => {
          const isSelected = selected.includes(p.key);
          return (
            <li
              key={p.key}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={isSelected}
              data-active={i === active || undefined}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => toggle(p)}
              onMouseMove={() => active !== i && setActive(i)}
              className="flex cursor-pointer items-center gap-2 px-3 py-1.5 data-active:bg-surface-2"
            >
              <span className="flex size-4 shrink-0 items-center justify-center text-accent">
                {isSelected && <CheckIcon size={14} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ink">{p.name}</span>
                {p.type === 'contact' && p.handles.length > 0 && (
                  <span className="block truncate text-[11px] text-faint">{p.handles.join(' · ')}</span>
                )}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-faint" title="messages">
                {formatNumber(p.messageCount)}
              </span>
            </li>
          );
        })}
        {open && loading && options.length === 0 && <li className="px-3 py-2 text-xs text-muted">Searching…</li>}
        {open && !loading && !error && options.length === 0 && (
          <li className="px-3 py-2 text-xs text-muted">No people match “{text.trim()}”</li>
        )}
        {open && error && <li className="px-3 py-2 text-xs text-danger">{error}</li>}
      </ul>
    </div>
  );
}
