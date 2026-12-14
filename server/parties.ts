// Health, stats, and the parties / chats autocompletes. A "party" is c:<contact_id> or h:<handle_id>.

import type { Database } from 'bun:sqlite';
import type { ChatSummary, HealthResponse, PartyKey, PartySummary, StatsResponse } from '../shared/api-types.ts';
import { foldName } from '../shared/fold.ts';
import { digitsOnly, formatHandle } from '../shared/normalize.ts';
import type { HandleKind } from '../shared/normalize.ts';
import { readMeta } from './db.ts';
import { escapeLike } from './messages.ts';
import type { Binding } from './messages.ts';

// Counts exposed as `messageCount` are `searchable_count`: messages /api/search returns by default
// (no system rows, no reactions), so the picker's numbers match what a filter on that party finds.
interface ContactRow {
  id: number;
  display_name: string;
  searchable_count: number;
  last_date: number | null;
}

interface HandleRow {
  id: number;
  contact_id: number | null;
  normalized: string;
  kind: string;
  display_name: string;
  searchable_count: number;
  last_date: number | null;
}

const CONTACT_COLUMNS = 'c.id, c.display_name, c.searchable_count, c.last_date';
const HANDLE_COLUMNS = 'h.id, h.contact_id, h.normalized, h.kind, h.display_name, h.searchable_count, h.last_date';

function asKind(kind: string): HandleKind {
  return kind === 'phone' || kind === 'email' || kind === 'shortcode' ? kind : 'other';
}

/** Formatted handles per contact id, one statement for the whole batch. */
function handlesByContact(db: Database, contactIds: number[]): Map<number, string[]> {
  const map = new Map<number, string[]>();
  if (contactIds.length === 0) return map;
  const rows = db
    .query<{ contact_id: number; normalized: string; kind: string }, [string]>(
      `SELECT contact_id, normalized, kind FROM handles
       WHERE contact_id IN (SELECT value FROM json_each(?))
       ORDER BY searchable_count DESC, id`,
    )
    .all(JSON.stringify(contactIds));
  for (const row of rows) {
    const list = map.get(row.contact_id) ?? [];
    const formatted = formatHandle(row.normalized, asKind(row.kind));
    if (!list.includes(formatted)) list.push(formatted);
    map.set(row.contact_id, list);
  }
  return map;
}

