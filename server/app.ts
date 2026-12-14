// Request router: /api/* JSON endpoints, everything else static. Pure function of (db, options) so tests
// can mount it on an ephemeral port.

import type { Database } from 'bun:sqlite';
import { SQLiteError } from 'bun:sqlite';
import type { ParsedQuery, PartyKey, SearchResponse } from '../shared/api-types.ts';
import { DEFAULT_PREVIEW_CACHE_DIR, createAttachmentPreviews, type AttachmentPreviewOptions, type AttachmentPreviews } from './attachments.ts';
import { getChatMessages, getContext } from './context.ts';
import { HttpError, badRequest, boolParam, enumParam, intWithDefault, json, notFound, optionalInt } from './http.ts';
import { getChat, getHealth, getStats, listChats, listParties, partiesForKeys } from './parties.ts';
import { parseQuery } from './query-parser.ts';
import { runSearch } from './search.ts';
import { createStaticHandler } from './static.ts';
import { DEFAULT_TZ } from './tz.ts';

export interface AppOptions {
  db: Database;
  /** directory holding the built web app (served when it exists) */
  distDir: string;
  /** one line per request; defaults to console.log */
  log?: (line: string) => void;
  /**
   * Host names (lower-case, no port) accepted in addition to the loopback ones. Requests for any other
   * host get 421: binding to 127.0.0.1 keeps remote clients out, but not a browser that was DNS-rebound to
   * it, for which a same-origin fetch() of /api would otherwise read the owner's messages.
   */
  allowedHosts?: readonly string[];
  /** image previews (default: Messages' folders, cache in data/cache/attachments) */
  attachmentPreviews?: Partial<AttachmentPreviewOptions>;
}

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1'];

const MAX_LIMIT = 200;
/** Upper bound on explicit party keys per /api/parties?keys= lookup (the UI only ever asks for its chips). */
const MAX_PARTY_KEYS = 100;
const PARTY_KEY = /^(c|h):(\d{1,12})$/;

/** Comma-separated (and/or repeated) party keys from `party=` or `keys=`; anything else is a 400. */
function parsePartyKeys(params: URLSearchParams, name: 'party' | 'keys'): PartyKey[] {
  const keys: PartyKey[] = [];
  for (const raw of params.getAll(name)) {
    for (const piece of raw.split(',')) {
      const key = piece.trim();
      if (key === '') continue;
      const m = PARTY_KEY.exec(key);
      if (!m) throw badRequest(`Invalid "${name}" parameter`, `expected c:<id> or h:<id>, got "${key}"`);
      keys.push(`${m[1] as 'c' | 'h'}:${Number(m[2])}`);
    }
  }
  return keys;
}

function handleSearch(db: Database, params: URLSearchParams): Response {
  const started = performance.now();
  const q = params.get('q') ?? '';
  const tz = params.get('tz') || DEFAULT_TZ;
  let parsed: ParsedQuery;
  try {
    parsed = parseQuery(q, { tz });
  } catch (err) {
    // The parser bounds its own recursion; this is belt and braces so no query text can ever be a 500.
    if (err instanceof RangeError) throw badRequest('Could not parse query', 'query is too deeply nested');
    throw err;
  }
  const service = params.get('service')?.trim();
  const limit = intWithDefault(params, 'limit', 50, { min: 1, max: MAX_LIMIT });
  const offset = intWithDefault(params, 'offset', 0, { min: 0 });
  const result = runSearch(db, {
    parsed,
    party: parsePartyKeys(params, 'party'),
    chat: optionalInt(params, 'chat', { min: 0 }),
    from: enumParam(params, 'from', ['any', 'me', 'them'] as const, 'any'),
    after: optionalInt(params, 'after'),
    before: optionalInt(params, 'before'),
    kind: enumParam(params, 'kind', ['any', 'direct', 'group'] as const, 'any'),
    attachments: enumParam(params, 'attachments', ['any', 'yes', 'no'] as const, 'any'),
    service: service ? service : undefined,
    includeReactions: boolParam(params, 'includeReactions', false),
    sort: enumParam(params, 'sort', ['relevance', 'newest', 'oldest'] as const, 'relevance'),
    limit,
    offset,
  });
  const body: SearchResponse = {
    total: result.total,
    offset,
    limit,
    results: result.results,
    parsed,
    sort: result.sort,
    tookMs: Math.round((performance.now() - started) * 10) / 10,
  };
  return json(body);
}

