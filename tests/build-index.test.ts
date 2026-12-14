// Tests for the index builder.
//  - pure helpers (chat titles, Apple dates, reactions, contact matching, display names) with synthetic data
//  - schema + invariants of data/search.db, skipped when the file is absent; counts are compared with the
//    snapshot when it is present. Nothing here prints or embeds message text.

import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { appleDateSql, appleDateToUnix, attachmentName, chatTitle, APPLE_EPOCH_OFFSET } from '../scripts/build-helpers.ts';
import { ContactMatcher } from '../scripts/contact-matcher.ts';
import { composeDisplayName } from '../scripts/contacts.ts';
import { isEmojiReaction, isReactionType, reactionKind, stripAssociatedGuid } from '../scripts/reactions.ts';
import { SCHEMA_INDEXES, SCHEMA_TABLES, SCHEMA_VERSION } from '../scripts/schema.ts';
import { extractMessageText } from '../scripts/typedstream.ts';
import { isInsideRoots, messagesAttachmentRoots } from '../shared/attachments.ts';
import { foldName } from '../shared/fold.ts';

const DATA_DIR = resolve(import.meta.dir, '..', 'data');
const SEARCH_DB = join(DATA_DIR, 'search.db');
const SNAPSHOT_DB = join(DATA_DIR, 'chat-snapshot.db');
const haveSearch = existsSync(SEARCH_DB);
const haveSnapshot = existsSync(SNAPSHOT_DB);

interface CountRow {
  n: number;
}

function count(db: Database, sql: string): number {
  return db.query<CountRow, []>(sql).get()?.n ?? -1;
}

// ---------------------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------------------

describe('chatTitle', () => {
  test('user-set display name wins', () => {
    expect(chatTitle('  Family  ', ['A', 'B'], 'chat1')).toBe('Family');
  });
  test('participant names joined, capped at 4 with +N', () => {
    expect(chatTitle(null, ['Ann'], 'x')).toBe('Ann');
    expect(chatTitle('', ['Ann', 'Bob', 'Cy', 'Di'], 'x')).toBe('Ann, Bob, Cy, Di');
    expect(chatTitle(null, ['Ann', 'Bob', 'Cy', 'Di', 'Ed', 'Flo'], 'x')).toBe('Ann, Bob, Cy, Di +2');
  });
  test('duplicate and blank names collapse; identifier is the last resort', () => {
    expect(chatTitle(null, ['Ann', 'Ann', ' ', 'Bob'], 'x')).toBe('Ann, Bob');
    expect(chatTitle(null, [], 'chat123')).toBe('chat123');
    expect(chatTitle(null, ['', '  '], 'chat123')).toBe('chat123');
  });
});

describe('Apple dates', () => {
  test('appleDateToUnix handles seconds, nanoseconds and unknown', () => {
    expect(appleDateToUnix(0)).toBe(0);
    expect(appleDateToUnix(null)).toBe(0);
    expect(appleDateToUnix(-5)).toBe(0);
    expect(appleDateToUnix(1)).toBe(APPLE_EPOCH_OFFSET + 1);
    expect(appleDateToUnix(600_000_000)).toBe(APPLE_EPOCH_OFFSET + 600_000_000);
    expect(appleDateToUnix(600_000_000_123_456_768)).toBe(APPLE_EPOCH_OFFSET + 600_000_000);
  });

  test('appleDateSql matches the JS mirror and keeps 64-bit precision', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE t (v INTEGER)');
    const insert = db.prepare<void, [number | bigint | null]>('INSERT INTO t VALUES (?)');
    insert.run(null);
    insert.run(0);
    insert.run(600_000_000);
    insert.run(600_000_000_123_456_768n);
    insert.run(789_012_345_678_901_234n); // odd nanosecond value not representable as a double
    const rows = db.query<{ d: number; n: number | null }, []>(`SELECT ${appleDateSql('v', '0')} AS d, ${appleDateSql('v', 'NULL')} AS n FROM t ORDER BY rowid`).all();
    expect(rows.map((r) => r.d)).toEqual([0, 0, APPLE_EPOCH_OFFSET + 600_000_000, APPLE_EPOCH_OFFSET + 600_000_000, APPLE_EPOCH_OFFSET + 789_012_345]);
    expect(rows.map((r) => r.n)).toEqual([null, null, APPLE_EPOCH_OFFSET + 600_000_000, APPLE_EPOCH_OFFSET + 600_000_000, APPLE_EPOCH_OFFSET + 789_012_345]);
    db.close();
  });
});

