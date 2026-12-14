import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { describeParsed, parseQuery, resolveDateValue } from '../server/query-parser.ts';
import { cachedTimeZoneCount, isValidTimeZone, zonedDateToEpoch, tzOffsetMs, civilInZone } from '../server/tz.ts';
import type { ParsedQuery } from '../shared/api-types.ts';

const NY = 'America/New_York';
const parse = (q: string, tz = NY): ParsedQuery => parseQuery(q, { tz, now: new Date('2024-06-15T12:00:00Z') });

// Unix seconds of a UTC instant, for readable expectations.
const utc = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

describe('FTS expression', () => {
  const table: { q: string; fts: string | null; exclude?: string | null; terms?: string[]; warnings?: string[] }[] = [
    { q: '', fts: null, exclude: null, terms: [] },
    { q: '   ', fts: null, exclude: null, terms: [] },
    { q: 'coffee', fts: '"coffee"', terms: ['coffee'] },
    { q: 'Coffee Tea', fts: '("Coffee" AND "Tea")', terms: ['Coffee', 'Tea'] },
    { q: '"see you at 5"', fts: '"see you at 5"', terms: ['see you at 5'] },
    { q: '"  spaced   phrase "', fts: '"spaced phrase"', terms: ['spaced phrase'] },
    { q: 'coff*', fts: '"coff"*', terms: ['coff'] },
    { q: 'coff***', fts: '"coff"*', terms: ['coff'] },
    { q: '"see yo"*', fts: '"see yo"*', terms: ['see yo'] },
    { q: 'a OR b', fts: '("a" OR "b")', terms: ['a', 'b'] },
    { q: 'a OR b OR c', fts: '("a" OR "b" OR "c")' },
    { q: 'a b OR c', fts: '("a" AND ("b" OR "c"))' },
    { q: 'a OR b c', fts: '(("a" OR "b") AND "c")' },
    { q: '(a b) OR c', fts: '(("a" AND "b") OR "c")' },
    { q: '(a OR b) (c OR d)', fts: '(("a" OR "b") AND ("c" OR "d"))' },
    { q: '((a))', fts: '"a"' },
    { q: 'a (b)', fts: '("a" AND "b")' },
    { q: 'coffee -espresso', fts: '"coffee" NOT "espresso"', terms: ['coffee'] },
    { q: 'coffee NOT espresso', fts: '"coffee" NOT "espresso"', terms: ['coffee'] },
    { q: 'coffee AND tea', fts: '("coffee" AND "tea")' },
    { q: 'a -b -c', fts: '"a" NOT ("b" OR "c")' },
    { q: 'a -"b c"', fts: '"a" NOT "b c"', terms: ['a'] },
    { q: 'a -(b OR c)', fts: '"a" NOT ("b" OR "c")' },
    { q: 'a -(b c)', fts: '"a" NOT ("b" AND "c")' },
    { q: '(a -b) c', fts: '(("a" NOT "b") AND "c")' },
    { q: '(-a -b) c', fts: '"c" NOT ("a" OR "b")' },
    { q: '-a', fts: null, exclude: '"a"', terms: [] },
    { q: '-a -b', fts: null, exclude: '"a" OR "b"', terms: [] },
    { q: '-"x y"', fts: null, exclude: '"x y"' },
    { q: '(-a -b)', fts: null, exclude: '"a" OR "b"' },
    { q: 'from:me', fts: null, exclude: null, terms: [] },
    // Field clauses never leak into the FTS expression.
    { q: 'coffee from:me is:group after:2024', fts: '"coffee"', terms: ['coffee'] },
    // Unknown fields are searched as text, with a warning.
    { q: 'foo:bar', fts: '"foo:bar"', terms: ['foo:bar'], warnings: ['ignored unknown field "foo:" (searched as text)'] },
    { q: 'foo:"bar baz"', fts: '"foo: bar baz"', warnings: ['ignored unknown field "foo:" (searched as text)'] },
    // Things that look like fields but are not.
    { q: '10:30', fts: '"10:30"', warnings: [] },
    { q: 'https://example.com/a?b=c', fts: '"https://example.com/a?b=c"', warnings: [] },
    { q: ':)', fts: null, warnings: ['ignored ":": it has no letters or digits to search for', 'ignored unmatched ")"'] },
    // Lower-case or / and / not are ordinary words.
    { q: 'a or b', fts: '("a" AND "or" AND "b")' },
    { q: 'a not b and c', fts: '("a" AND "not" AND "b" AND "and" AND "c")' },
    // Typographic double quotes (smart quotes) delimit phrases exactly like straight ones.
    { q: '\u201Cyou see\u201D', fts: '"you see"', terms: ['you see'], warnings: [] },
    { q: '\u201Eyou see\u201C', fts: '"you see"', terms: ['you see'], warnings: [] },
    { q: '\u201Cyou see"', fts: '"you see"', terms: ['you see'], warnings: [] },
    { q: '-\u201Cyou see\u201D alpha', fts: '"alpha" NOT "you see"', terms: ['alpha'], warnings: [] },
    { q: 'don\u2019t', fts: '"don\u2019t"', terms: ['don\u2019t'], warnings: [] }, // U+2019 is an apostrophe, not a quote
  ];

  for (const row of table) {
    test(JSON.stringify(row.q), () => {
      const p = parse(row.q);
      expect(p.ftsMatch).toBe(row.fts);
      if (row.exclude !== undefined) expect(p.excludeMatch).toBe(row.exclude);
      if (row.terms) expect(p.terms).toEqual(row.terms);
      if (row.warnings) expect(p.warnings).toEqual(row.warnings);
    });
  }
});

