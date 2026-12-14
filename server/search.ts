// Builds and runs the /api/search SQL from a ParsedQuery plus the request's structured filters.

import type { Database } from 'bun:sqlite';
import { SQLiteError } from 'bun:sqlite';
import type {
  AttachmentFilter,
  ChatKind,
  Direction,
  HasKind,
  ParsedQuery,
  PartyKey,
  SearchHit,
  SortMode,
} from '../shared/api-types.ts';
import { foldName } from '../shared/fold.ts';
import { digitsOnly } from '../shared/normalize.ts';
import { badRequest } from './http.ts';
import { MESSAGE_COLUMNS, escapeLike, loadAttachments, toMessageView } from './messages.ts';
import type { Binding, MessageRow } from './messages.ts';

export interface SearchRequest {
  parsed: ParsedQuery;
  /** OR-ed party keys; semantics = "with" */
  party: PartyKey[];
  chat?: number;
  from: Direction;
  /** unix seconds, inclusive */
  after?: number;
  /** unix seconds, exclusive */
  before?: number;
  kind: ChatKind;
  attachments: AttachmentFilter;
  service?: string;
  includeReactions: boolean;
  sort: SortMode;
  limit: number;
  offset: number;
}

export interface SearchResult {
  total: number;
  results: SearchHit[];
  /** the sort actually applied (relevance falls back to newest without FTS text) */
  sort: SortMode;
}

interface HitRow extends MessageRow {
  chat_title: string | null;
  chat_is_group: number | null;
}

const FTS_JOIN = 'JOIN messages_fts f ON f.rowid = m.id AND messages_fts MATCH ?';

/** The WHERE clause of a request with no filters at all (see buildQuery's joiner). */
const DEFAULT_WHERE = 'm.is_system = 0\n  AND m.is_reaction = 0';

/**
 * Fetch snippets after pagination. SQLite can evaluate result expressions for all candidate rows
 * before sorting, so an inline snippet() would process every match.
 *
 * The unary + on rowid keeps SQLite from pushing a rowid-equality constraint into FTS5.
 * MATCH expands a prefix once, then the IN filter selects this page. The query-plan test
 * checks that SQLite does not repeat the expansion for each result.
 */
export const SNIPPETS_SQL = `
  SELECT rowid AS id, snippet(messages_fts, 0, char(1), char(2), '…', 64) AS snippet
  FROM messages_fts
  WHERE messages_fts MATCH ? AND +rowid IN (SELECT value FROM json_each(?))`;

/** Match predicate for one handle alias against a json_each row `j` of {name, handle} LIKE patterns. */
function handleMatch(alias: string): string {
  return `(${alias}.display_name_folded LIKE json_extract(j.value, '$.name') ESCAPE '\\'
    OR ${alias}.normalized LIKE json_extract(j.value, '$.handle') ESCAPE '\\'
    OR ${alias}.raw LIKE json_extract(j.value, '$.handle') ESCAPE '\\')`;
}

/**
 * `from:`/`with:` values become a folded name substring pattern (compared against the `*_folded` columns,
 * so `jose` matches `José`) plus, when they look like a phone/email, a handle pattern.
 */
export function namePatterns(values: string[]): string {
  return JSON.stringify(
    values.map((value) => {
      const trimmed = value.trim();
      let handle: string | null = null;
      if (trimmed.includes('@')) handle = `%${escapeLike(trimmed.toLowerCase())}%`;
      else if (/^\+?[\d\s().-]+$/.test(trimmed) && digitsOnly(trimmed).length >= 3) handle = `%${digitsOnly(trimmed)}%`;
      return { name: `%${escapeLike(foldName(trimmed))}%`, handle };
    }),
  );
}

