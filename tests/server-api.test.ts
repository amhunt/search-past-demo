// End-to-end API tests against a synthetic search.db built at test time (see fixtures/make-fixture-db.ts).
// Nothing here touches real data.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HttpError } from '../server/http.ts';
import { startServer } from '../server/index.ts';
import type { RunningServer } from '../server/index.ts';
import { parseQuery } from '../server/query-parser.ts';
import { SNIPPETS_SQL, runSearch } from '../server/search.ts';
import type { SearchRequest } from '../server/search.ts';
import type {
  ApiError,
  ChatSummary,
  ChatsResponse,
  ContextResponse,
  HealthResponse,
  MessagesPage,
  PartiesResponse,
  SearchResponse,
  StatsResponse,
} from '../shared/api-types.ts';
import {
  CHATS,
  FIXTURE_SCHEMA_VERSION,
  JPEG_1X1,
  MESSAGES,
  PNG_1X1,
  at,
  buildFixtureDb,
  guidOf,
  idsWithToken,
  searchableMessages,
} from './fixtures/make-fixture-db.ts';
import type { FixtureMessage } from './fixtures/make-fixture-db.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');
const UTC = (iso: string): number => Math.floor(Date.parse(iso) / 1000);
const SECRET_MARKER = 'FIXTURE-SECRET-DO-NOT-SERVE';

let tmp: string;
let dbPath: string;
let distDir: string;
/** stands in for ~/Library/Messages/Attachments */
let attachmentsDir: string;
let previewCacheDir: string;
let running: RunningServer;
let base: string;

beforeAll(() => {
  // SEARCH_PAST_TEST_TMP lets a harness point this at its own scratch directory.
  tmp = mkdtempSync(join(process.env.SEARCH_PAST_TEST_TMP ?? tmpdir(), 'search-past-test-'));
  dbPath = join(tmp, 'fixture-search.db');
  attachmentsDir = join(tmp, 'Attachments');
  previewCacheDir = join(tmp, 'preview-cache');
  buildFixtureDb(dbPath, { attachmentsDir });

  distDir = join(tmp, 'dist');
  mkdirSync(join(distDir, 'assets'), { recursive: true });
  writeFileSync(join(distDir, 'index.html'), '<!doctype html><title>fixture app</title><div id="root"></div>');
  writeFileSync(join(distDir, 'assets', 'app-abc123.js'), 'console.log("fixture asset")');
  writeFileSync(join(tmp, 'secret.txt'), SECRET_MARKER);

  running = startServer({
    port: 0,
    dbPath,
    distDir,
    log: () => {},
    quiet: true,
    attachmentPreviews: { roots: [attachmentsDir], cacheDir: previewCacheDir },
  });
  base = running.url;
});