describe('quoting edge cases', () => {
  const cases: { q: string; fts: string | null; warn?: string }[] = [
    { q: "don't", fts: '"don\'t"' },
    { q: '"rock \'n\' roll"', fts: '"rock \'n\' roll"' },
    { q: '42.5', fts: '"42.5"' },
    { q: '3.14159', fts: '"3.14159"' },
    { q: 'co-op', fts: '"co-op"' },
    { q: 'well-known-fact', fts: '"well-known-fact"' },
    { q: 'café', fts: '"café"' },
    { q: 'naïve résumé', fts: '("naïve" AND "résumé")' },
    { q: '日本語', fts: '"日本語"' },
    { q: 'coffee☕', fts: '"coffee☕"' },
    { q: 'a&b', fts: '"a&b"' },
    { q: 'c++', fts: '"c++"' },
    { q: 'email@example.com', fts: '"email@example.com"' },
    { q: '$100', fts: '"$100"' },
    { q: '#hashtag', fts: '"#hashtag"' },
    { q: 'a"b', fts: '("a" AND "b")', warn: 'unbalanced quote closed at end' }, // the quote starts an (unclosed) phrase
    { q: '"', fts: null, warn: 'unbalanced quote closed at end' },
    { q: '"""', fts: null, warn: 'unbalanced quote closed at end' },
    { q: '""""', fts: null, warn: 'ignored empty quotes ""' },
    { q: '"hello', fts: '"hello"', warn: 'unbalanced quote closed at end' },
    { q: 'hello"', fts: '"hello"', warn: 'unbalanced quote closed at end' },
    { q: '"a" "b"', fts: '("a" AND "b")' },
    { q: '"a""b"', fts: '("a" AND "b")' },
    { q: '🎉', fts: null, warn: 'ignored "🎉": it has no letters or digits to search for' },
    { q: '...', fts: null, warn: 'ignored "...": it has no letters or digits to search for' },
    { q: '!!!', fts: null, warn: 'ignored "!!!": it has no letters or digits to search for' },
    { q: '-', fts: null, warn: 'ignored "-": it has no letters or digits to search for' },
    { q: '- coffee', fts: '"coffee"', warn: 'ignored "-": it has no letters or digits to search for' },
    { q: 'coffee -', fts: '"coffee"', warn: 'ignored "-": it has no letters or digits to search for' },
    { q: '*', fts: null, warn: 'ignored empty term' },
    { q: '"…"', fts: null, warn: 'ignored "…": it has no letters or digits to search for' },
    { q: '"\u0000\u0001x\u0007"', fts: '"x"' },
    { q: 'a\u0000b', fts: '"ab"' },
    { q: 'tab\tseparated\nwords', fts: '("tab" AND "separated" AND "words")' },
    { q: '--a', fts: '"a"', warn: '"--" treated as no exclusion' },
    { q: 'a OR', fts: '"a"', warn: 'ignored "OR" with nothing after it' },
    { q: 'OR a', fts: '"a"', warn: 'ignored "OR" with nothing before it' },
    { q: 'a OR OR b', fts: '("a" OR "b")', warn: 'ignored repeated "OR"' },
    { q: 'OR', fts: null, warn: 'ignored "OR" with nothing before it' },
    { q: '(', fts: null, warn: 'unbalanced "(" closed at end' },
    { q: ')', fts: null, warn: 'ignored unmatched ")"' },
    { q: '(a', fts: '"a"', warn: 'unbalanced "(" closed at end' },
    { q: 'a)', fts: '"a"', warn: 'ignored unmatched ")"' },
    { q: '()', fts: null },
    { q: 'a OR -b', fts: '"a"', warn: 'ignored an exclusion inside OR (exclusions cannot be OR-ed)' },
    { q: '-a OR -b', fts: null, warn: 'ignored an exclusion inside OR (exclusions cannot be OR-ed)' },
    { q: 'x -(-y)', fts: '"x"', warn: 'ignored an exclusion-only group in a position where it cannot apply' },
    { q: 'NOT', fts: null, warn: 'ignored "-" with nothing to exclude' },
    { q: 'AND', fts: null },
  ];
  for (const c of cases) {
    test(JSON.stringify(c.q), () => {
      const p = parse(c.q);
      expect(p.ftsMatch).toBe(c.fts);
      if (c.warn) expect(p.warnings).toContain(c.warn);
      else expect(p.warnings).toEqual([]);
    });
  }

  test('nesting deeper than 64 groups is flattened instead of overflowing the stack', () => {
    const deep = parse('('.repeat(20_000) + 'zzqx' + ')'.repeat(20_000));
    expect(deep.ftsMatch).toBe('"zzqx"');
    expect(deep.warnings).toEqual(['ignored parentheses nested too deeply']);
    const unclosed = parse('('.repeat(10_000) + 'zzqx');
    expect(unclosed.ftsMatch).toBe('"zzqx"');
    expect(unclosed.warnings).toContain('ignored parentheses nested too deeply');
    expect(unclosed.warnings).toContain('unbalanced "(" closed at end');
    // Up to the limit nothing changes; past it the extra `(` and their `)` are dropped and the rest still parses.
    expect(parse('('.repeat(64) + 'a' + ')'.repeat(64)).warnings).toEqual([]);
    const past = parse('('.repeat(70) + 'a' + ')'.repeat(70) + ' b OR c');
    expect(past.ftsMatch).toBe('("a" AND ("b" OR "c"))');
    expect(past.warnings).toEqual(['ignored parentheses nested too deeply']);
    expect(parse('-'.repeat(1) + '('.repeat(5000) + 'a' + ')'.repeat(5000)).excludeMatch).toBe('"a"');
  });

  test('an embedded double quote in a term is doubled in the FTS expression', () => {
    // The tokenizer never lets a raw quote into a term, so exercise the compiler through an unknown
    // field whose quoted value re-opens a quote: foo:"a" b" → phrase `foo: a` then word b then unbalanced.
    const p = parse('foo:"a" b"');
    expect(p.ftsMatch).toBe('("foo: a" AND "b")');
    expect(p.warnings).toContain('unbalanced quote closed at end');
  });
});

