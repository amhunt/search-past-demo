import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { SearchIcon, XIcon } from './Icons';
import { SyntaxHelpButton } from './SyntaxHelp';

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Called on ArrowDown so the app can move focus into the results list. */
  onArrowDown?: () => void;
  onInsertSyntax: (text: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  /** Extra controls rendered to the right (e.g. the mobile filter toggle). */
  trailing?: ReactNode;
}

export function SearchBar({ value, onChange, onSubmit, onArrowDown, onInsertSyntax, inputRef, trailing }: Props) {
  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && onArrowDown) {
      e.preventDefault();
      onArrowDown();
    } else if (e.key === 'Escape' && value) {
      // Native type=search clears on Esc in some browsers; make it consistent everywhere.
      e.preventDefault();
      onChange('');
    }
  };

  return (
    <form
      role="search"
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="relative min-w-0 flex-1">
        <SearchIcon size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
        <label htmlFor="search-input" className="sr-only">
          Search messages
        </label>
        <input
          id="search-input"
          ref={inputRef}
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search messages…  e.g. coffee from:ada"
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          className="h-11 w-full rounded-md border border-line bg-surface pl-10 pr-9 text-base text-ink placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40 pointer-coarse:pr-11"
        />
        {value && (
          <button
            type="button"
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:bg-surface-2 hover:text-ink pointer-coarse:p-2.5"
          >
            <XIcon size={16} />
          </button>
        )}
      </div>
      <SyntaxHelpButton onInsert={onInsertSyntax} />
      {trailing}
    </form>
  );
}
