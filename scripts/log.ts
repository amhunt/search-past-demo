// Tiny elapsed-time logger for build scripts. Never pass message text, names, numbers or emails to it.

export interface Logger {
  log(line: string): void;
  warn(line: string): void;
  /** Milliseconds since the logger was created. */
  elapsedMs(): number;
  /** Human-readable elapsed time, e.g. "12.3s" or "2m 05s". */
  elapsed(): string;
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms - minutes * 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

export function formatPct(numerator: number, denominator: number, digits = 1): string {
  if (denominator === 0) return 'n/a';
  return `${((100 * numerator) / denominator).toFixed(digits)}%`;
}

export function createLogger(write: (line: string) => void = (line) => console.log(line)): Logger {
  const start = performance.now();
  const elapsedMs = (): number => performance.now() - start;
  const prefix = (): string => `[${formatDuration(elapsedMs()).padStart(7)}]`;
  return {
    log: (line) => write(`${prefix()} ${line}`),
    warn: (line) => write(`${prefix()} WARNING: ${line}`),
    elapsedMs,
    elapsed: () => formatDuration(elapsedMs()),
  };
}