describe('every emitted expression is accepted by FTS5', () => {
  const db = new Database(':memory:');
  db.run(`CREATE VIRTUAL TABLE t USING fts5(text, tokenize = "unicode61 remove_diacritics 2")`);
  db.run(`INSERT INTO t(text) VALUES ('hello world 42.5 café don''t co-op party'), ('see you at 5'), ('http://example.com link')`);
  const nasty = [
    'hello', '"', '""', '"""', '"hello', 'hello"', 'a"b"c"d', '(', ')', '((', '))', '()', '(()', 'NOT', 'AND', 'OR',
    'NOT NOT NOT', 'a NOT', 'NOT a', 'a AND', 'AND a', 'a OR', 'OR a', 'a OR OR b', '-', '--', '---', '-a', '- -a',
    '*', '**', 'a*', '*a', 'a**b', '"a"*', '"a" *', 'a -', '- a', 'a:', ':a', '::', 'from:', 'from:"', 'from:"x',
    'col:val', 'a.b.c', '...', '!!!', '🎉', '🎉🎉', 'a🎉b', 'café', 'naïve', '日本語テキスト', 'Ñandú', 'ß', 'İ',
    '\u0000', 'a\u0000b', '\u0001\u0002\u0003', '​', 'a​b', '﻿', '{', '}', '[', ']', '^', '~', '`', '\\',
    '\\"', '\\\\', "'", "''", "'a'", 'a OR b NOT c AND d', '(a OR b) NOT (c AND d)', '-(a -(b -(c)))', '((((((a))))))',
    'a) (b', ') a (', '"a" OR "b" -"c" (d OR e) -(f g)', 'hello NEAR world', 'NEAR(a b)', 'a:b:c:d', 'rank', 'rowid',
    'text:hello', 'messages_fts', '"hello" NOT', 'hello world'.repeat(50), 'x'.repeat(5000), '"' + 'y'.repeat(3000),
    'a OR (b', 'a) OR b', '"a OR b"', '"a" "b" "c" OR "d" "e"', '-"a" -"b" -"c"', 'from:me -from:me is:x has:y',
    'after:2024-02-30 before:9999 on:abc', 'after:"2024-03-10"', '"unterminated phrase with (parens) and -dashes',
  ];
  for (const q of nasty) {
    test(JSON.stringify(q.length > 40 ? `${q.slice(0, 40)}…(${q.length})` : q), () => {
      const p = parse(q);
      for (const expr of [p.ftsMatch, p.excludeMatch]) {
        if (expr === null) continue;
        expect(() => db.query('SELECT rowid FROM t WHERE t MATCH ?').all(expr)).not.toThrow();
      }
    });
  }
});