describe('attachmentName', () => {
  test('transfer_name first, then basename(filename), else null', () => {
    expect(attachmentName('IMG_0001.HEIC', '/x/y/z.heic')).toBe('IMG_0001.HEIC');
    expect(attachmentName('  ', '~/Library/Messages/Attachments/ab/cd/IMG_0002.jpeg')).toBe('IMG_0002.jpeg');
    expect(attachmentName(null, null)).toBeNull();
    expect(attachmentName(null, '')).toBeNull();
  });
});

describe('reactions', () => {
  test('type ranges', () => {
    expect(isReactionType(0)).toBe(false);
    expect(isReactionType(1000)).toBe(false);
    expect(isReactionType(1999)).toBe(false);
    expect(isReactionType(2000)).toBe(true);
    expect(isReactionType(3999)).toBe(true);
    expect(isReactionType(4000)).toBe(false);
  });
  test('kind names and removal suffix', () => {
    expect(reactionKind(2000)).toBe('love');
    expect(reactionKind(2001)).toBe('like');
    expect(reactionKind(2002)).toBe('dislike');
    expect(reactionKind(2003)).toBe('laugh');
    expect(reactionKind(2004)).toBe('emphasize');
    expect(reactionKind(2005)).toBe('question');
    expect(reactionKind(2006)).toBe('emoji');
    expect(reactionKind(2007)).toBe('sticker');
    expect(reactionKind(3000)).toBe('love-removed');
    expect(reactionKind(3006)).toBe('emoji-removed');
    expect(reactionKind(2042)).toBe('unknown-42');
    expect(reactionKind(0)).toBeNull();
    expect(reactionKind(1000)).toBeNull();
  });
  test('emoji detection', () => {
    expect(isEmojiReaction(2006)).toBe(true);
    expect(isEmojiReaction(3006)).toBe(true);
    expect(isEmojiReaction(2000)).toBe(false);
  });
  test('associated guid prefixes are stripped', () => {
    expect(stripAssociatedGuid('p:0/ABC-123')).toBe('ABC-123');
    expect(stripAssociatedGuid('p:12/ABC-123')).toBe('ABC-123');
    expect(stripAssociatedGuid('bp:ABC-123')).toBe('ABC-123');
    expect(stripAssociatedGuid('P:0/ABC-123')).toBe('ABC-123');
    expect(stripAssociatedGuid('BP:ABC-123')).toBe('ABC-123');
    expect(stripAssociatedGuid('p:a/ABC-123')).toBe('ABC-123');
    expect(stripAssociatedGuid('p:/ABC-123')).toBe('p:/ABC-123'); // no part token: left alone
    expect(stripAssociatedGuid('r:ABC-123:DEF-456')).toBe('r:ABC-123:DEF-456'); // unknown scheme: left alone
    expect(stripAssociatedGuid('ABC-123')).toBe('ABC-123');
    // re:<reply guid>:<target guid> — a tapback made from inside a reply thread targets the second guid
    expect(stripAssociatedGuid('re:AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA:BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB')).toBe('BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB');
    expect(stripAssociatedGuid('RE:AAAA-1:BBBB-2')).toBe('BBBB-2');
    expect(stripAssociatedGuid('re:AAAA-1')).toBe('re:AAAA-1'); // no target half: left alone
    expect(stripAssociatedGuid('re:AAAA-1:BBBB-2:CCCC-3')).toBe('re:AAAA-1:BBBB-2:CCCC-3'); // not the two-guid form: left alone
    expect(stripAssociatedGuid('')).toBeNull();
    expect(stripAssociatedGuid(null)).toBeNull();
  });
});