const IMAGE_UTIS = ['public.jpeg', 'public.png', 'public.heic', 'public.heif', 'public.gif', 'public.tiff', 'com.compuserve.gif', 'public.image'];
const VIDEO_UTIS = ['public.mpeg-4', 'com.apple.quicktime-movie', 'public.movie', 'public.video', 'public.avi', 'public.3gpp', 'com.apple.m4v-video'];
const AUDIO_UTIS = ['public.audio', 'public.mp3', 'com.apple.m4a-audio', 'com.apple.coreaudio-format', 'public.aiff-audio', 'org.3gpp.adaptive-multi-rate-audio', 'public.mpeg-4-audio'];

function utiList(list: string[]): string {
  return list.map((u) => `'${u}'`).join(', ');
}

/** Ids of messages with at least one attachment satisfying `predicate` (over the alias `a`). */
function attachmentIds(predicate: string): string {
  return `SELECT a.message_id FROM attachments a WHERE ${predicate}`;
}

const IMAGE_PRED = `(a.mime_type LIKE 'image/%' OR a.uti IN (${utiList(IMAGE_UTIS)}) OR a.uti LIKE '%image%')`;
const VIDEO_PRED = `(a.mime_type LIKE 'video/%' OR a.uti IN (${utiList(VIDEO_UTIS)}) OR a.uti LIKE '%movie%' OR a.uti LIKE '%video%')`;
const AUDIO_PRED = `(a.mime_type LIKE 'audio/%' OR a.uti IN (${utiList(AUDIO_UTIS)}) OR a.uti LIKE '%audio%')`;

/**
 * Each attachment-type filter scans attachments once and looks up messages by rowid.
 * The builder derives has_attachment from the same rows. Audio messages can also carry
 * is_audio = 1 without an attachment, so the audio filter checks both sources.
 */
function hasClause(kind: HasKind): string {
  switch (kind) {
    case 'attachment':
      return 'm.has_attachment = 1';
    case 'link':
      return "m.text LIKE '%http%'";
    case 'image':
      return `m.id IN (${attachmentIds(IMAGE_PRED)})`;
    case 'video':
      return `m.id IN (${attachmentIds(VIDEO_PRED)})`;
    case 'audio':
      return `m.id IN (SELECT id FROM messages WHERE is_audio = 1 UNION ${attachmentIds(AUDIO_PRED)})`;
  }
}

function parsePartyKeys(keys: PartyKey[]): { contactIds: number[]; handleIds: number[] } {
  const contactIds: number[] = [];
  const handleIds: number[] = [];
  for (const key of keys) {
    const id = Number(key.slice(2));
    if (key.startsWith('c:')) contactIds.push(id);
    else handleIds.push(id);
  }
  return { contactIds, handleIds };
}

function fallbackSnippet(text: string | null): string {
  if (!text) return '';
  if (text.length <= 300) return text;
  let cut = text.slice(0, 300);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // do not split a surrogate pair
  return `${cut}…`;
}

/** One side of the party ("with") predicate, with its own bound params. */
interface Predicate {
  sql: string;
  params: Binding[];
}

interface BuiltQuery {
  /** `FROM messages m` plus the FTS join, plus only the LEFT JOINs the WHERE clause references */
  from: string;
  /** every filter except the party predicate */
  where: string;
  /** params for the FROM clause (FTS MATCH) */
  fromParams: Binding[];
  /** params for `where`, in order */
  whereParams: Binding[];
  /**
   * The party filter, split into its two sides so runSearch can either OR them in one statement or run
   * them as two index-friendly scans: `chat` = messages in a chat the party participates in, `handle` =
   * messages whose counterpart is one of the party's handles (covers orphans).
   */
  party: { chat: Predicate; handle: Predicate } | null;
}