function contactParties(db: Database, rows: ContactRow[]): PartySummary[] {
  const handles = handlesByContact(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((row) => ({
    key: `c:${row.id}`,
    name: row.display_name,
    type: 'contact',
    handles: handles.get(row.id) ?? [],
    messageCount: row.searchable_count,
    lastDate: row.last_date,
  }));
}

function handleParty(row: HandleRow): PartySummary {
  return {
    key: `h:${row.id}`,
    name: row.display_name,
    type: 'handle',
    handles: [formatHandle(row.normalized, asKind(row.kind))],
    messageCount: row.searchable_count,
    lastDate: row.last_date,
  };
}

function byCountDesc(a: PartySummary, b: PartySummary): number {
  return b.messageCount - a.messageCount || a.name.localeCompare(b.name);
}

const MAX_QUERY_WORDS = 5;

/**
 * Autocomplete: contacts by name-word prefix (or phone digits), plus unmatched handles by name/number.
 * Names are compared folded (NFKD, no diacritics, lower-case; see shared/fold.ts) against the `*_folded`
 * columns, so `jose` finds `José`. Every ORDER BY ends in the id so the ranking is deterministic.
 */
export function listParties(db: Database, q: string, limit: number): PartySummary[] {
  const words = foldName(q).split(' ').filter(Boolean).slice(0, MAX_QUERY_WORDS);
  const digits = digitsOnly(q);

  const contactWhere: string[] = ['c.searchable_count > 0'];
  const contactParams: Binding[] = [];
  if (words.length > 0) {
    const nameClauses = words.map(() => `(c.display_name_folded LIKE ? ESCAPE '\\' OR c.display_name_folded LIKE ? ESCAPE '\\')`);
    for (const w of words) contactParams.push(`${escapeLike(w)}%`, `% ${escapeLike(w)}%`);
    let clause = `(${nameClauses.join(' AND ')})`;
    if (digits.length >= 3) {
      clause = `(${clause} OR c.id IN (SELECT contact_id FROM handles WHERE contact_id IS NOT NULL AND normalized LIKE ?))`;
      contactParams.push(`%${digits}%`);
    }
    contactWhere.push(clause);
  }
  const contacts = db
    .query<ContactRow, Binding[]>(
      `SELECT ${CONTACT_COLUMNS} FROM contacts c
       WHERE ${contactWhere.join(' AND ')}
       ORDER BY c.searchable_count DESC, c.display_name, c.id LIMIT ?`,
    )
    .all(...contactParams, limit);

  const handleWhere: string[] = ['h.contact_id IS NULL', 'h.searchable_count > 0'];
  const handleParams: Binding[] = [];
  const folded = foldName(q);
  if (folded !== '') {
    const pattern = `%${escapeLike(folded)}%`;
    let clause = `(h.display_name_folded LIKE ? ESCAPE '\\' OR h.normalized LIKE ? ESCAPE '\\' OR h.raw LIKE ? ESCAPE '\\')`;
    handleParams.push(pattern, pattern, pattern);
    if (digits.length >= 3) {
      clause = `(${clause} OR h.normalized LIKE ?)`;
      handleParams.push(`%${digits}%`);
    }
    handleWhere.push(clause);
  }
  const handles = db
    .query<HandleRow, Binding[]>(
      `SELECT ${HANDLE_COLUMNS} FROM handles h
       WHERE ${handleWhere.join(' AND ')}
       ORDER BY h.searchable_count DESC, h.display_name, h.id LIMIT ?`,
    )
    .all(...handleParams, limit);

  return [...contactParties(db, contacts), ...handles.map(handleParty)].sort(byCountDesc).slice(0, limit);
}

/** PartySummary for each handle id (participants of a chat), de-duplicated by party key. */
export function partiesForHandles(db: Database, handleIds: number[]): PartySummary[] {
  if (handleIds.length === 0) return [];
  const rows = db
    .query<HandleRow, [string]>(
      `SELECT ${HANDLE_COLUMNS} FROM handles h
       WHERE h.id IN (SELECT value FROM json_each(?)) ORDER BY h.searchable_count DESC, h.id`,
    )
    .all(JSON.stringify(handleIds));
  const contactIds = Array.from(new Set(rows.flatMap((r) => (r.contact_id === null ? [] : [r.contact_id]))));
  const contacts = contactIds.length
    ? db
        .query<ContactRow, [string]>(
          `SELECT ${CONTACT_COLUMNS} FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(contactIds))
    : [];
  const contactById = new Map(contactParties(db, contacts).map((p) => [p.key, p]));
  const out: PartySummary[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const party = row.contact_id !== null ? contactById.get(`c:${row.contact_id}`) : undefined;
    const summary = party ?? handleParty(row);
    if (seen.has(summary.key)) continue;
    seen.add(summary.key);
    out.push(summary);
  }
  return out;
}

/**
 * PartySummary for explicit party keys (chips the web app restores from a URL), in request order, de-duplicated;
 * keys that match nothing are skipped so the client can keep its generic fallback label.
 */
export function partiesForKeys(db: Database, keys: PartyKey[]): PartySummary[] {
  const contactIds: number[] = [];
  const handleIds: number[] = [];
  for (const key of keys) {
    const id = Number(key.slice(2));
    if (key.startsWith('c:')) contactIds.push(id);
    else handleIds.push(id);
  }
  const byKey = new Map<string, PartySummary>();
  if (contactIds.length) {
    const rows = db
      .query<ContactRow, [string]>(
        `SELECT ${CONTACT_COLUMNS} FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(contactIds));
    for (const party of contactParties(db, rows)) byKey.set(party.key, party);
  }
  if (handleIds.length) {
    const rows = db
      .query<HandleRow, [string]>(
        `SELECT ${HANDLE_COLUMNS} FROM handles h
         WHERE h.id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(handleIds));
    for (const row of rows) byKey.set(`h:${row.id}`, handleParty(row));
  }
  const out: PartySummary[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const party = byKey.get(key);
    if (!party || seen.has(key)) continue;
    seen.add(key);
    out.push(party);
  }
  return out;
}

interface ChatRow {
  id: number;
  title: string;
  is_group: number;
  participant_count: number;
  searchable_count: number;
  last_date: number | null;
  service: string | null;
}

const CHAT_COLUMNS = 'id, title, is_group, participant_count, searchable_count, last_date, service';

function toChatSummary(row: ChatRow): ChatSummary {
  return {
    id: row.id,
    title: row.title,
    isGroup: row.is_group === 1,
    participantCount: row.participant_count,
    messageCount: row.searchable_count,
    lastDate: row.last_date,
    service: row.service,
  };
}

/**
 * Autocomplete over chat titles (folded, so `jose` finds `José`); groups first, then by message count.
 * The identifier is matched only for direct chats, whose identifier is the counterpart's phone/email: group
 * identifiers are auto-generated `chat123…` strings, which would otherwise flood any query containing
 * `c`/`ch`/`cha`/`chat` or a few digits with hundreds of unrelated groups.
 */
export function listChats(db: Database, q: string, limit: number): ChatSummary[] {
  const where: string[] = ['searchable_count > 0'];
  const params: Binding[] = [];
  const folded = foldName(q);
  if (folded !== '') {
    where.push(`(title_folded LIKE ? ESCAPE '\\' OR (identifier NOT LIKE 'chat%' AND identifier LIKE ? ESCAPE '\\'))`);
    const pattern = `%${escapeLike(folded)}%`;
    params.push(pattern, pattern);
  }
  const rows = db
    .query<ChatRow, Binding[]>(
      `SELECT ${CHAT_COLUMNS} FROM chats
       WHERE ${where.join(' AND ')}
       ORDER BY is_group DESC, searchable_count DESC, id LIMIT ?`,
    )
    .all(...params, limit);
  return rows.map(toChatSummary);
}

export function getChat(db: Database, id: number): ChatSummary | null {
  const row = db.query<ChatRow, [number]>(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ?`).get(id);
  return row ? toChatSummary(row) : null;
}

function metaInt(meta: Map<string, string>, key: string): number | null {
  const raw = meta.get(key);
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function getHealth(db: Database): HealthResponse {
  const meta = readMeta(db);
  const messageCount =
    metaInt(meta, 'message_count') ?? db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM messages').get()?.n ?? 0;
  return {
    ok: true,
    messageCount,
    builtAt: meta.get('built_at') ?? null,
    minDate: metaInt(meta, 'min_date'),
    maxDate: metaInt(meta, 'max_date'),
    schemaVersion: meta.get('schema_version') ?? null,
  };
}

const statsCache = new WeakMap<Database, StatsResponse>();

/** Computed once per database handle; the index is read-only so it never goes stale within a process. */
export function getStats(db: Database): StatsResponse {
  const cached = statsCache.get(db);
  if (cached) return cached;

  const totalMessages =
    db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM messages WHERE is_system = 0 AND is_reaction = 0').get()?.n ?? 0;
  const totalChats = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM chats WHERE searchable_count > 0').get()?.n ?? 0;
  const totalParties =
    db
      .query<{ n: number }, []>(
        `SELECT (SELECT COUNT(*) FROM contacts WHERE searchable_count > 0)
              + (SELECT COUNT(*) FROM handles WHERE contact_id IS NULL AND searchable_count > 0) AS n`,
      )
      .get()?.n ?? 0;
  const span = db
    .query<{ min_date: number | null; max_date: number | null }, []>(
      'SELECT MIN(date) AS min_date, MAX(date) AS max_date FROM messages WHERE date > 0',
    )
    .get();
  // Years are bucketed in the server's local zone: this app only ever runs on the owner's own Mac.
  const perYear = db
    .query<{ year: number; sent: number; received: number }, []>(
      `SELECT CAST(strftime('%Y', date, 'unixepoch', 'localtime') AS INTEGER) AS year,
              SUM(is_from_me) AS sent, SUM(1 - is_from_me) AS received
       FROM messages WHERE date > 0 AND is_system = 0 AND is_reaction = 0
       GROUP BY year ORDER BY year`,
    )
    .all();

  const stats: StatsResponse = {
    totalMessages,
    totalChats,
    totalParties,
    minDate: span?.min_date ?? null,
    maxDate: span?.max_date ?? null,
    perYear,
    topParties: listParties(db, '', 15),
  };
  statsCache.set(db, stats);
  return stats;
}