function routeApi(db: Database, previews: AttachmentPreviews, req: Request, url: URL): Response | Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
  const { pathname, searchParams: params } = url;

  const preview = /^\/api\/attachments\/(\d{1,12})\/(thumb|full)$/.exec(pathname);
  if (preview) return previews.serve(Number(preview[1]), preview[2] as 'thumb' | 'full', req.method);

  if (pathname === '/api/health') return json(getHealth(db));
  if (pathname === '/api/stats') return json(getStats(db));
  if (pathname === '/api/parties') {
    if (params.has('keys')) {
      const keys = parsePartyKeys(params, 'keys');
      if (keys.length > MAX_PARTY_KEYS) {
        throw badRequest('Invalid "keys" parameter', `at most ${MAX_PARTY_KEYS} party keys per request`);
      }
      return json({ parties: partiesForKeys(db, keys) });
    }
    const limit = intWithDefault(params, 'limit', 20, { min: 1, max: 100 });
    return json({ parties: listParties(db, params.get('q') ?? '', limit) });
  }
  if (pathname === '/api/chats') {
    const limit = intWithDefault(params, 'limit', 20, { min: 1, max: 100 });
    return json({ chats: listChats(db, params.get('q') ?? '', limit) });
  }
  if (pathname === '/api/search') return handleSearch(db, params);

  const context = /^\/api\/messages\/(\d{1,12})\/context$/.exec(pathname);
  if (context) {
    const before = intWithDefault(params, 'before', 25, { min: 0, max: MAX_LIMIT });
    const after = intWithDefault(params, 'after', 25, { min: 0, max: MAX_LIMIT });
    return json(getContext(db, Number(context[1]), before, after));
  }
  const chatById = /^\/api\/chats\/(\d{1,12})$/.exec(pathname);
  if (chatById) {
    const chat = getChat(db, Number(chatById[1]));
    if (!chat) throw notFound('Chat not found');
    return json(chat);
  }
  const chatMessages = /^\/api\/chats\/(\d{1,12})\/messages$/.exec(pathname);
  if (chatMessages) {
    return json(
      getChatMessages(db, Number(chatMessages[1]), {
        before: optionalInt(params, 'before'),
        beforeId: optionalInt(params, 'beforeId', { min: 0 }),
        after: optionalInt(params, 'after'),
        afterId: optionalInt(params, 'afterId', { min: 0 }),
        limit: intWithDefault(params, 'limit', 50, { min: 1, max: MAX_LIMIT }),
      }),
    );
  }
  throw notFound();
}

function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) return err.toResponse();
  if (err instanceof SQLiteError && /fts5|unterminated string|syntax error/i.test(err.message)) {
    return badRequest('Could not parse query', err.message).toResponse();
  }
  // The request log captures the 500. An exception message or stack can contain search terms.
  return json({ error: 'Internal server error' }, 500);
}

export function createApp(opts: AppOptions): { fetch: (req: Request) => Promise<Response> } {
  const log = opts.log ?? ((line: string) => console.log(line));
  const serveStatic = createStaticHandler(opts.distDir);
  const previews = createAttachmentPreviews(opts.db, { cacheDir: DEFAULT_PREVIEW_CACHE_DIR, ...opts.attachmentPreviews });
  const allowedHosts = new Set([...LOOPBACK_HOSTS, ...(opts.allowedHosts ?? [])].map((h) => h.toLowerCase()));

  return {
    async fetch(req: Request): Promise<Response> {
      const started = performance.now();
      // Bun builds req.url from the Host header, so a Host that is not a valid authority (or an HTTP/1.0
      // request without one) makes new URL() throw: that is the client's fault, hence 400, not a 500.
      let url: URL | undefined;
      let res: Response;
      try {
        url = new URL(req.url);
      } catch {
        url = undefined;
      }
      if (url === undefined) {
        res = badRequest('Bad request', 'malformed request URL or Host header').toResponse();
      } else if (!allowedHosts.has(url.hostname.toLowerCase())) {
        res = json({ error: 'Invalid host' }, 421);
      } else {
        try {
          res = url.pathname === '/api' || url.pathname.startsWith('/api/') ? await routeApi(opts.db, previews, req, url) : serveStatic(req, url.pathname);
        } catch (err) {
          res = errorResponse(err);
        }
      }
      const ms = (performance.now() - started).toFixed(1);
      // Queries can include search terms and contact names. Never fall back to the raw request URL.
      const path = url?.pathname ?? '<malformed>';
      log(`${req.method} ${path.length > 300 ? `${path.slice(0, 300)}…` : path} ${res.status} ${ms}ms`);
      return res;
    },
  };
}
