// Pure helpers used by build-index.ts (kept separate so they can be unit-tested without running a build).

import { basename } from 'node:path';

/** 2001-01-01T00:00:00Z in unix seconds. */
export const APPLE_EPOCH_OFFSET = 978_307_200;
/** chat.db stores Apple-epoch nanoseconds on modern macOS; anything above this is treated as nanoseconds. */
export const NANOSECOND_THRESHOLD = 1_000_000_000_000;
/** Participant names shown in a generated chat title before collapsing the rest into "+N". */
export const MAX_TITLE_NAMES = 4;

/**
 * SQL expression converting a chat.db Apple-epoch column to unix seconds. The arithmetic is done by SQLite in
 * 64-bit integers so nanosecond values (≈ 8e17) never pass through a JavaScript double.
 * `zeroAs` controls what unknown (NULL/0) dates become: '0' for `messages.date`, 'NULL' for the optional ones.
 */
export function appleDateSql(column: string, zeroAs: 'NULL' | '0'): string {
  return (
    `CASE WHEN ${column} IS NULL OR ${column} <= 0 THEN ${zeroAs} ` +
    `WHEN ${column} > ${NANOSECOND_THRESHOLD} THEN CAST(${column} AS INTEGER) / 1000000000 + ${APPLE_EPOCH_OFFSET} ` +
    `ELSE CAST(${column} AS INTEGER) + ${APPLE_EPOCH_OFFSET} END`
  );
}

/** JavaScript mirror of `appleDateSql` for values that are safe integers; 0 when unknown. */
export function appleDateToUnix(value: number | null | undefined): number {
  if (value === null || value === undefined || value <= 0) return 0;
  const seconds = value > NANOSECOND_THRESHOLD ? Math.floor(value / 1_000_000_000) : Math.floor(value);
  return seconds + APPLE_EPOCH_OFFSET;
}

/**
 * Chat title per spec: the user-set display name, else participant display names joined with ", "
 * (at most MAX_TITLE_NAMES, then " +N"), else the chat identifier. Duplicate names are collapsed.
 */
export function chatTitle(displayName: string | null, participantNames: ReadonlyArray<string>, identifier: string): string {
  const custom = displayName?.trim();
  if (custom) return custom;
  const names = [...new Set(participantNames.map((n) => n.trim()).filter((n) => n.length > 0))];
  if (names.length === 0) return identifier;
  if (names.length <= MAX_TITLE_NAMES) return names.join(', ');
  return `${names.slice(0, MAX_TITLE_NAMES).join(', ')} +${names.length - MAX_TITLE_NAMES}`;
}

/** Attachment display name: `transfer_name`, else the basename of `filename`, else null. */
export function attachmentName(transferName: string | null, filename: string | null): string | null {
  const transfer = transferName?.trim();
  if (transfer) return transfer;
  const file = filename?.trim();
  if (!file) return null;
  const base = basename(file);
  return base.length > 0 ? base : null;
}
