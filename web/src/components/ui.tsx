import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { XIcon } from './Icons';

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

const BUTTON_BASE =
  'inline-flex items-center justify-center gap-1.5 rounded-md text-sm font-medium whitespace-nowrap select-none ' +
  'disabled:opacity-50 disabled:cursor-not-allowed transition-colors';

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-fg hover:brightness-110 px-3 py-1.5',
  secondary: 'border border-line bg-surface text-ink hover:bg-surface-2 px-3 py-1.5',
  ghost: 'text-muted hover:text-ink hover:bg-surface-2 px-2 py-1 min-h-8',
};

export function Button({
  variant = 'secondary',
  className = '',
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button type={type} className={`${BUTTON_BASE} ${BUTTON_VARIANT[variant]} ${className}`} {...rest} />;
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center">
      <span
        aria-hidden="true"
        className="size-3.5 rounded-full border-2 border-faint/40 border-t-accent animate-spin motion-reduce:animate-none"
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Removable filter chip. `className` sets the width cap (default: the container's width). */
export function Chip({
  label,
  title,
  onRemove,
  tone = 'accent',
  className = 'max-w-full',
}: {
  label: string;
  title?: string;
  onRemove: () => void;
  tone?: 'accent' | 'neutral';
  className?: string;
}) {
  return (
    <span
      title={title ?? label}
      className={`inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs ${
        tone === 'accent' ? 'bg-accent-soft text-ink' : 'bg-surface-2 text-ink'
      } ${className}`}
    >
      <span className="truncate">{label}</span>
      {/* 24px hit box (the WCAG minimum) around the 12px icon; the negative margin keeps the chip's 20px height. */}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label}`}
        className="-m-1 rounded-full p-1.5 text-muted hover:bg-black/10 hover:text-ink dark:hover:bg-white/10"
      >
        <XIcon size={12} />
      </button>
    </span>
  );
}

/** Tiny neutral badge (service, edited, counts). */
export function Badge({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded border border-line px-1 text-[10px] font-medium uppercase tracking-wide text-muted ${className}`}
    >
      {children}
    </span>
  );
}

export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <ol aria-hidden="true" className="divide-y divide-line">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="px-2 py-3">
          <div className="flex justify-between gap-3">
            <span className="skeleton h-3 w-40" />
            <span className="skeleton h-3 w-24" />
          </div>
          <span className="skeleton mt-2 block h-3.5 w-full" />
          <span className="skeleton mt-1.5 block h-3.5 w-3/4" />
        </li>
      ))}
    </ol>
  );
}

export function ErrorBlock({
  title,
  detail,
  onRetry,
}: {
  title: string;
  detail?: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="rounded-md border border-danger/30 bg-surface px-4 py-3 text-sm">
      <p className="font-medium text-danger">{title}</p>
      {detail && <p className="mt-0.5 text-muted">{detail}</p>}
      {onRetry && (
        <Button variant="secondary" onClick={onRetry} className="mt-2">
          Retry
        </Button>
      )}
    </div>
  );
}
