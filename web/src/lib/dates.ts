// Date helpers. All formatting is in the browser's local time zone and locale.
// Unix seconds are the wire format (see docs/SPEC.md); 0 means "unknown".

const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, options);

const DATE_TIME_FULL = fmt({ year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const DATE_TIME_NO_YEAR = fmt({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const DATE_FULL = fmt({ year: 'numeric', month: 'short', day: 'numeric' });
const DATE_NO_YEAR = fmt({ month: 'short', day: 'numeric' });
const DAY_FULL = fmt({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
const DAY_NO_YEAR = fmt({ weekday: 'long', month: 'long', day: 'numeric' });
const TIME = fmt({ hour: 'numeric', minute: '2-digit' });
const MONTH_YEAR = fmt({ month: 'short', year: 'numeric' });

export const UNKNOWN_DATE = 'Unknown date';

function toDate(unixSeconds: number): Date {
  return new Date(unixSeconds * 1000);
}

function isCurrentYear(d: Date): boolean {
  return d.getFullYear() === new Date().getFullYear();
}

/** `Mar 3, 2024, 2:14 PM` — year omitted when it is the current year. */
export function formatDateTime(unixSeconds: number): string {
  if (!unixSeconds) return UNKNOWN_DATE;
  const d = toDate(unixSeconds);
  return (isCurrentYear(d) ? DATE_TIME_NO_YEAR : DATE_TIME_FULL).format(d);
}

/** `Mar 3, 2024` — year omitted when it is the current year. */
export function formatDate(unixSeconds: number): string {
  if (!unixSeconds) return UNKNOWN_DATE;
  const d = toDate(unixSeconds);
  return (isCurrentYear(d) ? DATE_NO_YEAR : DATE_FULL).format(d);
}

/** `Monday, March 3, 2024` — used for day separators. */
export function formatDayHeading(unixSeconds: number): string {
  if (!unixSeconds) return UNKNOWN_DATE;
  const d = toDate(unixSeconds);
  return (isCurrentYear(d) ? DAY_NO_YEAR : DAY_FULL).format(d);
}

/** `2:14 PM` */
export function formatTime(unixSeconds: number): string {
  if (!unixSeconds) return '';
  return TIME.format(toDate(unixSeconds));
}

/** `Mar 2024` */
export function formatMonthYear(unixSeconds: number): string {
  if (!unixSeconds) return UNKNOWN_DATE;
  return MONTH_YEAR.format(toDate(unixSeconds));
}

/** ISO string for `<time dateTime>`; empty when unknown. */
export function toIso(unixSeconds: number): string {
  return unixSeconds ? toDate(unixSeconds).toISOString() : '';
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Local calendar day key `YYYY-MM-DD`, for grouping; `''` when unknown. */
export function localDayKey(unixSeconds: number): string {
  if (!unixSeconds) return '';
  const d = toDate(unixSeconds);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Value for `<input type="date">` (local calendar day). */
export function toDateInputValue(unixSeconds: number | null): string {
  return unixSeconds ? localDayKey(unixSeconds) : '';
}

const DATE_INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Parse an `<input type="date">` value into the unix seconds of local midnight at the start of that day.
 * Returns null for empty/invalid values or implausible years (which also filters half-typed years).
 */
export function fromDateInputValue(value: string): number | null {
  const m = DATE_INPUT_RE.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day);
  if (d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return Math.floor(d.getTime() / 1000);
}

/** Start of the local day that is `days` after the day containing `unixSeconds`. */
export function addLocalDays(unixSeconds: number, days: number): number {
  const d = toDate(unixSeconds);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  return Math.floor(next.getTime() / 1000);
}

export function startOfToday(): number {
  const now = new Date();
  return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
}

export function startOfYear(year: number): number {
  return Math.floor(new Date(year, 0, 1).getTime() / 1000);
}

export function currentYear(): number {
  return new Date().getFullYear();
}
