// Typed fetch wrapper for the local search API. All requests are GET and same-origin (vite proxies /api in dev).
import type {
  ApiError,
  ChatSummary,
  ChatsResponse,
  ContextResponse,
  HealthResponse,
  MessagesPage,
  PartiesResponse,
  PartyKey,
  SearchParams,
  SearchResponse,
  StatsResponse,
} from '@shared/api-types';
import type { Filters } from './search-state';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly detail: string | undefined;
  readonly path: string;

  constructor(message: string, info: { status: number; detail?: string; path: string }) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = info.status;
    this.detail = info.detail;
    this.path = info.path;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** Short, human-readable message for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.detail ? `${err.message} — ${err.detail}` : err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}

type QueryValue = string | number | boolean | null | undefined;
type Query = Record<string, QueryValue>;

function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams();
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null || value === '') continue;
      params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

function isApiError(body: unknown): body is ApiError {
  return typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string';
}

async function get<T>(path: string, query?: Query, signal?: AbortSignal): Promise<T> {
  const url = buildUrl(path, query);
  let res: Response;
  try {
    res = await fetch(url, { signal, headers: { accept: 'application/json' } });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiRequestError('Could not reach the search server', {
      status: 0,
      detail: err instanceof Error ? err.message : undefined,
      path,
    });
  }

  if (!res.ok) {
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      // non-JSON error body (e.g. the dev proxy's 502 page)
    }
    if (isApiError(body)) {
      throw new ApiRequestError(body.error, { status: res.status, detail: body.detail, path });
    }
    const generic =
      res.status === 502 || res.status === 503 || res.status === 504
        ? 'The search server is not running'
        : `Request failed (${res.status})`;
    throw new ApiRequestError(generic, { status: res.status, path });
  }

  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiRequestError('The server returned an unreadable response', { status: res.status, path });
  }
}

export const TIME_ZONE: string = Intl.DateTimeFormat().resolvedOptions().timeZone;

export const PAGE_SIZE = 50;
export const CONTEXT_WINDOW = 25;

/** Map UI filter state to the wire-level search parameters (defaults omitted). */
export function toSearchParams(f: Filters, offset: number, limit = PAGE_SIZE): SearchParams {
  const params: SearchParams = { tz: TIME_ZONE, limit, offset };
  const q = f.q.trim();
  if (q) params.q = q;
  if (f.party.length) params.party = f.party;
  if (f.chat !== null) params.chat = f.chat;
  if (f.from !== 'any') params.from = f.from;
  if (f.after !== null) params.after = f.after;
  if (f.before !== null) params.before = f.before;
  if (f.kind !== 'any') params.kind = f.kind;
  if (f.attachments !== 'any') params.attachments = f.attachments;
  if (f.reactions) params.includeReactions = true;
  if (f.sort !== null) params.sort = f.sort;
  return params;
}

function searchParamsToQuery(p: SearchParams): Query {
  return {
    q: p.q,
    tz: p.tz,
    party: p.party?.join(','),
    chat: p.chat,
    from: p.from,
    after: p.after,
    before: p.before,
    kind: p.kind,
    attachments: p.attachments,
    service: p.service,
    includeReactions: p.includeReactions ? 1 : undefined,
    sort: p.sort,
    limit: p.limit,
    offset: p.offset,
  };
}

export const api = {
  health: (signal?: AbortSignal) => get<HealthResponse>('/api/health', undefined, signal),

  stats: (signal?: AbortSignal) => get<StatsResponse>('/api/stats', undefined, signal),

  parties: (q: string, limit = 20, signal?: AbortSignal) =>
    get<PartiesResponse>('/api/parties', { q, limit }, signal),

  chats: (q: string, limit = 20, signal?: AbortSignal) => get<ChatsResponse>('/api/chats', { q, limit }, signal),

  /** Labels for explicit party keys (chips restored from the URL); unknown keys are simply absent. */
  partiesByKeys: (keys: PartyKey[], signal?: AbortSignal) =>
    get<PartiesResponse>('/api/parties', { keys: keys.join(',') }, signal),

  chat: (chatId: number, signal?: AbortSignal) => get<ChatSummary>(`/api/chats/${chatId}`, undefined, signal),

  search: (filters: Filters, offset: number, signal?: AbortSignal) =>
    get<SearchResponse>('/api/search', searchParamsToQuery(toSearchParams(filters, offset)), signal),

  context: (messageId: number, signal?: AbortSignal) =>
    get<ContextResponse>(
      `/api/messages/${messageId}/context`,
      { before: CONTEXT_WINDOW, after: CONTEXT_WINDOW },
      signal,
    ),

  chatMessages: (
    chatId: number,
    page: { before?: number; after?: number; limit?: number },
    signal?: AbortSignal,
  ) => get<MessagesPage>(`/api/chats/${chatId}/messages`, { ...page, limit: page.limit ?? PAGE_SIZE }, signal),
};