afterAll(() => {
  running?.stop();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

async function get<T>(path: string): Promise<{ status: number; body: T; headers: Headers }> {
  const res = await fetch(base + path);
  const contentType = res.headers.get('content-type') ?? '';
  const body = (contentType.includes('application/json') ? await res.json() : await res.text()) as T;
  return { status: res.status, body, headers: res.headers };
}

async function search(params: Record<string, string>): Promise<SearchResponse> {
  const qs = new URLSearchParams(params).toString();
  const { status, body } = await get<SearchResponse | ApiError>(`/api/search?${qs}`);
  if (status !== 200) throw new Error(`search ${qs} → ${status} ${JSON.stringify(body)}`);
  return body as SearchResponse;
}

const ids = (res: SearchResponse): number[] => res.results.map((r) => r.id).sort((a, b) => a - b);
const idsOf = (msgs: FixtureMessage[]): number[] => msgs.map((m) => m.id).sort((a, b) => a - b);
const searchable = searchableMessages();
const coffeeIds = idsWithToken('coffee');

/** Searchable messages attributed to a party: in a chat they participate in, or (orphans) by their handle. */
function partyMessages(handleIds: number[]): FixtureMessage[] {
  const chatIds: number[] = CHATS.filter((c) => c.participants.some((h) => handleIds.includes(h))).map((c) => c.id);
  return searchable.filter((m) => (m.chat !== null && chatIds.includes(m.chat)) || (m.handle !== null && handleIds.includes(m.handle)));
}
const chatMessages = (chatId: number): FixtureMessage[] => searchable.filter((m) => m.chat === chatId);

interface RawOptions {
  port?: number;
  /** Host header value; null sends no Host header at all */
  host?: string | null;
  version?: '1.0' | '1.1';
}

/** Sends a raw request line so the path (and Host) reach the server without client-side normalisation. */
function rawRequest(path: string, opts: RawOptions = {}): Promise<{ statusLine: string; body: string }> {
  const hostLine = opts.host === null ? '' : `Host: ${opts.host ?? '127.0.0.1'}\r\n`;
  return new Promise((resolvePromise, reject) => {
    let buffer = '';
    Bun.connect({
      hostname: '127.0.0.1',
      port: opts.port ?? running.port,
      socket: {
        open(socket) {
          socket.write(`GET ${path} HTTP/${opts.version ?? '1.1'}\r\n${hostLine}Connection: close\r\n\r\n`);
        },
        data(_socket, chunk) {
          buffer += chunk.toString();
        },
        close() {
          const [head = '', ...rest] = buffer.split('\r\n\r\n');
          resolvePromise({ statusLine: head.split('\r\n')[0] ?? '', body: rest.join('\r\n\r\n') });
        },
        error(_socket, err) {
          reject(err);
        },
      },
    }).catch(reject);
  });
}

describe('health & stats', () => {
  test('GET /api/health', async () => {
    const { status, body } = await get<HealthResponse>('/api/health');
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.messageCount).toBe(MESSAGES.length);
    expect(body.schemaVersion).toBe(FIXTURE_SCHEMA_VERSION);
    expect(body.builtAt).toBe('2024-10-12T12:00:00.000Z');
    expect(body.minDate).toBe(at('2023-06-15T12:00:00Z'));
    expect(body.maxDate).toBe(at('2024-10-12T10:01:00Z'));
  });

  test('GET /api/stats', async () => {
    const { status, body } = await get<StatsResponse>('/api/stats');
    expect(status).toBe(200);
    expect(body.totalMessages).toBe(searchable.length);
    expect(body.totalChats).toBe(7);
    expect(body.totalParties).toBe(6); // 4 contacts + 2 unmatched handles
    expect(body.perYear.map((y) => y.year)).toEqual([2023, 2024]);
    const dated = searchable.filter((m) => m.date > 0);
    expect(body.perYear.reduce((n, y) => n + y.sent + y.received, 0)).toBe(dated.length);
    expect(body.perYear.reduce((n, y) => n + y.sent, 0)).toBe(dated.filter((m) => m.me).length);
    expect(body.topParties.map((p) => p.key)).toEqual(['c:1', 'c:2', 'c:3', 'c:4', 'h:4', 'h:5']);
    expect(body.topParties.map((p) => p.messageCount)).toEqual([24, 14, 8, 3, 2, 1]);
    // memoised: a second call returns the identical payload
    const again = await get<StatsResponse>('/api/stats');
    expect(again.body).toEqual(body);
  });
});

describe('search: text', () => {
  test('single word, case-insensitive, hyphenated tokens split', async () => {
    const res = await search({ q: 'coffee' });
    expect(res.total).toBe(coffeeIds.length);
    expect(ids(res)).toEqual(coffeeIds);
    expect(coffeeIds).toContain(9); // "coffee-beans" tokenises to coffee + beans
    expect(coffeeIds).not.toContain(28); // system message is never returned even though it matches
    expect(res.parsed.ftsMatch).toBe('"coffee"');
    expect(res.tookMs).toBeGreaterThanOrEqual(0);
  });

  test('snippets mark the hit with \\u0001 … \\u0002 and keep the original casing', async () => {
    const res = await search({ q: 'coffee', sort: 'oldest' });
    expect(res.results[0]?.id).toBe(38); // date = 0 (unknown) sorts before every real date
    expect(res.results[1]?.id).toBe(32);
    expect(res.results[1]?.snippet).toContain('\u0001coffee\u0002');
    const hit1 = res.results.find((r) => r.id === 1);
    expect(hit1?.snippet).toContain('\u0001Coffee\u0002');
  });

  test('exact phrase', async () => {
    expect(ids(await search({ q: '"see you at 5"' }))).toEqual([2, 3]);
    expect(ids(await search({ q: '"at 5 at"' }))).toEqual([2]);
    expect(ids(await search({ q: '"you see"' }))).toEqual([]);
  });

  test('OR and precedence (OR binds tighter than the implicit AND)', async () => {
    expect(ids(await search({ q: 'espresso OR tea' }))).toEqual([6, 23, 24, 30]);
    expect(ids(await search({ q: 'coffee espresso OR tea' }))).toEqual([30]);
    expect(ids(await search({ q: '(coffee espresso) OR tea' }))).toEqual([24, 30]);
  });

  test('negation', async () => {
    const res = await search({ q: 'coffee -espresso' });
    expect(ids(res)).toEqual(coffeeIds.filter((id) => id !== 30));
    expect(ids(await search({ q: 'coffee -"coffee run"' }))).toEqual(coffeeIds.filter((id) => id !== 7));
  });

  test('pure negation uses the non-FTS path and keeps text-less messages', async () => {
    const res = await search({ q: '-coffee' });
    expect(res.parsed.ftsMatch).toBeNull();
    expect(res.parsed.excludeMatch).toBe('"coffee"');
    expect(res.total).toBe(searchable.length - coffeeIds.length);
    expect(ids(res)).toEqual(idsOf(searchable.filter((m) => !coffeeIds.includes(m.id))));
    expect(ids(res)).toContain(10); // attachment-only message with NULL text
  });

  test('prefix', async () => {
    expect(ids(await search({ q: 'coff*' }))).toEqual(coffeeIds);
    expect(ids(await search({ q: 'esp*' }))).toEqual([6, 23, 30]);
    expect(ids(await search({ q: 'espresso*' }))).toEqual([6, 23, 30]);
    expect(ids(await search({ q: 'xyzzy*' }))).toEqual([]);
  });

  test('diacritics are folded', async () => {
    expect(ids(await search({ q: 'cafe' }))).toEqual([6, 42]);
    expect(ids(await search({ q: 'CAFÉ' }))).toEqual([6, 42]);
    expect(ids(await search({ q: 'resume naive' }))).toEqual([42]);
  });

  test('numbers with dots, apostrophes, hyphens, embedded quotes', async () => {
    expect(ids(await search({ q: '42.5' }))).toEqual([8, 40]);
    expect(ids(await search({ q: "don't" }))).toEqual([12, 40]);
    expect(ids(await search({ q: 'co-op' }))).toEqual([12]);
    expect(ids(await search({ q: '"co op meeting"' }))).toEqual([12]);
    expect(ids(await search({ q: 'quote' }))).toEqual([40]);
  });

  test('relevance ranks the densest match first; newest/oldest sort by date', async () => {
    const rel = await search({ q: 'coffee' });
    expect(rel.results[0]?.id).toBe(43);
    const oldest = await search({ q: 'coffee', sort: 'oldest' });
    expect(oldest.results.map((r) => r.id)).toEqual([38, 32, 17, 20, 1, 7, 8, 9, 22, 25, 29, 30, 36, 43]);
    const newest = await search({ q: 'coffee', sort: 'newest' });
    expect(newest.results.map((r) => r.id)).toEqual([43, 36, 30, 29, 25, 22, 9, 8, 7, 1, 20, 17, 32, 38]);
  });

  test('empty query lists newest messages (never system or reactions)', async () => {
    const res = await search({});
    expect(res.total).toBe(searchable.length);
    expect(res.results[0]?.id).toBe(43);
    expect(res.results.every((r) => !r.isSystem && !r.isReaction)).toBe(true);
    expect(res.results.find((r) => r.id === 42)?.snippet).toBe('Café résumé naïve'); // no FTS → plain text snippet
    expect(res.parsed.ftsMatch).toBeNull();
  });

  test('pagination and limit clamping', async () => {
    const page = await search({ q: 'coffee', sort: 'oldest', limit: '5', offset: '5' });
    expect(page.total).toBe(coffeeIds.length);
    expect(page.results.map((r) => r.id)).toEqual([7, 8, 9, 22, 25]);
    expect(page.offset).toBe(5);
    expect(page.limit).toBe(5);
    const clamped = await search({ limit: '999' });
    expect(clamped.limit).toBe(200);
  });

  test('the response says which sort was applied (relevance falls back to newest without text)', async () => {
    expect((await search({ q: 'coffee' })).sort).toBe('relevance');
    expect((await search({ q: 'coffee', sort: 'oldest' })).sort).toBe('oldest');
    expect((await search({})).sort).toBe('newest');
    expect((await search({ sort: 'relevance', from: 'me' })).sort).toBe('newest');
    expect((await search({ q: '-coffee' })).sort).toBe('newest');
  });

  test('offset pages never duplicate or skip a row, and total is stable across pages', async () => {
    const variants: Record<string, string>[] = [{ q: 'coffee', sort: 'oldest' }, {}, { party: 'c:1' }, { q: 'coffee', sort: 'newest', party: 'c:1' }, { q: '-coffee' }];
    for (const params of variants) {
      const seen: number[] = [];
      let total = -1;
      for (let offset = 0; ; offset += 3) {
        const page = await search({ ...params, limit: '3', offset: String(offset) });
        if (total === -1) total = page.total;
        expect(page.total).toBe(total);
        seen.push(...page.results.map((r) => r.id));
        if (page.results.length < 3) break;
      }
      const all = await search({ ...params, limit: '200' });
      expect([params, seen]).toEqual([params, all.results.map((r) => r.id)]);
      expect(new Set(seen).size).toBe(total);
    }
    // Different queries back to back get their own totals (no count-cache key collision).
    expect((await search({ q: 'coffee' })).total).toBe(coffeeIds.length);
    expect((await search({ q: 'espresso' })).total).toBe(idsWithToken('espresso').length);
    expect((await search({ q: 'coffee', includeReactions: '1' })).total).toBe(coffeeIds.length);
    expect((await search({ q: 'coffee', from: 'me' })).total).toBe(coffeeIds.filter((id) => searchable.find((m) => m.id === id)?.me).length);
  });

  test('hits carry resolved sender, chat and attachments', async () => {
    const res = await search({ q: 'photo' });
    const hit = res.results[0];
    expect(hit?.id).toBe(4);
    expect(hit?.sender).toEqual({ isMe: true, name: 'You', handleId: null, contactId: null });
    expect(hit?.chat).toEqual({ id: 1, title: 'Ada Lovelace', isGroup: false });
    expect(hit?.attachments).toEqual([
      { id: 1, name: 'IMG_0001.HEIC', mimeType: null, uti: 'public.heic', totalBytes: 1_234_567, isSticker: false, preview: true },
    ]);
    const theirs = (await search({ q: 'espresso', sort: 'oldest' })).results[0];
    expect(theirs?.sender).toEqual({ isMe: false, name: 'Ada Lovelace', handleId: 1, contactId: 1 });
    const group = (await search({ q: 'tea' })).results[0];
    expect(group?.chat).toEqual({ id: 3, title: 'Lab Group', isGroup: true });
    expect(group?.sender.name).toBe('Alan Turing');
    const orphan = (await search({ q: 'orphan', sort: 'oldest' })).results;
    expect(orphan.map((r) => r.chat)).toEqual([
      { id: null, title: 'Grace Hopper', isGroup: false },
      { id: null, title: 'Grace Hopper', isGroup: false },
    ]);
    const edited = (await search({ q: 'forget' })).results[0];
    expect(edited?.isEdited).toBe(true);
    const reply = (await search({ q: 'replying' })).results[0];
    expect(reply?.replyToGuid).toBe(guidOf(12));
  });
});

describe('search: structured filters', () => {
  test('party filter (with semantics: chats they are in, or orphans from their handle)', async () => {
    const ada = await search({ party: 'c:1' });
    expect(ids(ada)).toEqual(idsOf(searchable.filter((m) => m.chat === 1 || m.chat === 3 || m.handle === 1 || m.handle === 6)));
    expect(ids(await search({ party: 'h:4' }))).toEqual([33, 34]);
    const multi = await search({ party: 'c:3,h:4' });
    expect(ids(multi)).toEqual(idsOf(searchable.filter((m) => m.chat === 3 || m.chat === 4 || m.chat === 5 || m.handle === 3)));
    const grace = await search({ party: 'c:2' });
    expect(ids(grace)).toContain(36); // orphan attributed by handle
    expect(ids(grace)).toContain(37);
  });

  test('party filter: the split (per-side) page query matches the plain OR form for every sort and offset', async () => {
    // Reference: the OR-form statement run directly against the fixture handle.
    const orForm = (handleIds: number[], order: 'DESC' | 'ASC', limit: number, offset: number): number[] =>
      running.db
        .query<{ id: number }, [string, string, number, number]>(
          `SELECT m.id FROM messages m WHERE m.is_system = 0 AND m.is_reaction = 0
             AND (m.chat_id IN (SELECT chat_id FROM chat_participants WHERE handle_id IN (SELECT value FROM json_each(?)))
                  OR m.handle_id IN (SELECT value FROM json_each(?)))
           ORDER BY m.date ${order}, m.id ${order} LIMIT ? OFFSET ?`,
        )
        .all(JSON.stringify(handleIds), JSON.stringify(handleIds), limit, offset)
        .map((r) => r.id);
    const cases: { party: string; handles: number[] }[] = [
      { party: 'c:1', handles: [1, 6] }, // messages 1-3 etc. are on BOTH sides (chat 1 participant AND handle 1)
      { party: 'c:2', handles: [2] }, // includes orphans 36/37 (handle side only)
      { party: 'h:4', handles: [4] },
      { party: 'c:3,h:4,c:4', handles: [3, 4, 7] },
    ];
    for (const { party, handles } of cases) {
      const expectedTotal = partyMessages(handles).length;
      for (const sort of ['newest', 'oldest'] as const) {
        const order = sort === 'newest' ? 'DESC' : 'ASC';
        for (const [limit, offset] of [[200, 0], [5, 0], [5, 5], [4, 7], [3, 100]] as const) {
          const res = await search({ party, sort, limit: String(limit), offset: String(offset) });
          expect([party, sort, limit, offset, res.results.map((r) => r.id)]).toEqual([party, sort, limit, offset, orForm(handles, order, limit, offset)]);
          expect(res.total).toBe(expectedTotal); // rows on both sides are counted once
        }
      }
      // With other filters the split still agrees with a straightforward filter over the fixture.
      const mine = await search({ party, from: 'me', sort: 'oldest' });
      expect(ids(mine)).toEqual(idsOf(partyMessages(handles).filter((m) => m.me)));
      // And with FTS text (single-statement path) the same party scope applies.
      const text = await search({ party, q: 'coffee', sort: 'newest' });
      expect(ids(text)).toEqual(idsOf(partyMessages(handles).filter((m) => coffeeIds.includes(m.id))));
    }
  });

  test('from=me / from=them and from:me in the query', async () => {
    const mine = idsOf(searchable.filter((m) => m.me));
    expect(ids(await search({ from: 'me' }))).toEqual(mine);
    expect(ids(await search({ q: 'from:me' }))).toEqual(mine);
    expect(ids(await search({ from: 'them' }))).toEqual(idsOf(searchable.filter((m) => !m.me)));
    expect((await search({ from: 'me', q: 'from:them' })).total).toBe(0);
    expect(ids(await search({ from: 'me', q: 'coffee' }))).toEqual(coffeeIds.filter((id) => mine.includes(id)));
  });

  test('from:<name> matches sender name, phone digits and email', async () => {
    const fromAda = idsOf(searchable.filter((m) => !m.me && (m.handle === 1 || m.handle === 6)));
    expect(ids(await search({ q: 'from:ada' }))).toEqual(fromAda);
    expect(ids(await search({ q: 'from:"Ada Lovelace"' }))).toEqual(fromAda);
    expect(ids(await search({ q: 'from:LOVELACE' }))).toEqual(fromAda);
    expect(ids(await search({ q: 'from:5550000001' }))).toEqual(idsOf(searchable.filter((m) => !m.me && m.handle === 1)));
    expect(ids(await search({ q: 'from:"(555) 000-0001"' }))).toEqual(idsOf(searchable.filter((m) => !m.me && m.handle === 1)));
    expect(ids(await search({ q: 'from:ada@example.com' }))).toEqual([42]);
    expect(ids(await search({ q: 'from:ada OR from:alan' }))).toEqual(
      idsOf(searchable.filter((m) => !m.me && (m.handle === 1 || m.handle === 6 || m.handle === 3))),
    );
    expect(ids(await search({ q: 'from:nobody' }))).toEqual([]);
    expect(ids(await search({ q: 'from:0099' }))).toEqual([33, 34]); // unmatched number by digits
    // Several from: values mean any of them (a message has one sender).
    expect(ids(await search({ q: 'from:ada from:alan' }))).toEqual(
      idsOf(searchable.filter((m) => !m.me && (m.handle === 1 || m.handle === 6 || m.handle === 3))),
    );
  });

  test('name filters fold case and diacritics on both sides', async () => {
    const fromJose = idsOf(searchable.filter((m) => !m.me && m.handle === 7));
    expect(fromJose).toEqual([45, 46]);
    for (const q of ['from:jose', 'from:José', 'from:JOSÉ', 'from:nunez', 'from:Núñez', 'from:"jose nunez"', 'from:"José Núñez"']) {
      expect([q, ids(await search({ q }))]).toEqual([q, fromJose]);
    }
    const withJose = idsOf(chatMessages(7));
    expect(ids(await search({ q: 'with:nunez' }))).toEqual(withJose);
    expect(ids(await search({ q: 'in:jose' }))).toEqual(withJose);
    expect(ids(await search({ q: 'in:"josé núñez"' }))).toEqual(withJose);
    // Folding the input also helps when only the input carries accents.
    expect(ids(await search({ q: 'from:ÁDA' }))).toEqual(idsOf(searchable.filter((m) => !m.me && (m.handle === 1 || m.handle === 6))));
    expect(ids(await search({ q: 'from:\u201CAda Lovelace\u201D' }))).toEqual(idsOf(searchable.filter((m) => !m.me && (m.handle === 1 || m.handle === 6))));
  });

  test('with: / contact: / in: / chat=', async () => {
    const withGrace = idsOf(searchable.filter((m) => m.chat === 2 || m.chat === 3 || m.handle === 2));
    expect(ids(await search({ q: 'with:grace' }))).toEqual(withGrace);
    expect(ids(await search({ q: 'contact:"Grace Hopper"' }))).toEqual(withGrace);
    const lab = idsOf(searchable.filter((m) => m.chat === 3));
    expect(ids(await search({ q: 'in:lab' }))).toEqual(lab);
    expect(ids(await search({ q: 'in:"Lab Group"' }))).toEqual(lab);
    expect(ids(await search({ chat: '3' }))).toEqual(lab);
    expect(ids(await search({ chat: '3', q: 'coffee' }))).toEqual(lab.filter((id) => coffeeIds.includes(id)));
    expect(ids(await search({ q: 'in:"Grace Hopper"' }))).toEqual(idsOf(searchable.filter((m) => m.chat === 2 || m.chat === null)));
  });

  test('repeated with:/in: clauses narrow (AND), like every other clause', async () => {
    const lab = idsOf(chatMessages(3)); // the only conversation that includes both Ada and Grace
    expect(ids(await search({ q: 'with:ada with:grace' }))).toEqual(lab);
    expect(ids(await search({ q: 'with:ada contact:grace with:alan' }))).toEqual(lab);
    expect(ids(await search({ q: 'with:ada with:nobody' }))).toEqual([]);
    expect(ids(await search({ q: 'with:grace with:nunez' }))).toEqual([]);
    expect(ids(await search({ q: 'in:lab in:group' }))).toEqual(lab);
    expect(ids(await search({ q: 'in:lab in:hopper' }))).toEqual([]);
    // Narrower than either clause alone.
    expect((await search({ q: 'with:ada with:grace' })).total).toBeLessThan((await search({ q: 'with:ada' })).total);
    expect((await search({ q: 'with:ada with:grace' })).total).toBeLessThan((await search({ q: 'with:grace' })).total);
    // `with:me` is a hint, not a name filter.
    const me = await search({ q: 'with:me coffee' });
    expect(ids(me)).toEqual(coffeeIds);
    expect(me.parsed.warnings).toEqual(['ignored with:me (every conversation already includes you; use from:me to filter by sender)']);
  });

  test('date range params (epoch seconds; before exclusive; unknown dates excluded)', async () => {
    const nyNewYear = UTC('2024-01-01T05:00:00Z');
    const after = await search({ after: String(nyNewYear) });
    expect(ids(after)).toEqual(idsOf(searchable.filter((m) => m.date >= nyNewYear)));
    expect(ids(after)).not.toContain(19);
    expect(ids(after)).toContain(20);
    const before = await search({ before: String(nyNewYear) });
    expect(ids(before)).toEqual(idsOf(searchable.filter((m) => m.date > 0 && m.date < nyNewYear)));
    expect(ids(before)).not.toContain(38); // date = 0 never falls inside a range
    const exact = await search({ after: String(at('2024-03-10T06:30:00Z')), before: String(at('2024-03-10T12:00:00Z')) });
    expect(ids(exact)).toEqual([7]);
    expect(ids(await search({}))).toContain(38);
  });

  test('after:/before:/on: in the query honour tz', async () => {
    const ny = await search({ q: 'after:2024', tz: 'America/New_York' });
    expect(ids(ny)).not.toContain(19);
    expect(ids(ny)).toContain(20);
    const utc = await search({ q: 'after:2024', tz: 'UTC' });
    expect(ids(utc)).toContain(19);
    expect(ids(await search({ q: 'on:2024-03-10', tz: 'America/New_York' }))).toEqual([7, 8]);
    expect(ids(await search({ q: 'on:2024-03-10', tz: 'America/Los_Angeles' }))).toEqual([8, 9, 10, 11]);
    expect(ids(await search({ q: 'on:2024-03-11', tz: 'America/New_York' }))).toEqual([9, 10, 11]);
    expect(ids(await search({ q: 'before:2024-01-05 after:2023-12', tz: 'UTC' }))).toEqual([18, 19, 20]);
    const warned = await search({ q: 'coffee after:2024', tz: 'Nowhere/Land' });
    expect(warned.parsed.warnings).toContain('unknown time zone "Nowhere/Land"; dates interpreted in America/New_York');
    // query dates intersect with param dates
    const both = await search({ q: 'after:2024-05', before: String(at('2024-05-02T00:00:00Z')), tz: 'UTC' });
    expect(ids(both)).toEqual([22, 23, 24, 25]);
  });

  test('kind / is:', async () => {
    const group = idsOf(searchable.filter((m) => m.chat === 3));
    expect(ids(await search({ kind: 'group' }))).toEqual(group);
    expect(ids(await search({ q: 'is:group' }))).toEqual(group);
    const direct = await search({ kind: 'direct' });
    expect(ids(direct)).toEqual(idsOf(searchable.filter((m) => m.chat !== 3)));
    expect(ids(direct)).toContain(36); // orphans count as direct
    expect((await search({ kind: 'direct', q: 'is:group' })).total).toBe(0);
  });

  test('includeReactions', async () => {
    const without = await search({});
    expect(without.results.some((r) => r.isReaction)).toBe(false);
    const withR = await search({ includeReactions: '1' });
    expect(withR.total).toBe(MESSAGES.filter((m) => !m.system).length);
    const reaction = withR.results.find((r) => r.id === 27);
    expect(reaction).toMatchObject({ isReaction: true, reactionKind: 'emoji', text: null });
    expect((await search({ includeReactions: '1', q: 'coffee' })).total).toBe(coffeeIds.length); // reactions have no text
  });

  test('attachments param and has: filters', async () => {
    const withAtt = idsOf(searchable.filter((m) => (m.attachments?.length ?? 0) > 0));
    expect(ids(await search({ attachments: 'yes' }))).toEqual(withAtt);
    expect(ids(await search({ q: 'has:attachment' }))).toEqual(withAtt);
    expect(ids(await search({ attachments: 'no' }))).toEqual(idsOf(searchable.filter((m) => !m.attachments?.length)));
    expect(ids(await search({ q: 'has:image' }))).toEqual([4, 21, 41]);
    expect(ids(await search({ q: 'has:video' }))).toEqual([10]);
    expect(ids(await search({ q: 'has:audio' }))).toEqual([11]);
    expect(ids(await search({ q: 'has:link' }))).toEqual([9]);
    expect(ids(await search({ q: 'has:image has:link' }))).toEqual([]);
    expect(ids(await search({ q: 'has:image from:them' }))).toEqual([21, 41]);
    const stickers = (await search({ q: 'has:image' })).results.find((r) => r.id === 41);
    expect(stickers?.attachments[0]?.isSticker).toBe(true);
  });

  test('service param and service:', async () => {
    const sms = idsOf(searchable.filter((m) => m.service === 'SMS'));
    expect(ids(await search({ service: 'sms' }))).toEqual(sms);
    expect(ids(await search({ service: 'SMS' }))).toEqual(sms);
    expect(ids(await search({ q: 'service:sms' }))).toEqual(sms);
    expect(ids(await search({ q: 'service:rcs' }))).toEqual([39]);
    expect(ids(await search({ q: 'service:sms OR service:rcs' }))).toEqual([...sms, 39].sort((a, b) => a - b));
    expect(ids(await search({ q: 'service:imessage' }))).toEqual(idsOf(searchable.filter((m) => (m.service ?? 'iMessage') === 'iMessage')));
  });

  test('everything at once', async () => {
    const res = await search({
      q: 'coffee OR espresso -tea from:them after:2024 is:group',
      tz: 'UTC',
      party: 'c:2',
      sort: 'oldest',
    });
    expect(res.results.map((r) => r.id)).toEqual([22, 23, 29]);
    expect(res.parsed.ftsMatch).toBe('("coffee" OR "espresso") NOT "tea"');
  });
});

describe('search: validation and safety', () => {
  test('400 on bad parameters', async () => {
    for (const qs of ['from=sideways', 'party=x:1', 'party=c:abc', 'limit=abc', 'offset=-1', 'includeReactions=maybe', 'after=1.5', 'kind=big', 'sort=random', 'attachments=some', 'chat=-4']) {
      const { status, body } = await get<ApiError>(`/api/search?${qs}`);
      expect([qs, status]).toEqual([qs, 400]);
      expect(body.error).toMatch(/^Invalid "/);
    }
  });

  test('pathological query text never yields a 500 (quoting keeps FTS5 happy)', async () => {
    const nasty = ['"', '"""', 'NOT', 'AND OR NOT', '(', ')))', '*', '**', '-', '--', 'a NOT', 'rank', 'rowid', 'text:x',
      'NEAR(a b)', '{', 'col:', '"unterminated (paren', '\u0000', '\u0001\u0002', '🎉', 'a\u0000b', 'x'.repeat(4000),
      '"a" OR "b" -"c" (d OR e) -(f g)', 'from:"', 'after:9999-99-99', '::', '\\', '"\\"'];
    for (const q of nasty) {
      const { status } = await get<unknown>(`/api/search?${new URLSearchParams({ q })}`);
      expect([q.slice(0, 20), status]).toEqual([q.slice(0, 20), 200]);
    }
  });

  test('thousands of nested parentheses are a 200 with a warning, never a 500', async () => {
    const deep = await rawRequest(`/api/search?q=${'('.repeat(10_000)}zzqx${')'.repeat(2_000)}`);
    expect(deep.statusLine).toContain(' 200 ');
    expect(JSON.parse(deep.body) as SearchResponse).toMatchObject({ total: 0, parsed: { ftsMatch: '"zzqx"' } });
    const unclosed = await rawRequest(`/api/search?q=${'('.repeat(12_000)}`);
    expect(unclosed.statusLine).toContain(' 200 ');
    const viaFetch = await get<SearchResponse>(`/api/search?q=${encodeURIComponent('-('.repeat(2_000) + 'coffee' + ')'.repeat(2_000))}`);
    expect(viaFetch.status).toBe(200);
  });

  test('the snippet statement runs the MATCH once (no per-rowid FTS re-evaluation)', () => {
    const plan = running.db
      .query<{ detail: string }, [string, string]>(`EXPLAIN QUERY PLAN ${SNIPPETS_SQL}`)
      .all('"coff"*', JSON.stringify([1, 2, 3]))
      .map((r) => r.detail)
      .join('\n');
    expect(plan).toContain('messages_fts');
    expect(plan).not.toContain('0:=M1'); // `=M1` means a rowid-equality constraint was pushed into FTS5
  });

  test('an FTS5 syntax error from MATCH maps to a 400, not a 500', () => {
    // Our parser cannot produce an invalid expression, so feed one straight to the SQL layer.
    const req: SearchRequest = {
      parsed: { ...parseQuery('x', { tz: 'UTC' }), ftsMatch: 'NOT "x"' },
      party: [], from: 'any', kind: 'any', attachments: 'any', includeReactions: false, sort: 'relevance', limit: 10, offset: 0,
    };
    let caught: unknown;
    try {
      runSearch(running.db, req);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(HttpError);
    const httpErr = caught as HttpError;
    expect(httpErr.status).toBe(400);
    expect(httpErr.message).toBe('Could not parse query');
    expect(httpErr.detail).toMatch(/fts5: syntax error/);
    expect(JSON.parse(JSON.stringify(httpErr.toResponse().status))).toBe(400);
  });

  test('LIKE wildcards in names are literal', async () => {
    expect((await search({ q: 'from:%' })).total).toBe(0);
    expect((await search({ q: 'in:_' })).total).toBe(0);
    expect((await get<PartiesResponse>('/api/parties?q=%25')).body.parties).toEqual([]);
  });
});

describe('context and chat pages', () => {
  test('context folds reactions, orders by date, reports hasMore', async () => {
    const { status, body } = await get<ContextResponse>('/api/messages/25/context?before=2&after=2');
    expect(status).toBe(200);
    expect(body.anchorId).toBe(25);
    expect(body.chat.id).toBe(3);
    expect(body.chat.title).toBe('Lab Group');
    expect(body.chat.isGroup).toBe(true);
    expect(body.chat.participants.map((p) => p.key)).toEqual(['c:1', 'c:2', 'c:3']);
    expect(body.messages.map((m) => m.id)).toEqual([23, 24, 25, 28, 29]); // 26/27 are reactions → folded
    expect(body.hasMoreBefore).toBe(true);
    expect(body.hasMoreAfter).toBe(true);
    const anchor = body.messages.find((m) => m.id === 25);
    expect(anchor?.reactions).toEqual([
      { kind: 'laugh', emoji: null, sender: { isMe: false, name: 'Alan Turing', handleId: 3, contactId: 3 } },
      { kind: 'emoji', emoji: '🎉', sender: { isMe: false, name: 'Grace Hopper', handleId: 2, contactId: 2 } },
    ]);
    expect(body.messages.find((m) => m.id === 28)?.isSystem).toBe(true);
    expect(body.messages.find((m) => m.id === 23)?.reactions).toEqual([]);
  });

  test('context: my own reactions and removed reactions; reply guid; attachments', async () => {
    const { body } = await get<ContextResponse>('/api/messages/12/context?before=3&after=3');
    expect(body.messages.map((m) => m.id)).toEqual([9, 10, 11, 12, 15, 39, 40]); // 13/14 are reactions → folded
    expect(body.messages.find((m) => m.id === 12)?.reactions).toEqual([
      { kind: 'like', emoji: null, sender: { isMe: true, name: 'You', handleId: null, contactId: null } },
      { kind: 'like-removed', emoji: null, sender: { isMe: true, name: 'You', handleId: null, contactId: null } },
    ]);
    expect(body.messages.find((m) => m.id === 15)?.replyToGuid).toBe(guidOf(12));
    expect(body.messages.find((m) => m.id === 10)?.attachments[0]?.mimeType).toBe('video/quicktime');
    expect(body.chat.participants.map((p) => p.key)).toEqual(['c:1']); // two handles, one contact
    expect(body.chat.participants[0]?.handles).toEqual(['+1 (555) 000-0001', 'ada@example.com']);
  });

  test('context: window edges', async () => {
    const first = await get<ContextResponse>('/api/messages/16/context?before=5&after=1');
    expect(first.body.messages.map((m) => m.id)).toEqual([16, 17]);
    expect(first.body.hasMoreBefore).toBe(false);
    expect(first.body.hasMoreAfter).toBe(true);
    const last = await get<ContextResponse>('/api/messages/43/context?before=1&after=5');
    expect(last.body.messages.map((m) => m.id)).toEqual([42, 43]);
    expect(last.body.hasMoreAfter).toBe(false);
    const zero = await get<ContextResponse>('/api/messages/8/context?before=0&after=0');
    expect(zero.body.messages.map((m) => m.id)).toEqual([8]);
  });

  test('context for an orphan uses the handle as the conversation', async () => {
    const { body } = await get<ContextResponse>('/api/messages/36/context');
    expect(body.chat).toMatchObject({ id: null, title: 'Grace Hopper', isGroup: false });
    expect(body.chat.participants.map((p) => p.key)).toEqual(['c:2']);
    expect(body.messages.map((m) => m.id)).toEqual([16, 17, 18, 19, 20, 21, 23, 36, 37]);
    expect(body.hasMoreBefore).toBe(false);
    expect(body.hasMoreAfter).toBe(false);
  });

  test('context for a reaction hit anchors on the reaction\'s target message', async () => {
    const { status, body } = await get<ContextResponse>('/api/messages/13/context?before=2&after=2'); // 13 is a like on 12
    expect(status).toBe(200);
    expect(body.anchorId).toBe(12);
    expect(body.chat.id).toBe(1);
    expect(body.messages.map((m) => m.id)).toEqual([10, 11, 12, 15, 39]);
    expect(body.messages.some((m) => m.isReaction)).toBe(false);
    expect(body.messages.find((m) => m.id === 12)?.reactions?.map((r) => r.kind)).toEqual(['like', 'like-removed']);
    // Same for a reaction by someone else in a group.
    expect((await get<ContextResponse>('/api/messages/26/context?before=1&after=1')).body.anchorId).toBe(25);
    // A reaction whose target is not in the index keeps itself as the anchor (still a 200).
    const dangling = await get<ContextResponse>('/api/messages/44/context?before=1&after=1');
    expect(dangling.status).toBe(200);
    expect(dangling.body.anchorId).toBe(44);
    expect(dangling.body.messages.map((m) => m.id)).toEqual([15, 44, 39]);
  });

  test('context 404', async () => {
    const { status, body } = await get<ApiError>('/api/messages/9999/context');
    expect(status).toBe(404);
    expect(body.error).toBe('Message 9999 not found');
  });

  test('chat pages: latest, load earlier, load later', async () => {
    const latest = await get<MessagesPage>('/api/chats/1/messages?limit=3');
    expect(latest.status).toBe(200);
    expect(latest.body.messages.map((m) => m.id)).toEqual([41, 42, 43]);
    expect(latest.body.hasMoreBefore).toBe(true);
    expect(latest.body.hasMoreAfter).toBe(false);

    const earlier = await get<MessagesPage>(`/api/chats/1/messages?limit=3&before=${at('2024-10-11T10:00:00Z')}`);
    expect(earlier.body.messages.map((m) => m.id)).toEqual([15, 39, 40]);
    expect(earlier.body.hasMoreBefore).toBe(true);
    expect(earlier.body.hasMoreAfter).toBe(true);

    const later = await get<MessagesPage>(`/api/chats/1/messages?limit=2&after=${at('2024-10-10T10:01:00Z')}`);
    expect(later.body.messages.map((m) => m.id)).toEqual([41, 42]);
    expect(later.body.hasMoreBefore).toBe(true);
    expect(later.body.hasMoreAfter).toBe(true);

    // (date, id) cursors disambiguate same-second messages
    const cursor = await get<MessagesPage>(`/api/chats/1/messages?limit=5&after=${at('2024-10-12T10:00:00Z')}&afterId=42`);
    expect(cursor.body.messages.map((m) => m.id)).toEqual([43]);
    expect(cursor.body.hasMoreAfter).toBe(false);

    const oldest = await get<MessagesPage>(`/api/chats/1/messages?limit=2&after=0`);
    expect(oldest.body.messages.map((m) => m.id)).toEqual([1, 2]); // the date-0 row is excluded by after=0
    expect(oldest.body.hasMoreBefore).toBe(true);

    // (date, id) cursor going backwards, and hasMore probes at both ends of the chat
    const beforeCursor = await get<MessagesPage>(`/api/chats/1/messages?limit=2&before=${at('2024-10-12T10:00:00Z')}&beforeId=42`);
    expect(beforeCursor.body.messages.map((m) => m.id)).toEqual([40, 41]);
    expect(beforeCursor.body.hasMoreBefore).toBe(true);
    expect(beforeCursor.body.hasMoreAfter).toBe(true);
    const atStart = await get<MessagesPage>(`/api/chats/1/messages?limit=5&before=${at('2024-01-05T15:00:00Z')}&beforeId=1`);
    expect(atStart.body.messages.map((m) => m.id)).toEqual([38]); // only the date-0 row sorts before the first dated one
    expect(atStart.body.hasMoreBefore).toBe(false);
    expect(atStart.body.hasMoreAfter).toBe(true);
    const atEnd = await get<MessagesPage>(`/api/chats/1/messages?limit=5&after=${at('2024-10-12T10:01:00Z')}&afterId=43`);
    expect(atEnd.body.messages).toEqual([]);
    expect(atEnd.body.hasMoreAfter).toBe(false);
    expect(atEnd.body.hasMoreBefore).toBe(true);
    const window = await get<MessagesPage>(`/api/chats/1/messages?limit=10&after=${at('2024-03-11T05:00:00Z')}&afterId=10&before=${at('2024-10-10T10:00:00Z')}&beforeId=39`);
    expect(window.body.messages.map((m) => m.id)).toEqual([11, 12, 15]);
    expect(window.body.hasMoreAfter).toBe(true);
    expect(window.body.hasMoreBefore).toBe(true);

    const missing = await get<ApiError>('/api/chats/999/messages');
    expect(missing.status).toBe(404);
  });
});

describe('parties and chats autocomplete', () => {
  test('parties: contacts by name-word prefix, with handles and counts', async () => {
    const { body } = await get<PartiesResponse>('/api/parties?q=ada');
    expect(body.parties).toEqual([
      { key: 'c:1', name: 'Ada Lovelace', type: 'contact', handles: ['+1 (555) 000-0001', 'ada@example.com'], messageCount: partyMessages([1, 6]).length, lastDate: at('2024-10-12T10:01:00Z') },
    ]);
    expect(partyMessages([1, 6]).length).toBe(24); // normal messages only: no reactions, no system rows
    expect((await get<PartiesResponse>('/api/parties?q=lov')).body.parties.map((p) => p.key)).toEqual(['c:1']);
    expect((await get<PartiesResponse>('/api/parties?q=ovel')).body.parties).toEqual([]);
    expect((await get<PartiesResponse>('/api/parties?q=grace%20hop')).body.parties.map((p) => p.key)).toEqual(['c:2']);
    expect((await get<PartiesResponse>('/api/parties?q=HOPPER')).body.parties.map((p) => p.key)).toEqual(['c:2']);
    // Folded on both sides: accents in the stored name or in the typed prefix do not matter.
    for (const q of ['jose', 'José', 'JOSE', 'nun', 'núñ', 'jose nunez', 'jóse nuñez']) {
      expect([q, (await get<PartiesResponse>(`/api/parties?q=${encodeURIComponent(q)}`)).body.parties.map((p) => p.key)]).toEqual([q, ['c:4']]);
    }
    expect((await get<PartiesResponse>('/api/parties?q=unez')).body.parties).toEqual([]); // still a word-prefix match
  });

  test('parties: empty q returns top parties by message count; limit applies', async () => {
    const { body } = await get<PartiesResponse>('/api/parties');
    expect(body.parties.map((p) => [p.key, p.type, p.messageCount])).toEqual([
      ['c:1', 'contact', partyMessages([1, 6]).length],
      ['c:2', 'contact', partyMessages([2]).length],
      ['c:3', 'contact', partyMessages([3]).length],
      ['c:4', 'contact', partyMessages([7]).length],
      ['h:4', 'handle', partyMessages([4]).length],
      ['h:5', 'handle', partyMessages([5]).length],
    ]);
    expect(body.parties.map((p) => p.messageCount)).toEqual([24, 14, 8, 3, 2, 1]);
    expect((await get<PartiesResponse>('/api/parties?limit=2')).body.parties.length).toBe(2);
  });

  test('parties: unmatched handles by number / digits', async () => {
    expect((await get<PartiesResponse>('/api/parties?q=0099')).body.parties.map((p) => p.key)).toEqual(['h:4']);
    expect((await get<PartiesResponse>('/api/parties?q=22395')).body.parties.map((p) => p.key)).toEqual(['h:5']);
    const h4 = (await get<PartiesResponse>('/api/parties?q=0099')).body.parties[0];
    expect(h4).toMatchObject({ name: '+1 (555) 000-0099', type: 'handle', handles: ['+1 (555) 000-0099'] });
    // digits also find contacts through their phone numbers
    expect((await get<PartiesResponse>('/api/parties?q=5550000002')).body.parties.map((p) => p.key)).toEqual(['c:2']);
  });

  test('chats: groups first, then by message count; q matches titles', async () => {
    const all = await get<ChatsResponse>('/api/chats');
    expect(all.body.chats.map((c) => c.id)).toEqual([3, 1, 2, 7, 4, 5, 6]);
    expect(all.body.chats[0]).toEqual({ id: 3, title: 'Lab Group', isGroup: true, participantCount: 3, messageCount: chatMessages(3).length, lastDate: at('2024-05-03T10:01:00Z'), service: 'iMessage' });
    expect(chatMessages(3).length).toBe(6); // normal messages only
    expect((await get<ChatsResponse>('/api/chats?q=lab')).body.chats.map((c) => c.id)).toEqual([3]);
    expect((await get<ChatsResponse>('/api/chats?q=ada')).body.chats.map((c) => c.id)).toEqual([1]);
    expect((await get<ChatsResponse>('/api/chats?q=zzz')).body.chats).toEqual([]);
    // Folded titles.
    for (const q of ['jose', 'JOSÉ', 'nunez', 'núñez']) {
      expect([q, (await get<ChatsResponse>(`/api/chats?q=${encodeURIComponent(q)}`)).body.chats.map((c) => c.id)]).toEqual([q, [7]]);
    }
    // Direct chats are also found by their identifier (the counterpart's number / email) …
    expect((await get<ChatsResponse>('/api/chats?q=0099')).body.chats.map((c) => c.id)).toEqual([5]);
    expect((await get<ChatsResponse>('/api/chats?q=22395')).body.chats.map((c) => c.id)).toEqual([6]);
    // … but auto-generated group identifiers (`chat300000000000001`) never match: that is not a title.
    expect((await get<ChatsResponse>('/api/chats?q=cha')).body.chats).toEqual([]);
    expect((await get<ChatsResponse>('/api/chats?q=chat')).body.chats).toEqual([]);
    expect((await get<ChatsResponse>('/api/chats?q=chat3')).body.chats).toEqual([]);
    expect((await get<ChatsResponse>('/api/chats?q=00000000001')).body.chats).toEqual([]);
  });

  test('parties: keys= looks up explicit party keys in request order, skipping unknown ones', async () => {
    const grace = (await get<PartiesResponse>('/api/parties?q=grace')).body.parties[0];
    const h4 = (await get<PartiesResponse>('/api/parties?q=0099')).body.parties[0];
    if (!grace || !h4) throw new Error('fixture autocomplete did not return the expected parties');
    expect(grace.key).toBe('c:2');
    expect(h4.key).toBe('h:4');
    const { status, body } = await get<PartiesResponse>('/api/parties?keys=h:4,c:2,c:999,h:999,h:4');
    expect(status).toBe(200);
    expect(body.parties).toEqual([h4, grace]);
    expect((await get<PartiesResponse>('/api/parties?keys=')).body.parties).toEqual([]);
    const bad = await get<ApiError>('/api/parties?keys=c:2,nope');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Invalid "keys" parameter');
    const tooMany = await get<ApiError>(`/api/parties?keys=${Array.from({ length: 101 }, (_, i) => `c:${i + 1}`).join(',')}`);
    expect(tooMany.status).toBe(400);
  });

  test('GET /api/chats/:id returns one chat summary; unknown id → 404', async () => {
    const { status, body } = await get<ChatSummary>('/api/chats/3');
    expect(status).toBe(200);
    expect(body).toEqual({ id: 3, title: 'Lab Group', isGroup: true, participantCount: 3, messageCount: chatMessages(3).length, lastDate: at('2024-05-03T10:01:00Z'), service: 'iMessage' });
    const missing = await get<ApiError>('/api/chats/999');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Chat not found');
  });
});

describe('routing and static files', () => {
  test('unknown /api path → 404 JSON; non-GET → 405', async () => {
    const { status, body } = await get<ApiError>('/api/nope');
    expect(status).toBe(404);
    expect(body).toEqual({ error: 'Not found' });
    const post = await fetch(`${base}/api/health`, { method: 'POST' });
    expect(post.status).toBe(405);
  });

  test('serves index.html, hashed assets with immutable caching, and the SPA fallback', async () => {
    const root = await fetch(`${base}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toContain('text/html');
    expect(await root.text()).toContain('fixture app');

    const asset = await fetch(`${base}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toContain('javascript');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await asset.text()).toContain('fixture asset');

    const spa = await fetch(`${base}/some/deep/route?x=1`);
    expect(spa.status).toBe(200);
    expect(await spa.text()).toContain('fixture app');
    expect(spa.headers.get('cache-control')).toBe('no-cache');

    const missingAsset = await fetch(`${base}/assets/missing.js`);
    expect(missingAsset.status).toBe(404);

    const head = await fetch(`${base}/`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  test('path traversal attempts never leave dist', async () => {
    // Encoded slashes survive URL parsing and only turn into ".." after decoding.
    const encoded = await fetch(`${base}/assets/..%2f..%2fsecret.txt`);
    expect(encoded.status).toBe(404);
    expect(await encoded.text()).not.toContain(SECRET_MARKER);
    const encoded2 = await fetch(`${base}/..%2fsecret.txt`);
    expect(await encoded2.text()).not.toContain(SECRET_MARKER);
    const encoded3 = await fetch(`${base}/assets/%2e%2e%2f%2e%2e%2fsecret.txt`);
    expect(await encoded3.text()).not.toContain(SECRET_MARKER);
    // Raw request lines bypass fetch()'s own normalisation.
    for (const path of ['/../secret.txt', '/../../package.json', '/%2e%2e/secret.txt', '/assets/../../secret.txt', '/..\\secret.txt']) {
      const raw = await rawRequest(path);
      expect([path, raw.body.includes(SECRET_MARKER)]).toEqual([path, false]);
      expect(raw.body).not.toContain('"name": "search-past"');
      expect(raw.statusLine).not.toMatch(/ 500 /);
    }
    const nul = await fetch(`${base}/index%00.html`);
    expect(nul.status).toBe(400);
    const badEscape = await rawRequest('/%zz');
    expect(badEscape.statusLine).toContain(' 400 ');
  });

  test('the immutable cache header never attaches to the HTML shell, whatever the path spelling', async () => {
    for (const p of ['/assets/..%2findex.html', '/assets/%2e%2e%2findex.html', '/assets/app-abc123.js%2f..%2f..%2findex.html', '/assets/..%2F..%2Fdist%2Findex.html']) {
      const res = await fetch(`${base}${p}`);
      expect([p, res.status]).toEqual([p, 404]);
      expect(res.headers.get('cache-control')).not.toContain('immutable');
    }
    const shell = await fetch(`${base}/index.html`);
    expect(shell.headers.get('cache-control')).toBe('no-cache');
  });

  test('requests for a host other than loopback are refused (DNS-rebinding guard); bad Host is a 400', async () => {
    for (const path of ['/api/health', '/api/search?q=coffee', '/']) {
      for (const host of ['evil.example', `evil.example:${running.port}`, '127.0.0.1.evil.example', 'localhost.evil.example']) {
        const res = await rawRequest(path, { host });
        expect([path, host, res.statusLine]).toEqual([path, host, expect.stringContaining(' 421 ')]);
        expect(res.body).toContain('"Invalid host"');
        expect(res.body).not.toContain('"results"');
      }
      for (const host of [`localhost:${running.port}`, `127.0.0.1:${running.port}`, `[::1]:${running.port}`, 'LOCALHOST', '127.0.0.1']) {
        const res = await rawRequest(path, { host });
        expect([path, host, res.statusLine]).toEqual([path, host, expect.stringContaining(' 200 ')]);
      }
    }
    for (const bad of [{ host: 'a b c' }, { host: '[::1' }, { host: 'x:99999' }, { host: null, version: '1.0' as const }]) {
      const res = await rawRequest('/api/health', bad);
      expect([bad, res.statusLine]).toEqual([bad, expect.stringContaining(' 400 ')]);
      expect(res.body).toContain('malformed request URL or Host header');
    }
  });

  test('a non-default bind hostname stays reachable under its own name', async () => {
    const lines: string[] = [];
    const named = startServer({ port: 0, hostname: 'localhost', dbPath, distDir, log: (l) => lines.push(l), quiet: true });
    try {
      expect((await fetch(`http://localhost:${named.port}/api/health`)).status).toBe(200);
      expect(lines[0]).toMatch(/^GET \/api\/health 200 /);
    } finally {
      named.stop();
    }
  });

  test('without web/dist, / explains how to run the dev server', async () => {
    const dev = startServer({ port: 0, dbPath, distDir: join(tmp, 'no-such-dist'), log: () => {}, quiet: true });
    try {
      const res = await fetch(`${dev.url}/`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/plain');
      expect(await res.text()).toContain('bun run dev');
      expect((await fetch(`${dev.url}/anything`)).status).toBe(404);
      expect((await fetch(`${dev.url}/api/health`)).status).toBe(200);
    } finally {
      dev.stop();
    }
  });

  test('request logs omit query strings even on rejected or malformed requests', async () => {
    const lines: string[] = [];
    const logged = startServer({ port: 0, dbPath, distDir, log: (l) => lines.push(l), quiet: true });
    try {
      await fetch(`${logged.url}/api/health`);
      await fetch(`${logged.url}/api/search?q=coffee&party=c%3A1`);
      await fetch(`${logged.url}/api/parties?q=grace&limit=invalid`);
      await rawRequest('/api/chats?q=grace', { port: logged.port, host: 'other.example' });
      await rawRequest('/api/search?q=coffee', { port: logged.port, host: '[::1' });
      expect(lines[0]).toMatch(/^GET \/api\/health 200 \d+(\.\d+)?ms$/);
      expect(lines[1]).toMatch(/^GET \/api\/search 200 \d+(\.\d+)?ms$/);
      expect(lines[2]).toMatch(/^GET \/api\/parties 400 /);
      expect(lines[3]).toMatch(/^GET \/api\/chats 421 /);
      expect(lines[4]).toMatch(/^GET <malformed> 400 /);
      expect(lines.join('\n')).not.toMatch(/\?|coffee|grace|invalid/);
    } finally {
      logged.stop();
    }
  });

  test('refuses to start on an index with another schema version, pointing at build-index', () => {
    const oldPath = join(tmp, 'schema-1.db');
    copyFileSync(dbPath, oldPath);
    const old = new Database(oldPath);
    old.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
    old.close();
    let caught: unknown;
    try {
      startServer({ port: 0, dbPath: oldPath, distDir, log: () => {}, quiet: true }).stop();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain('schema version 1');
    expect((caught as Error).message).toContain(`needs version ${FIXTURE_SCHEMA_VERSION}`);
    expect((caught as Error).message).toContain('bun run build-index');
  });
});

describe('entry point (bun server/index.ts)', () => {
  async function readUntil(stream: ReadableStream<Uint8Array>, pattern: RegExp, timeoutMs: number): Promise<string> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + timeoutMs;
    while (!pattern.test(text) && Date.now() < deadline) {
      const next = await Promise.race([reader.read(), Bun.sleep(deadline - Date.now()).then(() => null)]);
      if (!next || next.done) break;
      text += decoder.decode(next.value, { stream: true });
    }
    reader.releaseLock();
    return text;
  }

  test('starts with SEARCH_DB + PORT=0 and serves health', async () => {
    const proc = Bun.spawn(['bun', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: { ...process.env, SEARCH_DB: dbPath, PORT: '0' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    try {
      const banner = await readUntil(proc.stdout, /listening on http:\/\/127\.0\.0\.1:\d+/, 10_000);
      const port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(banner)?.[1];
      expect(port).toBeDefined();
      expect(banner).toContain(`${MESSAGES.length} messages`);
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as HealthResponse).messageCount).toBe(MESSAGES.length);
    } finally {
      proc.kill();
      await proc.exited;
    }
  });

  test('exits with a build-index hint when the database is missing', async () => {
    const proc = Bun.spawn(['bun', 'server/index.ts'], {
      cwd: REPO_ROOT,
      env: { ...process.env, SEARCH_DB: join(tmp, 'does-not-exist.db'), PORT: '0' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    expect(code).toBe(1);
    expect(stderr).toContain('bun run build-index');
    expect(stderr).toContain('does-not-exist.db');
  });
});


describe('attachment previews', () => {
  const hasSips = Bun.which('sips') !== null;

  /** Attachments of one fixture message, via the context endpoint. */
  async function attachmentsOf(messageId: number): Promise<ContextResponse['messages'][number]['attachments']> {
    const { body } = await get<ContextResponse>(`/api/messages/${messageId}/context?before=0&after=0`);
    const message = body.messages.find((m) => m.id === messageId);
    if (!message) throw new Error(`message ${messageId} missing from its own context`);
    return message.attachments;
  }

  async function bytesOf(res: Response): Promise<Uint8Array> {
    return new Uint8Array(await res.arrayBuffer());
  }

  const isJpeg = (b: Uint8Array): boolean => b[0] === 0xff && b[1] === 0xd8;

  /** Copies the fixture, applies `mutate`, and serves it with the same preview roots. */
  function serveModified(mutate: (db: Database) => void, extra: { converter?: (s: string, d: string, px: number) => Promise<void> } = {}) {
    const copy = join(tmp, `modified-${Math.random().toString(36).slice(2)}.db`);
    copyFileSync(dbPath, copy);
    const db = new Database(copy);
    mutate(db);
    db.close();
    const cacheDir = join(tmp, `cache-${Math.random().toString(36).slice(2)}`);
    const server = startServer({
      port: 0,
      dbPath: copy,
      distDir,
      log: () => {},
      quiet: true,
      attachmentPreviews: { roots: [attachmentsDir], cacheDir, ...extra },
    });
    return { server, cacheDir };
  }

  test('AttachmentSummary.preview is true only for images with a recorded preview format', async () => {
    expect((await attachmentsOf(4)).map((a) => a.preview)).toEqual([true]); // HEIC
    expect((await attachmentsOf(21)).map((a) => a.preview)).toEqual([true, true]); // two JPEGs, one file missing
    expect((await attachmentsOf(10)).map((a) => a.preview)).toEqual([false]); // video
    expect((await attachmentsOf(11)).map((a) => a.preview)).toEqual([false]); // audio
    expect((await attachmentsOf(41)).map((a) => a.preview)).toEqual([true]); // sticker
  });

  test('full-size JPEG is served as-is with safe headers', async () => {
    const [jpeg] = await attachmentsOf(21);
    const res = await fetch(`${base}/api/attachments/${jpeg?.id}/full`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('cache-control')).toStartWith('private');
    expect(await bytesOf(res)).toEqual(new Uint8Array(JPEG_1X1));
  });

  test('full-size PNG sticker is served as-is', async () => {
    const [sticker] = await attachmentsOf(41);
    const res = await fetch(`${base}/api/attachments/${sticker?.id}/full`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(await bytesOf(res)).toEqual(new Uint8Array(PNG_1X1));
  });

  test.skipIf(!hasSips)('HEIC thumbnails and full views are converted to JPEG once and cached', async () => {
    const [heic] = await attachmentsOf(4);
    const url = `${base}/api/attachments/${heic?.id}/thumb`;
    const responses = await Promise.all(Array.from({ length: 5 }, () => fetch(url)));
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/jpeg');
      expect(isJpeg(await bytesOf(res))).toBe(true);
    }
    const thumbs = readdirSync(previewCacheDir).filter((f) => f.startsWith(`${heic?.id}-thumb-`));
    expect(thumbs).toHaveLength(1);
    expect(readdirSync(previewCacheDir).some((f) => f.includes('.tmp.'))).toBe(false);

    const full = await fetch(`${base}/api/attachments/${heic?.id}/full`);
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('image/jpeg');
    expect(isJpeg(await bytesOf(full))).toBe(true);
  });

  test.skipIf(!hasSips)('small images are not scaled up', async () => {
    const [heic] = await attachmentsOf(4);
    await fetch(`${base}/api/attachments/${heic?.id}/thumb`);
    const cached = readdirSync(previewCacheDir).find((f) => f.startsWith(`${heic?.id}-thumb-`));
    expect(cached).toBeDefined();
    const info = Bun.spawnSync(['sips', '-g', 'pixelWidth', join(previewCacheDir, cached ?? '')]).stdout.toString();
    expect(/pixelWidth:\s*(\d+)/.exec(info)?.[1]).toBe('1');
  });

  test('HEAD returns headers without a body', async () => {
    const [jpeg] = await attachmentsOf(21);
    const res = await fetch(`${base}/api/attachments/${jpeg?.id}/full`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe(String(JPEG_1X1.length));
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  test('missing files, non-images, unknown ids and bad variants are 404s', async () => {
    const [, missing] = await attachmentsOf(21);
    const [video] = await attachmentsOf(10);
    const cases: [string, string | null][] = [
      [`/api/attachments/${missing?.id}/full`, 'Attachment file not found'],
      [`/api/attachments/${missing?.id}/thumb`, 'Attachment file not found'],
      [`/api/attachments/${video?.id}/thumb`, 'No preview for this attachment'],
      ['/api/attachments/999999/thumb', 'Attachment not found'],
      ['/api/attachments/1/raw', null],
      ['/api/attachments/abc/thumb', null],
      ['/api/attachments/1/thumb/extra', null],
    ];
    for (const [path, error] of cases) {
      const { status, body } = await get<ApiError>(path);
      expect(status).toBe(404);
      if (error) expect(body.error).toBe(error);
    }
    const post = await fetch(`${base}/api/attachments/1/thumb`, { method: 'POST' });
    expect(post.status).toBe(405);
  });

  test('never serves a file outside the attachment roots, directly or through a symlink', async () => {
    const outside = join(tmp, 'outside.png');
    writeFileSync(outside, PNG_1X1);
    const link = join(attachmentsDir, 'link-to-outside.png');
    symlinkSync(outside, link);
    const { server } = serveModified((db) => {
      db.run("UPDATE attachments SET path = ?, preview_format = 'png' WHERE id = 1", [outside]);
      db.run("UPDATE attachments SET path = ?, preview_format = 'png' WHERE id = (SELECT id FROM attachments WHERE is_sticker = 1)", [link]);
      db.run("UPDATE attachments SET path = ?, preview_format = 'png' WHERE id = (SELECT max(id) FROM attachments)", [join(attachmentsDir, '..', 'outside.png')]);
    });
    try {
      const db = new Database(dbPath, { readonly: true });
      const stickerId = db.query<{ id: number }, []>('SELECT id FROM attachments WHERE is_sticker = 1').get()?.id;
      const lastId = db.query<{ id: number }, []>('SELECT max(id) AS id FROM attachments').get()?.id;
      db.close();
      for (const id of [1, stickerId, lastId]) {
        for (const variant of ['thumb', 'full']) {
          const res = await fetch(`${server.url}/api/attachments/${id}/${variant}`);
          expect(res.status).toBe(404);
          expect(((await res.json()) as ApiError).error).toBe('Attachment file not found');
        }
      }
    } finally {
      server.stop();
      rmSync(link, { force: true });
    }
  });

  test('a failed conversion is a 404 that does not leak the file path, and leaves no temp files', async () => {
    const { server, cacheDir } = serveModified(() => {}, {
      converter: async (src) => {
        throw new Error(`cannot read ${src}`);
      },
    });
    try {
      const res = await fetch(`${server.url}/api/attachments/1/thumb`);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toContain('Could not convert this image');
      expect(text).not.toContain(attachmentsDir);
      expect(readdirSync(cacheDir)).toEqual([]);
    } finally {
      server.stop();
    }
  });
});