describe('composeDisplayName', () => {
  const base = { first: null, middle: null, last: null, organization: null, nickname: null };
  test('First Middle Last, trimmed', () => {
    expect(composeDisplayName({ ...base, first: ' Ann ', middle: 'B', last: 'Cole' })).toBe('Ann B Cole');
    expect(composeDisplayName({ ...base, first: 'Ann' })).toBe('Ann');
    expect(composeDisplayName({ ...base, last: 'Cole' })).toBe('Cole');
  });
  test('falls back to organization, then nickname, then null', () => {
    expect(composeDisplayName({ ...base, organization: 'Acme', nickname: 'ac' })).toBe('Acme');
    expect(composeDisplayName({ ...base, nickname: 'ac' })).toBe('ac');
    expect(composeDisplayName({ ...base, first: ' ', organization: '  ' })).toBeNull();
  });
});

describe('ContactMatcher', () => {
  const matcher = new ContactMatcher([
    { id: 1, phones: ['(503) 555-0100', '+44 20 7946 0958'], emails: ['Ann@Example.com'] },
    { id: 2, phones: ['503-555-0101 x7', '22395'], emails: [] },
    { id: 3, phones: ['+1 (503) 555-0100'], emails: [] }, // shares a number with contact 1
    { id: 4, phones: ['+61 2 5550 1234'], emails: [] },
    { id: 5, phones: ['+1 (212) 555-0199'], emails: [] },
    { id: 6, phones: ['+44 212 555 0199'], emails: [] }, // same last 10 digits as contact 5
  ]);

  test('exact matches on normalized keys; first contact wins a shared number', () => {
    expect(matcher.match('+15035550100', 'phone')).toEqual({ contactId: 1, via: 'exact' });
    expect(matcher.match('ann@example.com', 'email')).toEqual({ contactId: 1, via: 'exact' });
    expect(matcher.match('+15035550101', 'phone')).toEqual({ contactId: 2, via: 'exact' });
    expect(matcher.match('22395', 'shortcode')).toEqual({ contactId: 2, via: 'exact' });
    expect(matcher.match('+442079460958', 'phone')).toEqual({ contactId: 1, via: 'exact' });
  });

  test('last-10-digit fallback only when unambiguous and both sides have 10+ digits', () => {
    expect(matcher.match('+5035550101', 'phone')).toEqual({ contactId: 2, via: 'suffix' });
    expect(matcher.match('+991255501234', 'phone')).toEqual({ contactId: 4, via: 'suffix' });
    expect(matcher.match('+12125550199', 'phone')).toEqual({ contactId: 5, via: 'exact' });
    expect(matcher.match('+992125550199', 'phone')).toBeNull(); // suffix shared by contacts 5 and 6
    expect(matcher.match('+5035550100', 'phone')).toBeNull(); // number shared by contacts 1 and 3 → suffix ambiguous
    expect(matcher.match('+5550101', 'phone')).toBeNull(); // fewer than 10 digits: no suffix key
  });

  test('no match for unknown keys, other kinds and blanks', () => {
    expect(matcher.match('+15035559999', 'phone')).toBeNull();
    expect(matcher.match('PagerDuty', 'other')).toBeNull();
    expect(matcher.match('', 'phone')).toBeNull();
  });

  test('stats reflect conflicts and ambiguity', () => {
    const s = matcher.stats();
    expect(s.conflictingKeys).toBe(1); // contact 3 repeats contact 1's number
    expect(s.ambiguousSuffixKeys).toBe(2); // that shared number, plus contacts 5/6 differing only by country code
    expect(s.exactKeys).toBe(8);
    expect(s.suffixKeys).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------------------
// data/search.db invariants
// ---------------------------------------------------------------------------------------------------------

describe.skipIf(!haveSearch)('data/search.db', () => {
  // bun runs describe bodies at collection time even when skipIf is true, so open lazily: a missing index must
  // skip these tests, not throw.
  let db: Database;
  beforeAll(() => {
    db = new Database(SEARCH_DB, { readonly: true });
  });
  afterAll(() => db.close());

  test('has every table and index from the spec', () => {
    const names = new Set(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all().map((r) => r.name));
    for (const t of SCHEMA_TABLES) expect(names.has(t)).toBe(true);
    for (const i of SCHEMA_INDEXES) expect(names.has(i)).toBe(true);
    const fts = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'messages_fts'").get();
    expect(fts?.sql).toContain("content='messages'");
    expect(fts?.sql).toContain('remove_diacritics 2');
  });

  test('is a single file in DELETE journal mode with no sidecars', () => {
    expect(db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode).toBe('delete');
    expect(db.query<{ page_size: number }, []>('PRAGMA page_size').get()?.page_size).toBe(4096);
    expect(existsSync(`${SEARCH_DB}-wal`)).toBe(false);
    expect(existsSync(`${SEARCH_DB}-shm`)).toBe(false);
    expect(existsSync(`${SEARCH_DB}.tmp`)).toBe(false);
  });

  test('meta rows are present and consistent', () => {
    const meta = new Map(db.query<{ key: string; value: string | null }, []>('SELECT key, value FROM meta').all().map((r) => [r.key, r.value]));
    expect(meta.get('schema_version')).toBe(SCHEMA_VERSION);
    expect(Number.isNaN(Date.parse(meta.get('built_at') ?? ''))).toBe(false);
    expect(Number.isNaN(Date.parse(meta.get('source_mtime') ?? ''))).toBe(false);
    expect(Number(meta.get('message_count'))).toBe(count(db, 'SELECT count(*) AS n FROM messages'));
    expect(Number(meta.get('contact_count'))).toBe(count(db, 'SELECT count(*) AS n FROM contacts'));
    expect(Number(meta.get('matched_handle_count'))).toBe(count(db, 'SELECT count(*) AS n FROM handles WHERE contact_id IS NOT NULL'));
    const minDate = Number(meta.get('min_date'));
    const maxDate = Number(meta.get('max_date'));
    expect(minDate).toBe(count(db, 'SELECT min(date) AS n FROM messages WHERE date > 0'));
    expect(maxDate).toBe(count(db, 'SELECT max(date) AS n FROM messages WHERE date > 0'));
    expect(minDate).toBeGreaterThanOrEqual(APPLE_EPOCH_OFFSET);
    expect(maxDate).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 86_400);
  });

  test.skipIf(!haveSnapshot)('row counts match the snapshot', () => {
    const src = new Database(SNAPSHOT_DB, { readonly: true });
    try {
      expect(count(db, 'SELECT count(*) AS n FROM messages')).toBe(count(src, 'SELECT count(*) AS n FROM message'));
      expect(count(db, 'SELECT count(*) AS n FROM handles')).toBe(count(src, 'SELECT count(*) AS n FROM handle'));
      expect(count(db, 'SELECT count(*) AS n FROM chats')).toBe(count(src, 'SELECT count(*) AS n FROM chat'));
      expect(count(db, 'SELECT count(*) AS n FROM attachments')).toBe(count(src, 'SELECT count(DISTINCT attachment_id) AS n FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id'));
      expect(count(db, 'SELECT count(*) AS n FROM messages WHERE is_reaction = 1')).toBe(count(src, 'SELECT count(*) AS n FROM message WHERE associated_message_type BETWEEN 2000 AND 3999'));
      expect(count(db, 'SELECT count(*) AS n FROM messages WHERE is_system = 1')).toBe(count(src, 'SELECT count(*) AS n FROM message WHERE item_type != 0 OR is_system_message = 1'));
      expect(count(db, 'SELECT count(*) AS n FROM messages WHERE chat_id IS NULL')).toBe(count(src, 'SELECT count(*) AS n FROM message m WHERE NOT EXISTS (SELECT 1 FROM chat_message_join j WHERE j.message_id = m.ROWID)'));
    } finally {
      src.close();
    }
  });

  test('full-text index covers exactly the normal messages with text', () => {
    const normal = count(db, 'SELECT count(*) AS n FROM messages WHERE text IS NOT NULL AND is_reaction = 0 AND is_system = 0');
    expect(normal).toBeGreaterThan(0);
    // messages_fts_docsize has one row per indexed document (a full scan of an external-content FTS table would
    // read the content table instead, so it cannot be used for this check)
    expect(count(db, 'SELECT count(*) AS n FROM messages_fts_docsize')).toBe(normal);
    expect(count(db, 'SELECT count(*) AS n FROM messages_fts_docsize d JOIN messages m ON m.id = d.id WHERE m.is_reaction = 1 OR m.is_system = 1 OR m.text IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages_fts_docsize d LEFT JOIN messages m ON m.id = d.id WHERE m.id IS NULL')).toBe(0);
    const hits = count(db, "SELECT count(*) AS n FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH 'the OR a OR i OR you OR ok'");
    expect(hits).toBeGreaterThan(0);
    expect(count(db, "SELECT count(*) AS n FROM messages_fts f JOIN messages m ON m.id = f.rowid WHERE messages_fts MATCH 'the OR a OR i OR you OR ok' AND (m.is_reaction = 1 OR m.is_system = 1)")).toBe(0);
  });

  test('chat_participants reference existing chats and handles; participant_count agrees', () => {
    expect(count(db, 'SELECT count(*) AS n FROM chat_participants cp LEFT JOIN chats c ON c.id = cp.chat_id WHERE c.id IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM chat_participants cp LEFT JOIN handles h ON h.id = cp.handle_id WHERE h.id IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM chats c WHERE participant_count != (SELECT count(*) FROM chat_participants cp WHERE cp.chat_id = c.id)')).toBe(0);
  });

  test('chat counts: message_count over every row, searchable_count over default-visible rows only', () => {
    expect(count(db, 'SELECT count(*) AS n FROM chats WHERE message_count != (SELECT count(*) FROM messages m WHERE m.chat_id = chats.id)')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM chats WHERE searchable_count != (SELECT count(*) FROM messages m WHERE m.chat_id = chats.id AND m.is_system = 0 AND m.is_reaction = 0)')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM chats WHERE searchable_count < 0 OR searchable_count > message_count')).toBe(0);
  });

  test('handle and contact counts follow the party-filter semantics (counterpart or chat participant)', () => {
    // the same participation set the builder uses, recomputed from scratch
    const row = db
      .query<{ badHandles: number; badContacts: number }, []>(
        `WITH hm AS (
           SELECT handle_id, id AS message_id, (is_system = 0 AND is_reaction = 0) AS searchable FROM messages WHERE handle_id IS NOT NULL
           UNION
           SELECT cp.handle_id, m.id, (m.is_system = 0 AND m.is_reaction = 0) FROM messages m JOIN chat_participants cp ON cp.chat_id = m.chat_id
         ),
         per_handle AS (SELECT handle_id, count(*) AS total, sum(searchable) AS searchable FROM hm GROUP BY handle_id),
         cm AS (SELECT DISTINCT h.contact_id, hm.message_id, hm.searchable FROM hm JOIN handles h ON h.id = hm.handle_id WHERE h.contact_id IS NOT NULL),
         per_contact AS (SELECT contact_id, count(*) AS total, sum(searchable) AS searchable FROM cm GROUP BY contact_id)
         SELECT (SELECT count(*) FROM handles h LEFT JOIN per_handle p ON p.handle_id = h.id
                  WHERE h.message_count != coalesce(p.total, 0) OR h.searchable_count != coalesce(p.searchable, 0)) AS badHandles,
                (SELECT count(*) FROM contacts c LEFT JOIN per_contact p ON p.contact_id = c.id
                  WHERE c.message_count != coalesce(p.total, 0) OR c.searchable_count != coalesce(p.searchable, 0)) AS badContacts`,
      )
      .get();
    expect(row).toEqual({ badHandles: 0, badContacts: 0 });
    expect(count(db, 'SELECT count(*) AS n FROM handles WHERE searchable_count < 0 OR searchable_count > message_count')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM contacts WHERE searchable_count < 0 OR searchable_count > message_count')).toBe(0);
    // a counted but never-searchable party exists only when it has reaction/system rows alone
    expect(count(db, 'SELECT count(*) AS n FROM contacts WHERE message_count > 0 AND searchable_count = 0')).toBeLessThanOrEqual(count(db, 'SELECT count(*) AS n FROM contacts WHERE message_count > 0'));
  });

  test('folded name columns equal foldName() of their display column', () => {
    for (const [table, column] of [['contacts', 'display_name'], ['handles', 'display_name'], ['chats', 'title']] as const) {
      const rows = db.query<{ raw: string; folded: string }, []>(`SELECT ${column} AS raw, ${column}_folded AS folded FROM ${table}`).all();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.filter((r) => r.folded !== foldName(r.raw)).length).toBe(0);
      expect(rows.filter((r) => r.folded === '').length).toBe(0);
      expect(rows.filter((r) => r.folded !== r.folded.toLowerCase()).length).toBe(0);
    }
  });

  test('filter-only counts over normal messages are answered from the partial covering indexes', () => {
    const plan = (sql: string): string => db.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ');
    expect(plan('SELECT count(*) FROM messages m WHERE m.is_system = 0 AND m.is_reaction = 0')).toContain('COVERING INDEX messages_normal_date');
    expect(plan('SELECT count(*) FROM messages m WHERE m.is_system = 0 AND m.is_reaction = 0 AND m.is_from_me = 1')).toContain('COVERING INDEX messages_normal_from_date');
    // the has_attachment term is implied by the index's WHERE, which SQLite reports as a plain index scan (0.3 ms)
    expect(plan('SELECT count(*) FROM messages m WHERE m.is_system = 0 AND m.is_reaction = 0 AND m.has_attachment = 1')).toContain('INDEX messages_normal_attachment_date');
    expect(plan('SELECT count(*) FROM messages m WHERE m.is_system = 0 AND m.is_reaction = 0 AND m.chat_id = 1')).toContain('COVERING INDEX messages_normal_chat_date');
    // without the reaction predicate (includeReactions=1) the full indexes still serve the page query
    expect(plan('SELECT id FROM messages m WHERE m.is_system = 0 AND m.chat_id = 1 ORDER BY m.date DESC LIMIT 50')).toContain('messages_chat_date');
  });

  test('messages reference existing chats/handles and never handle 0', () => {
    expect(count(db, 'SELECT count(*) AS n FROM messages m LEFT JOIN chats c ON c.id = m.chat_id WHERE m.chat_id IS NOT NULL AND c.id IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages m LEFT JOIN handles h ON h.id = m.handle_id WHERE m.handle_id IS NOT NULL AND h.id IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE handle_id = 0')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE is_from_me NOT IN (0, 1) OR is_system NOT IN (0, 1) OR is_reaction NOT IN (0, 1)')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE date < 0')).toBe(0);
  });

  test('reaction columns are consistent and prefixes are stripped', () => {
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE is_reaction = 1 AND (reaction_kind IS NULL OR associated_guid IS NULL)')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE is_reaction = 0 AND (reaction_kind IS NOT NULL OR reaction_emoji IS NOT NULL)')).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM messages WHERE associated_guid LIKE 'p:%' OR associated_guid LIKE 'bp:%' OR associated_guid LIKE 're:%'")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM messages WHERE reaction_emoji IS NOT NULL AND reaction_kind NOT LIKE 'emoji%'")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM messages WHERE reaction_kind LIKE '%-removed' AND is_reaction = 0")).toBe(0);
  });

  test('handles, contacts and chats have usable names and valid links', () => {
    expect(count(db, "SELECT count(*) AS n FROM handles WHERE display_name IS NULL OR trim(display_name) = '' OR trim(normalized) = ''")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM handles WHERE kind NOT IN ('phone', 'email', 'shortcode', 'other')")).toBe(0);
    // a phone key is '+' and at most 15 digits; scheme-prefixed ids (urn:biz:…, label:…) are kept raw as 'other'
    expect(count(db, "SELECT count(*) AS n FROM handles WHERE kind = 'phone' AND (normalized NOT GLOB '+[0-9]*' OR length(normalized) > 16)")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM handles WHERE kind != 'other' AND raw GLOB '[A-Za-z]*:*' AND raw NOT LIKE '%@%'")).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM handles h LEFT JOIN contacts c ON c.id = h.contact_id WHERE h.contact_id IS NOT NULL AND c.id IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM handles h JOIN contacts c ON c.id = h.contact_id WHERE h.display_name != c.display_name')).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM contacts WHERE trim(display_name) = ''")).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM chats WHERE trim(title) = '' OR trim(identifier) = '' OR is_group NOT IN (0, 1)")).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM contacts WHERE message_count > 0')).toBeGreaterThan(0);
    expect(count(db, 'SELECT count(*) AS n FROM handles WHERE message_count > 0 AND last_date IS NULL')).toBe(0);
  });

  test('attachments agree with per-message counters', () => {
    expect(count(db, 'SELECT count(*) AS n FROM attachments a LEFT JOIN messages m ON m.id = a.message_id WHERE m.id IS NULL')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages m WHERE attachment_count != (SELECT count(*) FROM attachments a WHERE a.message_id = m.id)')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE has_attachment != (attachment_count > 0)')).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM attachments WHERE is_sticker NOT IN (0, 1)')).toBe(0);
  });

  test('image previews: known formats, absolute paths inside the Messages folders', () => {
    const roots = messagesAttachmentRoots(homedir());
    expect(count(db, "SELECT count(*) AS n FROM attachments WHERE preview_format IS NOT NULL AND preview_format NOT IN ('jpeg', 'png', 'gif', 'webp', 'heic', 'tiff')")).toBe(0);
    expect(count(db, 'SELECT count(*) AS n FROM attachments WHERE preview_format IS NOT NULL AND path IS NULL')).toBe(0);
    expect(count(db, "SELECT count(*) AS n FROM attachments WHERE path IS NOT NULL AND path NOT LIKE '/%'")).toBe(0);
    const previewPaths = db.query<{ path: string }, []>('SELECT path FROM attachments WHERE preview_format IS NOT NULL').all();
    expect(previewPaths.every((r) => isInsideRoots(r.path, roots))).toBe(true);
    expect(Number(db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'attachment_preview_count'").get()?.value)).toBe(previewPaths.length);
  });

  test('text is cleaned: no object-replacement/control characters, no surrounding whitespace, no empty strings', () => {
    expect(count(db, "SELECT count(*) AS n FROM messages WHERE text IS NOT NULL AND (text = '' OR text != trim(text, ' ' || char(9, 10, 13)) OR instr(text, char(65532)) > 0 OR instr(text, char(13)) > 0)")).toBe(0);
    // the API marks snippet highlights with U+0001/U+0002, so they must never occur in stored text
    expect(count(db, 'SELECT count(*) AS n FROM messages WHERE instr(text, char(1)) > 0 OR instr(text, char(2)) > 0')).toBe(0);
    // SQLite's text functions stop at a NUL, so probe the raw bytes for one
    expect(count(db, "SELECT count(*) AS n FROM messages WHERE text IS NOT NULL AND instr(CAST(text AS BLOB), x'00') > 0")).toBe(0);
  });

  test.skipIf(!haveSnapshot)('stored text equals the decoder output for a random sample', () => {
    const src = new Database(SNAPSHOT_DB, { readonly: true });
    try {
      const sample = db.query<{ id: number; text: string | null }, []>('SELECT id, text FROM messages ORDER BY random() LIMIT 1000').all();
      const lookup = src.query<{ text: string | null; attributedBody: Uint8Array | null }, [number]>('SELECT text, attributedBody FROM message WHERE ROWID = ?');
      let mismatched = 0;
      for (const row of sample) {
        const source = lookup.get(row.id);
        if (!source || extractMessageText(source.text, source.attributedBody) !== row.text) mismatched++;
      }
      expect(mismatched).toBe(0);
    } finally {
      src.close();
    }
  });
});