function buildQuery(req: SearchRequest): BuiltQuery {
  const { parsed } = req;
  const f = parsed.filters;
  const fromParams: Binding[] = [];
  const where: string[] = ['m.is_system = 0'];
  const params: Binding[] = [];

  let base = 'FROM messages m';
  if (parsed.ftsMatch) {
    base += ` ${FTS_JOIN}`;
    fromParams.push(parsed.ftsMatch);
  }
  const chatsJoin = ' LEFT JOIN chats c ON c.id = m.chat_id';
  const handlesJoin = ' LEFT JOIN handles h ON h.id = m.handle_id';

  if (!req.includeReactions) where.push('m.is_reaction = 0');
  if (parsed.excludeMatch) {
    where.push('m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)');
    params.push(parsed.excludeMatch);
  }

  const directions = new Set<Direction>();
  if (req.from !== 'any') directions.add(req.from);
  if (f.from) directions.add(f.from);
  for (const dir of directions) where.push(`m.is_from_me = ${dir === 'me' ? 1 : 0}`);

  const after = maxDefined(req.after, f.after);
  const before = minDefined(req.before, f.before);
  if (after !== undefined) {
    where.push('m.date >= ?');
    params.push(after);
  }
  if (before !== undefined) {
    where.push('m.date < ? AND m.date > 0'); // date = 0 means unknown; never inside a date range
    params.push(before);
  }

  const kinds = new Set<ChatKind>();
  if (req.kind !== 'any') kinds.add(req.kind);
  if (f.kind) kinds.add(f.kind);
  for (const kind of kinds) where.push(kind === 'group' ? 'c.is_group = 1' : '(c.is_group = 0 OR m.chat_id IS NULL)');

  if (req.attachments === 'yes') where.push('m.has_attachment = 1');
  if (req.attachments === 'no') where.push('m.has_attachment = 0');
  for (const has of f.has ?? []) where.push(hasClause(has));

  if (req.service) {
    where.push('LOWER(m.service) = ?');
    params.push(req.service.toLowerCase());
  }
  if (f.service && f.service.length > 0) {
    where.push('LOWER(m.service) IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(f.service.map((s) => s.toLowerCase())));
  }

  if (req.chat !== undefined) {
    where.push('m.chat_id = ?');
    params.push(req.chat);
  }

  // A message has one sender, so several from:<name> values mean "any of them".
  if (f.fromName && f.fromName.length > 0) {
    where.push(
      `m.is_from_me = 0 AND m.handle_id IN (SELECT h2.id FROM handles h2 CROSS JOIN json_each(?) j WHERE ${handleMatch('h2')})`,
    );
    params.push(namePatterns(f.fromName));
  }

  // One predicate per with:/contact: value so repeated clauses intersect (the conversation must include
  // every named person); each value's own name/handle patterns still OR.
  for (const name of f.withName ?? []) {
    const patterns = namePatterns([name]);
    where.push(
      `(m.chat_id IN (SELECT cp.chat_id FROM chat_participants cp JOIN handles h2 ON h2.id = cp.handle_id CROSS JOIN json_each(?) j WHERE ${handleMatch('h2')})
        OR m.handle_id IN (SELECT h2.id FROM handles h2 CROSS JOIN json_each(?) j WHERE ${handleMatch('h2')}))`,
    );
    params.push(patterns, patterns);
  }

  // Each in:<title> clause must match. Scan the chat titles once per clause. Messages
  // without a chat match through the other participant's display name.
  for (const title of f.inChat ?? []) {
    const pattern = `%${escapeLike(foldName(title))}%`;
    where.push(
      `(m.chat_id IN (SELECT x.id FROM chats x WHERE x.title_folded LIKE ? ESCAPE '\\')
        OR (m.chat_id IS NULL AND m.handle_id IN (SELECT x.id FROM handles x WHERE x.display_name_folded LIKE ? ESCAPE '\\')))`,
    );
    params.push(pattern, pattern);
  }

  let party: BuiltQuery['party'] = null;
  if (req.party.length > 0) {
    const { contactIds, handleIds } = parsePartyKeys(req.party);
    const partyHandles =
      '(SELECT id FROM handles WHERE contact_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)))';
    const c = JSON.stringify(contactIds);
    const hIds = JSON.stringify(handleIds);
    party = {
      chat: { sql: `m.chat_id IN (SELECT chat_id FROM chat_participants WHERE handle_id IN ${partyHandles})`, params: [c, hIds] },
      handle: { sql: `m.handle_id IN ${partyHandles}`, params: [c, hIds] },
    };
  }

  const whereSql = where.join('\n  AND ');
  // Only `kind` references the joined tables; everything else is answerable from messages alone, and
  // leaving the joins out keeps COUNT(*) and the id-only page scan cheap.
  const needsChats = /\bc\./.test(whereSql);
  const needsHandles = /\bh\./.test(whereSql);
  return {
    from: base + (needsChats ? chatsJoin : '') + (needsHandles ? handlesJoin : ''),
    where: whereSql,
    fromParams,
    whereParams: params,
    party,
  };
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

/**
 * `rankColumn` is `f.rank` inside the FTS query and `p.rank` once the page has been materialised. Every
 * order ends in the id so offset paging is deterministic (never duplicates or skips a row on a date tie).
 */
function orderBy(sort: SortMode, rankColumn: string): string {
  switch (sort) {
    case 'relevance':
      return `${rankColumn}, m.date DESC, m.id DESC`;
    case 'newest':
      return 'm.date DESC, m.id DESC';
    case 'oldest':
      return 'm.date ASC, m.id ASC';
  }
}

/** Maps SQLite errors raised by an FTS5 MATCH into a 400; anything else is rethrown (→ 500). */
function translateSqliteError(err: unknown): never {
  if (err instanceof SQLiteError && /fts5|unterminated string|syntax error/i.test(err.message)) {
    throw badRequest('Could not parse query', err.message);
  }
  throw err;
}

const COUNT_CACHE_MAX = 256;
const countCache = new WeakMap<Database, Map<string, number>>();

/**
 * Exact COUNT(*) for (sql, params), memoised per handle with a small LRU: the index is read-only and
 * build-index replaces the file by rename, so an open handle never sees new content (a new index needs a
 * restart). The client re-requests the same count with every "Load more" page.
 */
function cachedCount(db: Database, sql: string, params: Binding[]): number {
  let cache = countCache.get(db);
  if (!cache) countCache.set(db, (cache = new Map()));
  const key = `${sql}\u0000${JSON.stringify(params)}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key); // LRU touch
    cache.set(key, hit);
    return hit;
  }
  const n = db.query<{ total: number }, Binding[]>(sql).get(...params)?.total ?? 0;
  if (cache.size >= COUNT_CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, n);
  return n;
}

/** A statement plus its bound params. */
interface Statement {
  sql: string;
  params: Binding[];
}

/**
 * The COUNT statement and the inner id/date/rank select for the page. Three shapes:
 *  - Party filter without FTS text, sorted by date. Limit the ordered chat and handle scans
 *    separately before merging them. A single OR can force SQLite to fetch and sort the full
 *    result set for every page. Count the chat matches plus any additional handle matches.
 *  - party filter with FTS text: the MATCH drives the plan anyway, so the party predicate is a plain OR
 *    (splitting would run the MATCH twice).
 *  - no party filter: one statement over `where`.
 */
function planStatements(built: BuiltQuery, sort: SortMode, hasFts: boolean, limit: number, offset: number): { count: Statement; page: Statement } {
  const pageColumns = `m.id AS id, m.date AS date${hasFts ? ', f.rank AS rank' : ''}`;
  const { party } = built;

  if (party && !hasFts) {
    const order = sort === 'oldest' ? 'ASC' : 'DESC';
    const side = (p: Predicate): Statement => ({
      sql: `SELECT id, date FROM (SELECT ${pageColumns} ${built.from} WHERE ${built.where} AND ${p.sql} ORDER BY m.date ${order}, m.id ${order} LIMIT ?)`,
      params: [...built.whereParams, ...p.params, limit + offset],
    });
    const chatSide = side(party.chat);
    const handleSide = side(party.handle);
    return {
      count: {
        sql: `SELECT (SELECT COUNT(*) ${built.from} WHERE ${built.where} AND ${party.chat.sql})
  + (SELECT COUNT(*) ${built.from} WHERE ${built.where} AND ${party.handle.sql} AND (m.chat_id IS NULL OR NOT ${party.chat.sql})) AS total`,
        params: [...built.whereParams, ...party.chat.params, ...built.whereParams, ...party.handle.params, ...party.chat.params],
      },
      page: {
        sql: `SELECT id, date FROM (\n  ${chatSide.sql}\n  UNION\n  ${handleSide.sql}\n) ORDER BY date ${order}, id ${order} LIMIT ? OFFSET ?`,
        params: [...chatSide.params, ...handleSide.params, limit, offset],
      },
    };
  }

  let where = built.where;
  const whereParams = [...built.whereParams];
  if (party) {
    where += `\n  AND (${party.chat.sql} OR ${party.handle.sql})`;
    whereParams.push(...party.chat.params, ...party.handle.params);
  }
  const params = [...built.fromParams, ...whereParams];
  // FTS5 contains only normal messages. When text is the only filter, counting matches
  // directly in the index avoids joining each candidate back to the messages table.
  const count: Statement =
    hasFts && where === DEFAULT_WHERE
      ? { sql: 'SELECT COUNT(*) AS total FROM messages_fts WHERE messages_fts MATCH ?', params: [...built.fromParams] }
      : { sql: `SELECT COUNT(*) AS total ${built.from}\nWHERE ${where}`, params };
  return {
    count,
    page: {
      sql: `SELECT ${pageColumns}\n  ${built.from}\n  WHERE ${where}\n  ORDER BY ${orderBy(sort, 'f.rank')}\n  LIMIT ? OFFSET ?`,
      params: [...params, limit, offset],
    },
  };
}

export function runSearch(db: Database, req: SearchRequest): SearchResult {
  const hasFts = req.parsed.ftsMatch !== null;
  const sort: SortMode = req.sort === 'relevance' && !hasFts ? 'newest' : req.sort;
  const built = buildQuery(req);
  const plan = planStatements(built, sort, hasFts, req.limit, req.offset);

  // Phase 1 (inner): pick the page's ids with the sort + LIMIT over the narrow scan.
  // Phase 2 (outer): join chats/handles for just those rows. The LIMIT keeps SQLite from flattening it.
  const pageSql = `SELECT ${MESSAGE_COLUMNS}, c.title AS chat_title, c.is_group AS chat_is_group
FROM (
${plan.page.sql}
) p
JOIN messages m ON m.id = p.id
LEFT JOIN chats c ON c.id = m.chat_id
LEFT JOIN handles h ON h.id = m.handle_id
ORDER BY ${orderBy(sort, 'p.rank')}`;

  let total: number;
  let rows: HitRow[];
  const snippets = new Map<number, string>();
  try {
    total = cachedCount(db, plan.count.sql, plan.count.params);
    rows = db.query<HitRow, Binding[]>(pageSql).all(...plan.page.params);
    if (req.parsed.ftsMatch !== null && rows.length > 0) {
      const ids = JSON.stringify(rows.map((r) => r.id));
      for (const s of db.query<{ id: number; snippet: string }, [string, string]>(SNIPPETS_SQL).all(req.parsed.ftsMatch, ids)) {
        snippets.set(s.id, s.snippet);
      }
    }
  } catch (err) {
    translateSqliteError(err);
  }

  const attachments = loadAttachments(
    db,
    rows.map((r) => r.id),
  );
  const results: SearchHit[] = rows.map((row) => ({
    ...toMessageView(row, attachments.get(row.id) ?? []),
    chat: {
      id: row.chat_id,
      title: row.chat_title ?? row.sender_name ?? 'Unknown',
      isGroup: row.chat_is_group === 1,
    },
    snippet: snippets.get(row.id) ?? fallbackSnippet(row.text),
  }));
  return { total, results, sort };
}
