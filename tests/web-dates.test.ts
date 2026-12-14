// Local-midnight date helpers for the web app (web/src/lib/dates.ts), pinned to America/New_York so the DST
// transitions are deterministic. TZ must be set before the module is imported (its Intl formatters are built at
// import time), hence the dynamic import.

import { describe, expect, test } from 'bun:test';

process.env.TZ = 'America/New_York';
const dates = await import('../web/src/lib/dates.ts');
const { addLocalDays, formatDate, formatDateTime, formatTime, fromDateInputValue, localDayKey, startOfYear, toDateInputValue, toIso } =
  dates;

const HOUR = 3600;
const utc = (y: number, m: number, d: number, h = 0, min = 0): number => Date.UTC(y, m - 1, d, h, min) / 1000;

describe('time zone pin', () => {
  test('the process really is in America/New_York', () => {
    expect(new Date(2024, 0, 1).getTimezoneOffset()).toBe(300); // EST
    expect(new Date(2024, 6, 1).getTimezoneOffset()).toBe(240); // EDT
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/New_York');
  });
});

describe('fromDateInputValue', () => {
  test('is local midnight, not UTC midnight', () => {
    expect(fromDateInputValue('2024-01-15')).toBe(utc(2024, 1, 15, 5)); // EST = UTC-5
    expect(fromDateInputValue('2024-07-15')).toBe(utc(2024, 7, 15, 4)); // EDT = UTC-4
  });

  test('the spring-forward day is 23 hours long', () => {
    const dstStart = fromDateInputValue('2024-03-10')!; // clocks jump 02:00 → 03:00
    const next = fromDateInputValue('2024-03-11')!;
    expect(dstStart).toBe(utc(2024, 3, 10, 5));
    expect(next).toBe(utc(2024, 3, 11, 4));
    expect(next - dstStart).toBe(23 * HOUR);
  });

  test('the fall-back day is 25 hours long', () => {
    const dstEnd = fromDateInputValue('2024-11-03')!; // clocks go 02:00 → 01:00
    const next = fromDateInputValue('2024-11-04')!;
    expect(next - dstEnd).toBe(25 * HOUR);
  });

  test('rejects anything that is not a complete, plausible calendar day', () => {
    for (const bad of ['', '2024-3-1', '2024-02-30', '2023-02-29', '2024-13-01', '2024-00-10', '2024-01-00', '1989-12-31', '2101-01-01', 'abc', '2024-01-01T00:00']) {
      expect(fromDateInputValue(bad)).toBeNull();
    }
    expect(fromDateInputValue('2024-02-29')).not.toBeNull(); // leap day
    expect(fromDateInputValue('1990-01-01')).not.toBeNull(); // bounds are inclusive
    expect(fromDateInputValue('2100-12-31')).not.toBeNull();
  });
});

describe('toDateInputValue / localDayKey', () => {
  test('round-trips through fromDateInputValue, including DST days', () => {
    for (const day of ['2024-01-15', '2024-03-10', '2024-03-11', '2024-11-03', '2024-11-04', '2024-02-29']) {
      expect(toDateInputValue(fromDateInputValue(day))).toBe(day);
    }
  });

  test('unknown dates (0 / null) are blank', () => {
    expect(toDateInputValue(null)).toBe('');
    expect(toDateInputValue(0)).toBe('');
    expect(localDayKey(0)).toBe('');
  });

  test('groups by the local calendar day, not the UTC one', () => {
    expect(localDayKey(utc(2024, 3, 10, 3, 30))).toBe('2024-03-09'); // 22:30 EST the evening before
    expect(localDayKey(utc(2024, 3, 10, 6, 30))).toBe('2024-03-10'); // 01:30 EST
    expect(localDayKey(utc(2024, 3, 10, 7, 30))).toBe('2024-03-10'); // 03:30 EDT (02:30 never happens)
    expect(localDayKey(utc(2024, 3, 11, 3, 59))).toBe('2024-03-10'); // 23:59 EDT
    expect(localDayKey(utc(2024, 3, 11, 4, 0))).toBe('2024-03-11');
  });
});

