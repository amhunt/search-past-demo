import { useCallback, useEffect, useId, useRef, useState, type ToggleEvent } from 'react';
import { HelpIcon, XIcon } from './Icons';

interface Row {
  examples: string[];
  meaning: string;
}

const ROWS: Row[] = [
  { examples: ['coffee'], meaning: 'word (case- and accent-insensitive)' },
  { examples: ['"see you at 5"'], meaning: 'exact phrase' },
  { examples: ['coff*'], meaning: 'prefix' },
  { examples: ['a OR b'], meaning: 'either — binds tighter than the implicit AND' },
  { examples: ['-word', '-"phrase"'], meaning: 'exclude' },
  { examples: ['(a OR b) c'], meaning: 'grouping' },
  { examples: ['from:me', 'from:them'], meaning: 'sent by you / received' },
  { examples: ['from:alice'], meaning: 'sender name (or phone/email) contains' },
  { examples: ['with:alice'], meaning: 'conversation includes this person' },
  { examples: ['in:"family"'], meaning: 'conversation title contains' },
  { examples: ['after:2023', 'before:2024-03', 'on:2024-03-01'], meaning: 'date (year, month or day)' },
  { examples: ['is:group', 'is:direct'], meaning: 'conversation type' },
  { examples: ['has:attachment', 'has:image', 'has:video', 'has:audio', 'has:link'], meaning: 'attachments and links' },
  { examples: ['service:sms', 'service:imessage', 'service:rcs'], meaning: 'service' },
];

/** The condensed query-language table. When `onInsert` is given, each example is a button that inserts it. */
export function CheatSheet({ onInsert, compact = false }: { onInsert?: (text: string) => void; compact?: boolean }) {
  return (
    <table className={`w-full border-collapse ${compact ? 'text-xs' : 'text-sm'}`}>
      <caption className="sr-only">Search syntax</caption>
      <tbody>
        {ROWS.map((row) => (
          <tr key={row.meaning} className="border-t border-line first:border-t-0">
            <td className="py-1.5 pr-3 align-top">
              {/* Fixed 12px (not an em fraction of the table's size, which gave 10px in the compact popover) and
                  24px-tall buttons with ≥24px between wrapped rows. */}
              <span className="flex flex-wrap gap-x-1.5 gap-y-2">
                {row.examples.map((ex) =>
                  onInsert ? (
                    <button
                      key={ex}
                      type="button"
                      onClick={() => onInsert(ex)}
                      title={`Insert ${ex} into the search`}
                      className="rounded bg-surface-2 px-1.5 py-1 font-mono text-xs text-ink hover:bg-accent-soft"
                    >
                      {ex}
                    </button>
                  ) : (
                    <code key={ex} className="rounded bg-surface-2 px-1.5 py-1 font-mono text-xs">
                      {ex}
                    </code>
                  ),
                )}
              </span>
            </td>
            <td className="py-1.5 align-top text-muted">{row.meaning}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const POPOVER_ID = 'syntax-help-popover';

/** "?" button + a native popover (light-dismiss, Esc, top layer) positioned under the button. */
export function SyntaxHelpButton({ onInsert }: { onInsert: (text: string) => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();

  const position = useCallback(() => {
    const anchor = buttonRef.current?.getBoundingClientRect();
    const pop = popoverRef.current;
    if (!anchor || !pop) return;
    const margin = 16;
    const width = Math.min(460, window.innerWidth - margin * 2);
    const left = Math.max(margin, Math.min(anchor.right - width, window.innerWidth - width - margin));
    const top = anchor.bottom + 8;
    pop.style.width = `${width}px`;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.maxHeight = `${Math.max(160, window.innerHeight - top - margin)}px`;
  }, []);

  useEffect(() => {
    if (!open) return;
    position();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open, position]);

  const handleToggle = (e: ToggleEvent<HTMLDivElement>) => {
    const isOpen = e.newState === 'open';
    setOpen(isOpen);
    if (isOpen) {
      position();
      // Behave like the dialog we announce: move focus to the title (as ContextPanel does). Because focus is
      // then inside the popover, Esc / light-dismiss / Close return it to the "?" button natively.
      headingRef.current?.focus({ preventScroll: true });
    }
  };

  const hide = () => popoverRef.current?.hidePopover();

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        popoverTarget={POPOVER_ID}
        aria-expanded={open}
        aria-label="Search syntax help"
        title="Search syntax"
        className="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-muted hover:bg-surface-2 hover:text-ink"
      >
        <HelpIcon size={18} />
      </button>
      <div
        ref={popoverRef}
        id={POPOVER_ID}
        popover="auto"
        onToggle={handleToggle}
        role="dialog"
        aria-labelledby={titleId}
        className="text-sm"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-none">
            Search syntax
          </h2>
          <button
            type="button"
            onClick={hide}
            aria-label="Close help"
            className="rounded p-1 text-muted hover:bg-surface-2 hover:text-ink"
          >
            <XIcon size={14} />
          </button>
        </div>
        <div className="px-3 py-2">
          <CheatSheet
            compact
            onInsert={(text) => {
              onInsert(text);
              hide();
            }}
          />
          <p className="mt-2 text-xs text-faint">Clauses are ANDed. Click an example to add it to your search.</p>
          <p className="mt-1 text-xs text-faint">
            People filter: Enter adds the highlighted person and closes the list; Shift+Enter adds and keeps it open.
          </p>
        </div>
      </div>
    </>
  );
}