describe('fields', () => {
  test('from:me / from:them / -from:me', () => {
    expect(parse('from:me').filters).toEqual({ from: 'me' });
    expect(parse('from:them').filters).toEqual({ from: 'them' });
    expect(parse('from:other').filters).toEqual({ from: 'them' });
    expect(parse('-from:me').filters).toEqual({ from: 'them' });
    expect(parse('FROM:ME').filters).toEqual({ from: 'me' });
  });

  test('conflicting direction filters warn and keep the last one', () => {
    const p = parse('from:me from:them');
    expect(p.filters.from).toBe('them');
    expect(p.warnings).toContain('conflicting from:me / from:them filters; using from:them');
  });

  test('from:<name>, bare and quoted, including phone / email values', () => {
    expect(parse('from:alice').filters.fromName).toEqual(['alice']);
    expect(parse('from:"Alice Smith"').filters.fromName).toEqual(['Alice Smith']);
    expect(parse('from:+15035551234').filters.fromName).toEqual(['+15035551234']);
    expect(parse('from:alice@example.com').filters.fromName).toEqual(['alice@example.com']);
    expect(parse('from:alice from:bob').filters.fromName).toEqual(['alice', 'bob']);
    expect(parse('from:alice from:alice').filters.fromName).toEqual(['alice']);
    expect(parse('from:ali*').filters.fromName).toEqual(['ali']);
  });

  test('with: / contact: / in:', () => {
    const p = parse('with:ada contact:"grace h" in:"family chat" in:lab');
    expect(p.filters.withName).toEqual(['ada', 'grace h']);
    expect(p.filters.inChat).toEqual(['family chat', 'lab']);
    expect(p.ftsMatch).toBeNull();
    expect(parse('in:\u201Cfamily chat\u201D').filters).toEqual({ inChat: ['family chat'] }); // smart quotes
  });

  test('with:me / contact:me / with:them are not names: ignored with a hint', () => {
    for (const q of ['with:me', 'contact:me', 'with:ME', 'with:"me"', '-with:me']) {
      const p = parse(q);
      expect([q, p.filters]).toEqual([q, {}]);
      expect(p.warnings).toEqual([
        `ignored ${q.startsWith('contact') ? 'contact' : 'with'}:me (every conversation already includes you; use from:me to filter by sender)`,
      ]);
      expect(describeParsed(p)).toEqual([]);
    }
    expect(parse('with:them').warnings).toEqual(['ignored with:them (use from:them to filter by sender)']);
    expect(parse('with:others').filters).toEqual({});
    expect(parse('with:melissa').filters).toEqual({ withName: ['melissa'] });
  });

  test('negating a group applies the negation to the fields inside it', () => {
    expect(parse('-(from:me)')).toMatchObject({ filters: { from: 'them' }, ftsMatch: null, warnings: [] });
    expect(parse('NOT (from:me)').filters).toEqual({ from: 'them' });
    expect(parse('-(-(from:me))').filters).toEqual({ from: 'me' });
    expect(parse('-(is:group)').filters).toEqual({ kind: 'direct' });
    const mixed = parse('-(from:me alpha)');
    expect(mixed.filters).toEqual({ from: 'them' });
    expect(mixed.ftsMatch).toBeNull();
    expect(mixed.excludeMatch).toBe('"alpha"');
    expect(mixed.warnings).toEqual([]);
    const text = parse('beta -(from:me alpha)');
    expect(text.ftsMatch).toBe('"beta" NOT "alpha"');
    expect(text.filters).toEqual({ from: 'them' });
    // Fields that cannot be negated still say so, even inside a group.
    const alice = parse('-(from:alice)');
    expect(alice.filters).toEqual({});
    expect(alice.warnings).toEqual(['ignored -from:alice (this filter cannot be negated)']);
    // A truly empty operand is still reported.
    expect(parse('-()').warnings).toEqual(['ignored "-" with nothing to exclude']);
  });

  test('OR next to a field clause warns the same way on either side and keeps the text chain alive', () => {
    const warning = 'field filters always apply; "OR" next to from:me was ignored';
    const left = parse('from:me OR alpha');
    const right = parse('alpha OR from:me');
    expect(left.ftsMatch).toBe('"alpha"');
    expect(right.ftsMatch).toBe('"alpha"');
    expect(left.filters).toEqual({ from: 'me' });
    expect(right.filters).toEqual({ from: 'me' });
    expect(left.warnings).toEqual([warning]);
    expect(right.warnings).toEqual([warning]);
    const chain = parse('alpha OR from:me OR beta');
    expect(chain.ftsMatch).toBe('("alpha" OR "beta")');
    expect(chain.warnings).toEqual([warning]);
    // Repeated from:/service: values are "any of" in SQL already, so OR between them is not a problem.
    expect(parse('from:alice OR from:bob').warnings).toEqual([]);
    expect(parse('from:alice OR from:bob').filters).toEqual({ fromName: ['alice', 'bob'] });
    expect(parse('service:sms OR service:rcs').warnings).toEqual([]);
    // Repeated with:/in: values must all match, so OR between them cannot mean "either".
    expect(parse('with:ada OR with:grace').warnings).toEqual([
      'field filters always apply; "OR" next to with:grace was ignored (repeated with: clauses must all match)',
    ]);
    expect(parse('with:ada OR with:grace').filters).toEqual({ withName: ['ada', 'grace'] });
    expect(parse('in:lab OR alpha').warnings).toEqual(['field filters always apply; "OR" next to in:lab was ignored']);
  });

  test('is: / has: / service:', () => {
    expect(parse('is:group').filters.kind).toBe('group');
    expect(parse('is:direct').filters.kind).toBe('direct');
    expect(parse('is:dm').filters.kind).toBe('direct');
    expect(parse('-is:group').filters.kind).toBe('direct');
    expect(parse('is:weird').warnings).toContain('ignored is:weird (expected is:group or is:direct)');
    expect(parse('has:attachment has:image has:video has:audio has:link').filters.has).toEqual([
      'attachment', 'image', 'video', 'audio', 'link',
    ]);
    expect(parse('has:photo has:pics has:url has:voice').filters.has).toEqual(['image', 'link', 'audio']);
    expect(parse('has:thing').warnings).toContain('ignored has:thing (expected attachment, image, video, audio or link)');
    expect(parse('service:SMS service:imessage').filters.service).toEqual(['sms', 'imessage']);
  });

  test('negating a filter that cannot be negated warns and ignores it', () => {
    const p = parse('-from:alice -with:bob -in:"x y" -has:image -service:sms -after:2024 -on:2024-01-01');
    expect(p.filters).toEqual({});
    expect(p.warnings).toEqual([
      'ignored -from:alice (this filter cannot be negated)',
      'ignored -with:bob (this filter cannot be negated)',
      'ignored -in:"x y" (this filter cannot be negated)',
      'ignored -has:image (this filter cannot be negated)',
      'ignored -service:sms (this filter cannot be negated)',
      'ignored -after:2024 (this filter cannot be negated)',
      'ignored -on:2024-01-01 (this filter cannot be negated)',
    ]);
  });

  test('empty field values warn', () => {
    expect(parse('from:').warnings).toEqual(['ignored "from:" with no value']);
    expect(parse('from:""').warnings).toEqual(['ignored "from:" with no value']);
  });

  test('fields inside groups and OR still apply globally', () => {
    const p = parse('(coffee from:me) OR tea');
    expect(p.filters.from).toBe('me');
    expect(p.ftsMatch).toBe('("coffee" OR "tea")');
  });
});

