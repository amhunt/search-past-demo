// Shared request/response types for the search-past API.
// Imported by both server/ and web/. Keep this file framework-free (types + tiny pure helpers only).

export type PartyKey = `c:${number}` | `h:${number}`;

export type Direction = 'any' | 'me' | 'them';
export type ChatKind = 'any' | 'direct' | 'group';
export type AttachmentFilter = 'any' | 'yes' | 'no';
export type SortMode = 'relevance' | 'newest' | 'oldest';
export type HasKind = 'attachment' | 'image' | 'video' | 'audio' | 'link';

/** Output of server/query-parser.ts, also echoed back to the client in SearchResponse.parsed. */
export interface ParsedQuery {
  /** Fully quoted FTS5 MATCH expression for the positive part, or null when the query has no positive text. */
  ftsMatch: string | null;
  /** FTS5 MATCH expression for exclusions when there is no positive text (applied as NOT IN). */
  excludeMatch: string | null;
  /** Plain positive terms/phrases, for display and client-side highlight fallback. */
  terms: string[];
  filters: ParsedFilters;
  warnings: string[];
}

export interface ParsedFilters {
  from?: 'me' | 'them';
  /** from:<name> — sender name/handle substring (case/diacritic-insensitive); several values mean any of them. */
  fromName?: string[];
  /** with:/contact:<name> — conversation includes this person; several values must ALL be in the conversation. */
  withName?: string[];
  /** in:<title> — conversation title substring; several values must ALL be in the title. */
  inChat?: string[];
  /** unix seconds, inclusive lower bound */
  after?: number;
  /** unix seconds, exclusive upper bound */
  before?: number;
  kind?: 'direct' | 'group';
  has?: HasKind[];
  service?: string[];
}

export interface PartySummary {
  key: PartyKey;
  name: string;
  /** 'contact' when backed by an AddressBook record, 'handle' for an unmatched phone/email */
  type: 'contact' | 'handle';
  /** formatted handles belonging to this party (1 for a handle party) */
  handles: string[];
  messageCount: number;
  lastDate: number | null;
}

export interface ChatSummary {
  id: number;
  title: string;
  isGroup: boolean;
  participantCount: number;
  messageCount: number;
  lastDate: number | null;
  service: string | null;
}

export interface AttachmentSummary {
  id: number;
  name: string | null;
  mimeType: string | null;
  uti: string | null;
  totalBytes: number | null;
  isSticker: boolean;
  /** true when an image preview is available at /api/attachments/:id/thumb and /full */
  preview: boolean;
}

export interface Sender {
  isMe: boolean;
  name: string; // "You" when isMe
  handleId: number | null;
  contactId: number | null;
}

export interface Reaction {
  kind: string; // love | like | dislike | laugh | emphasize | question | emoji (+ '-removed')
  emoji: string | null;
  sender: Sender;
}

export interface MessageView {
  id: number;
  guid: string;
  chatId: number | null;
  date: number; // unix seconds, 0 = unknown
  sender: Sender;
  text: string | null;
  service: string | null;
  isSystem: boolean;
  isReaction: boolean;
  reactionKind: string | null;
  replyToGuid: string | null;
  isEdited: boolean;
  attachments: AttachmentSummary[];
  reactions?: Reaction[];
}

export interface SearchHit extends MessageView {
  chat: { id: number | null; title: string; isGroup: boolean };
  /** text with \u0001 … \u0002 around matched spans; "…" marks truncation */
  snippet: string;
}

export interface SearchParams {
  q?: string;
  tz?: string;
  party?: PartyKey[];
  chat?: number;
  from?: Direction;
  after?: number;
  before?: number;
  kind?: ChatKind;
  attachments?: AttachmentFilter;
  service?: string;
  includeReactions?: boolean;
  sort?: SortMode;
  limit?: number;
  offset?: number;
}

export interface SearchResponse {
  total: number;
  offset: number;
  limit: number;
  results: SearchHit[];
  parsed: ParsedQuery;
  /** the sort actually applied: `relevance` falls back to `newest` when the query has no FTS text */
  sort: SortMode;
  tookMs: number;
}

export interface PartiesResponse {
  parties: PartySummary[];
}

export interface ChatsResponse {
  chats: ChatSummary[];
}

export interface ContextResponse {
  chat: { id: number | null; title: string; isGroup: boolean; participants: PartySummary[] };
  anchorId: number;
  messages: MessageView[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

export interface MessagesPage {
  messages: MessageView[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

export interface HealthResponse {
  ok: boolean;
  messageCount: number;
  builtAt: string | null;
  minDate: number | null;
  maxDate: number | null;
  schemaVersion: string | null;
}

export interface StatsResponse {
  totalMessages: number;
  totalChats: number;
  totalParties: number;
  minDate: number | null;
  maxDate: number | null;
  perYear: { year: number; sent: number; received: number }[];
  topParties: PartySummary[];
}

export interface ApiError {
  error: string;
  detail?: string;
}

export const SNIPPET_START = '\u0001';
export const SNIPPET_END = '\u0002';
