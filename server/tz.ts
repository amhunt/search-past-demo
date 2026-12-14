// Time-zone arithmetic without libraries: resolve calendar dates to unix epochs in an IANA zone
// using Intl.DateTimeFormat#formatToParts. Used by the query parser for before:/after:/on:.

export const DEFAULT_TZ = 'America/New_York';

export interface CivilDateTime {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number;
  second: number;
}

/**
 * The `tz` value comes from the client on every /api/search request, and Intl accepts zone names in any
 * letter case plus every ±HH:MM offset, so the space of accepted strings is effectively unbounded. Each
 * Intl.DateTimeFormat holds native ICU state, so formatters are cached under the zone's canonical name
 * (which collapses case variants) in a small LRU, never under the raw client string without a bound.
 */
const MAX_CACHED_ZONES = 256;
/** Longest IANA identifier is ~32 chars; anything longer or with characters outside the zone grammar is rejected early. */
const MAX_TZ_LENGTH = 64;
const TZ_SHAPE = /^[A-Za-z0-9_+\-/:]+$/;

/** canonical zone name → formatter (LRU, insertion order = recency) */
const formatterCache = new Map<string, Intl.DateTimeFormat>();
/** raw client string → canonical zone name (LRU), so a repeated spelling skips the Intl constructor */
const canonicalByInput = new Map<string, string>();

function remember<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.has(key)) cache.delete(key); // re-insert so the key becomes most recent
  else if (cache.size >= MAX_CACHED_ZONES) cache.delete(cache.keys().next().value as string);
  cache.set(key, value);
}

/** Returns a cached formatter for the zone, or throws RangeError when the zone is unknown. */
function formatterFor(tz: string): Intl.DateTimeFormat {
  if (tz.length > MAX_TZ_LENGTH || !TZ_SHAPE.test(tz)) throw new RangeError(`Invalid time zone: ${tz}`);
  const canonical = canonicalByInput.get(tz);
  if (canonical !== undefined) {
    const cached = formatterCache.get(canonical);
    if (cached) {
      remember(canonicalByInput, tz, canonical);
      remember(formatterCache, canonical, cached);
      return cached;
    }
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const name = fmt.resolvedOptions().timeZone;
  remember(canonicalByInput, tz, name);
  const existing = formatterCache.get(name);
  if (existing) {
    remember(formatterCache, name, existing);
    return existing;
  }
  remember(formatterCache, name, fmt);
  return fmt;
}

/** Number of distinct (canonical) zones currently cached; exposed for tests. */
export function cachedTimeZoneCount(): number {
  return formatterCache.size;
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock date/time in `tz` at the given instant. */
export function civilInZone(epochMs: number, tz: string): CivilDateTime {
  const parts = formatterFor(tz).formatToParts(new Date(epochMs));
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((p) => p.type === type);
    if (!part) throw new Error(`Intl.DateTimeFormat did not return a "${type}" part for zone ${tz}`);
    return Number(part.value);
  };
  const hour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: hour === 24 ? 0 : hour,
    minute: get('minute'),
    second: get('second'),
  };
}

function utcMs(c: CivilDateTime): number {
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear does not.
  const d = new Date(0);
  d.setUTCFullYear(c.year, c.month - 1, c.day);
  d.setUTCHours(c.hour, c.minute, c.second, 0);
  return d.getTime();
}

/** Offset of `tz` from UTC at the given instant, in ms (positive east of UTC). */
export function tzOffsetMs(epochMs: number, tz: string): number {
  return utcMs(civilInZone(epochMs, tz)) - epochMs;
}

/**
 * Unix seconds of local midnight on the given calendar date in `tz`.
 * Handles DST correctly: when midnight falls in a spring-forward gap the first valid instant after
 * the gap is returned; when it falls in a fall-back overlap one of the two valid instants is returned.
 */
export function zonedDateToEpoch(year: number, month: number, day: number, tz: string): number {
  const wall = utcMs({ year, month, day, hour: 0, minute: 0, second: 0 });
  // Guess 1: assume the offset in force at the UTC instant with the same digits.
  const offset1 = tzOffsetMs(wall, tz);
  const epoch1 = wall - offset1;
  const offset2 = tzOffsetMs(epoch1, tz);
  if (offset2 === offset1) return Math.floor(epoch1 / 1000);
  // Guess 2: the offset in force at guess 1 (handles dates near a transition, incl. zones east of UTC).
  const epoch2 = wall - offset2;
  const offset3 = tzOffsetMs(epoch2, tz);
  if (offset3 === offset2) return Math.floor(epoch2 / 1000);
  // Neither guess lands on the requested wall-clock time: midnight falls inside a DST gap.
  // Use the pre-transition offset, which yields the first instant after the gap.
  return Math.floor((wall - Math.min(offset1, offset2)) / 1000);
}

/** Calendar date `days` after the given one (proleptic Gregorian, no zone involved). */
export function addDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number } {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day + days);
  d.setUTCHours(0, 0, 0, 0);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function daysInMonth(year: number, month: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month, 0); // day 0 of next month = last day of this month
  return d.getUTCDate();
}