describe('date resolution', () => {
  test('zonedDateToEpoch: New York across the 2024 spring-forward (Mar 10)', () => {
    expect(zonedDateToEpoch(2024, 3, 9, NY)).toBe(utc('2024-03-09T05:00:00Z')); // EST (UTC-5)
    expect(zonedDateToEpoch(2024, 3, 10, NY)).toBe(utc('2024-03-10T05:00:00Z')); // midnight is still EST
    expect(zonedDateToEpoch(2024, 3, 11, NY)).toBe(utc('2024-03-11T04:00:00Z')); // EDT (UTC-4)
    // Mar 10 is a 23-hour day.
    expect(zonedDateToEpoch(2024, 3, 11, NY) - zonedDateToEpoch(2024, 3, 10, NY)).toBe(23 * 3600);
  });

  test('zonedDateToEpoch: New York across the 2024 fall-back (Nov 3)', () => {
    expect(zonedDateToEpoch(2024, 11, 3, NY)).toBe(utc('2024-11-03T04:00:00Z'));
    expect(zonedDateToEpoch(2024, 11, 4, NY)).toBe(utc('2024-11-04T05:00:00Z'));
    expect(zonedDateToEpoch(2024, 11, 4, NY) - zonedDateToEpoch(2024, 11, 3, NY)).toBe(25 * 3600);
  });

  test('zonedDateToEpoch: UTC and zones east of UTC', () => {
    expect(zonedDateToEpoch(2024, 3, 10, 'UTC')).toBe(utc('2024-03-10T00:00:00Z'));
    expect(zonedDateToEpoch(1970, 1, 1, 'UTC')).toBe(0);
    expect(zonedDateToEpoch(2024, 3, 31, 'Europe/Berlin')).toBe(utc('2024-03-30T23:00:00Z')); // CET → CEST later that day
    expect(zonedDateToEpoch(2024, 4, 1, 'Europe/Berlin')).toBe(utc('2024-03-31T22:00:00Z'));
    expect(zonedDateToEpoch(2024, 6, 1, 'Asia/Kolkata')).toBe(utc('2024-05-31T18:30:00Z'));
    expect(zonedDateToEpoch(2024, 6, 1, 'Pacific/Auckland')).toBe(utc('2024-05-31T12:00:00Z'));
  });

  test('zonedDateToEpoch: midnight inside a DST gap resolves to the first instant after the gap', () => {
    // Chile moves clocks from 00:00 to 01:00 on 2024-09-08, so midnight does not exist.
    const epoch = zonedDateToEpoch(2024, 9, 8, 'America/Santiago');
    expect(epoch).toBe(utc('2024-09-08T04:00:00Z'));
    expect(civilInZone(epoch * 1000, 'America/Santiago')).toMatchObject({ year: 2024, month: 9, day: 8, hour: 1 });
  });

  test('tzOffsetMs', () => {
    expect(tzOffsetMs(Date.parse('2024-01-15T12:00:00Z'), NY)).toBe(-5 * 3600_000);
    expect(tzOffsetMs(Date.parse('2024-07-15T12:00:00Z'), NY)).toBe(-4 * 3600_000);
    expect(tzOffsetMs(Date.parse('2024-07-15T12:00:00Z'), 'UTC')).toBe(0);
  });

  test('resolveDateValue granularity', () => {
    expect(resolveDateValue('2024', 'UTC')).toEqual({ start: utc('2024-01-01T00:00:00Z'), end: utc('2025-01-01T00:00:00Z') });
    expect(resolveDateValue('2024-02', 'UTC')).toEqual({ start: utc('2024-02-01T00:00:00Z'), end: utc('2024-03-01T00:00:00Z') });
    expect(resolveDateValue('2024-12', 'UTC')).toEqual({ start: utc('2024-12-01T00:00:00Z'), end: utc('2025-01-01T00:00:00Z') });
    expect(resolveDateValue('2024-02-29', 'UTC')).toEqual({ start: utc('2024-02-29T00:00:00Z'), end: utc('2024-03-01T00:00:00Z') });
    expect(resolveDateValue('2024-12-31', 'UTC')).toEqual({ start: utc('2024-12-31T00:00:00Z'), end: utc('2025-01-01T00:00:00Z') });
    expect(resolveDateValue('2024-3-5', 'UTC')).toEqual({ start: utc('2024-03-05T00:00:00Z'), end: utc('2024-03-06T00:00:00Z') });
    expect(resolveDateValue('2024/03/05', 'UTC')).toEqual(resolveDateValue('2024-03-05', 'UTC'));
  });

  test('resolveDateValue rejects invalid dates', () => {
    for (const bad of ['2023-02-29', '2024-13-01', '2024-00-10', '2024-04-31', '24-01-01', '20240101', 'yesterday-ish', '1800', '2200', '2024-1-1-1', '']) {
      expect(resolveDateValue(bad, 'UTC')).toBeNull();
    }
  });

  test('resolveDateValue today / yesterday use now + tz', () => {
    const now = new Date('2024-06-15T02:00:00Z'); // Jun 14 22:00 in New York
    expect(resolveDateValue('today', NY, now)).toEqual({ start: utc('2024-06-14T04:00:00Z'), end: utc('2024-06-15T04:00:00Z') });
    expect(resolveDateValue('yesterday', NY, now)).toEqual({ start: utc('2024-06-13T04:00:00Z'), end: utc('2024-06-14T04:00:00Z') });
    expect(resolveDateValue('today', 'UTC', now)).toEqual({ start: utc('2024-06-15T00:00:00Z'), end: utc('2024-06-16T00:00:00Z') });
  });

  test('before: / after: / on: in New York', () => {
    expect(parse('after:2024-03-10').filters).toEqual({ after: utc('2024-03-10T05:00:00Z') });
    expect(parse('before:2024-03-11').filters).toEqual({ before: utc('2024-03-11T04:00:00Z') });
    expect(parse('on:2024-03-10').filters).toEqual({ after: utc('2024-03-10T05:00:00Z'), before: utc('2024-03-11T04:00:00Z') });
    expect(parse('on:2024-11').filters).toEqual({ after: utc('2024-11-01T04:00:00Z'), before: utc('2024-12-01T05:00:00Z') });
    expect(parse('after:2024').filters).toEqual({ after: utc('2024-01-01T05:00:00Z') });
    expect(parse('before:2024').filters).toEqual({ before: utc('2024-01-01T05:00:00Z') });
  });

  test('before: / after: / on: in UTC', () => {
    expect(parse('on:2024-03-10', 'UTC').filters).toEqual({ after: utc('2024-03-10T00:00:00Z'), before: utc('2024-03-11T00:00:00Z') });
    expect(parse('after:2023 before:2025', 'UTC').filters).toEqual({ after: utc('2023-01-01T00:00:00Z'), before: utc('2025-01-01T00:00:00Z') });
  });

  test('quoted date values work', () => {
    expect(parse('after:"2024-03-10"', 'UTC').filters).toEqual({ after: utc('2024-03-10T00:00:00Z') });
  });

  test('multiple date clauses intersect', () => {
    const p = parse('after:2024 after:2024-06 before:2025 before:2024-09', 'UTC');
    expect(p.filters).toEqual({ after: utc('2024-06-01T00:00:00Z'), before: utc('2024-09-01T00:00:00Z') });
    const q = parse('on:2024 after:2024-03', 'UTC');
    expect(q.filters).toEqual({ after: utc('2024-03-01T00:00:00Z'), before: utc('2025-01-01T00:00:00Z') });
  });

  test('empty ranges warn', () => {
    const p = parse('after:2025 before:2024', 'UTC');
    expect(p.warnings).toContain('date filters exclude every date (after is not earlier than before)');
  });

  test('invalid dates warn and are dropped', () => {
    const p = parse('after:2024-13-01 before:nope on:2023-02-29');
    expect(p.filters).toEqual({});
    expect(p.warnings).toEqual([
      'ignored after:2024-13-01 (expected YYYY, YYYY-MM or YYYY-MM-DD)',
      'ignored before:nope (expected YYYY, YYYY-MM or YYYY-MM-DD)',
      'ignored on:2023-02-29 (expected YYYY, YYYY-MM or YYYY-MM-DD)',
    ]);
  });

  test('unknown time zone falls back to America/New_York with a warning', () => {
    const p = parseQuery('after:2024', { tz: 'Mars/Olympus_Mons' });
    expect(p.filters.after).toBe(utc('2024-01-01T05:00:00Z'));
    expect(p.warnings).toContain('unknown time zone "Mars/Olympus_Mons"; dates interpreted in America/New_York');
  });

  test('time zone validation: case variants and offsets are accepted, junk is rejected before Intl', () => {
    expect(isValidTimeZone('america/new_york')).toBe(true);
    expect(isValidTimeZone('+05:30')).toBe(true);
    expect(isValidTimeZone('Etc/GMT+5')).toBe(true);
    expect(isValidTimeZone('America/Port-au-Prince')).toBe(true);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone('America/New York')).toBe(false);
    expect(isValidTimeZone('A'.repeat(65))).toBe(false);
    expect(isValidTimeZone('<script>')).toBe(false);
    expect(parseQuery('after:2024', { tz: 'AMERICA/new_york' }).filters.after).toBe(utc('2024-01-01T05:00:00Z'));
  });

  test('the formatter cache is keyed by canonical zone and bounded', () => {
    const before = cachedTimeZoneCount();
    const zone = 'America/Argentina/Buenos_Aires';
    for (let i = 0; i < 1000; i++) {
      // a different letter-case spelling each time
      const variant = zone
        .split('')
        .map((ch, idx) => ((i >> idx % 20) & 1 ? ch.toUpperCase() : ch.toLowerCase()))
        .join('');
      expect(isValidTimeZone(variant)).toBe(true);
    }
    expect(cachedTimeZoneCount()).toBeLessThanOrEqual(before + 1);
    for (let h = 0; h < 14; h++) for (let m = 0; m < 60; m += 15) isValidTimeZone(`+${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    expect(cachedTimeZoneCount()).toBeLessThanOrEqual(256);
  });
});

describe('describeParsed', () => {
  test('terms and phrases', () => {
    expect(describeParsed(parse('coffee "see you at 5" coff*'))).toEqual(['coffee', 'phrase "see you at 5"', 'coff']);
  });

  test('filters', () => {
    const chips = describeParsed(parse('from:me from:"Ada Lovelace" with:grace in:lab is:group has:image service:sms'), { tz: NY });
    expect(chips).toEqual(['from me', 'from Ada Lovelace', 'with grace', 'in lab', 'group chats', 'has image', 'via sms']);
  });

  test('dates: day / month / year granularity and on:', () => {
    expect(describeParsed(parse('after:2024-03-01'), { tz: NY })).toEqual(['after Mar 2024']); // same instant as after:2024-03
    expect(describeParsed(parse('after:2024-03-02'), { tz: NY })).toEqual(['after Mar 2, 2024']);
    expect(describeParsed(parse('before:2024-03'), { tz: NY })).toEqual(['before Mar 2024']);
    expect(describeParsed(parse('after:2024'), { tz: NY })).toEqual(['after 2024']);
    expect(describeParsed(parse('on:2024-03-10'), { tz: NY })).toEqual(['on Mar 10, 2024']);
    expect(describeParsed(parse('on:2024-03'), { tz: NY })).toEqual(['on Mar 2024']);
    expect(describeParsed(parse('on:2024'), { tz: NY })).toEqual(['on 2024']);
    expect(describeParsed(parse('after:2024-03-10 before:2024-04-01'), { tz: NY })).toEqual(['after Mar 10, 2024', 'before Apr 2024']);
  });

  test('epoch bounds that are not midnight show the time', () => {
    const p: ParsedQuery = { ftsMatch: null, excludeMatch: null, terms: [], warnings: [], filters: { after: utc('2024-03-03T19:14:00Z') } };
    expect(describeParsed(p, { tz: NY })).toEqual(['after Mar 3, 2024, 2:14 PM']);
  });
});