describe('addLocalDays', () => {
  test('moves by calendar days, so DST days are 23 or 25 hours', () => {
    const dstStart = fromDateInputValue('2024-03-10')!;
    expect(addLocalDays(dstStart, 1)).toBe(fromDateInputValue('2024-03-11')!);
    expect(addLocalDays(dstStart, 1) - dstStart).toBe(23 * HOUR);
    const dstEnd = fromDateInputValue('2024-11-03')!;
    expect(addLocalDays(dstEnd, 1) - dstEnd).toBe(25 * HOUR);
    expect(addLocalDays(fromDateInputValue('2024-01-15')!, 1) - fromDateInputValue('2024-01-15')!).toBe(24 * HOUR);
  });

  test('is its own inverse and crosses month and year ends', () => {
    const d = fromDateInputValue('2024-03-11')!;
    expect(addLocalDays(addLocalDays(d, -1), 1)).toBe(d);
    expect(addLocalDays(fromDateInputValue('2024-02-29')!, 1)).toBe(fromDateInputValue('2024-03-01')!);
    expect(addLocalDays(fromDateInputValue('2023-12-31')!, 1)).toBe(fromDateInputValue('2024-01-01')!);
    expect(addLocalDays(fromDateInputValue('2024-01-01')!, -1)).toBe(fromDateInputValue('2023-12-31')!);
  });

  test('snaps a mid-day timestamp to the start of the target day', () => {
    const noon = fromDateInputValue('2024-03-09')! + 12 * HOUR;
    expect(addLocalDays(noon, 1)).toBe(fromDateInputValue('2024-03-10')!);
    expect(addLocalDays(noon, 0)).toBe(fromDateInputValue('2024-03-09')!);
  });

  test('the "to" input conversion used by DateRange is consistent both ways', () => {
    // UI shows the inclusive end day; the wire value is the start of the following day (exclusive).
    const endDay = fromDateInputValue('2024-03-10')!;
    const exclusive = addLocalDays(endDay, 1);
    expect(toDateInputValue(addLocalDays(exclusive, -1))).toBe('2024-03-10');
  });
});

describe('startOfYear / toIso', () => {
  test('startOfYear is local midnight on Jan 1', () => {
    expect(startOfYear(2024)).toBe(fromDateInputValue('2024-01-01')!);
    expect(startOfYear(2024)).toBe(utc(2024, 1, 1, 5));
  });

  test('toIso is UTC and blank for unknown', () => {
    expect(toIso(utc(2024, 3, 10, 5))).toBe('2024-03-10T05:00:00.000Z');
    expect(toIso(0)).toBe('');
  });
});

describe('formatters', () => {
  test('unknown dates have fixed labels', () => {
    expect(formatDateTime(0)).toBe('Unknown date');
    expect(formatDate(0)).toBe('Unknown date');
    expect(formatTime(0)).toBe('');
  });

  test('the year is omitted only for the current year', () => {
    const now = new Date();
    const thisYear = Math.floor(new Date(now.getFullYear(), 5, 15, 14, 14).getTime() / 1000);
    const lastYear = Math.floor(new Date(now.getFullYear() - 1, 5, 15, 14, 14).getTime() / 1000);
    expect(formatDate(thisYear)).not.toContain(String(now.getFullYear()));
    expect(formatDate(lastYear)).toContain(String(now.getFullYear() - 1));
    expect(formatDateTime(lastYear)).toContain(String(now.getFullYear() - 1));
    expect(formatDateTime(thisYear)).not.toContain(String(now.getFullYear()));
  });

  test('times are rendered in the local zone', () => {
    // 19:14 UTC on a January day is 14:14 EST; whatever the locale, the hour digits must be local.
    const t = formatTime(utc(2024, 1, 15, 19, 14));
    expect(t).toMatch(/(^|\D)(2|14):14/);
    expect(t).not.toMatch(/(^|\D)(7|19):14/);
  });
});
