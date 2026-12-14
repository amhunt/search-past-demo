// Conversation context around a message, and date-paginated pages of a chat.

import type { Database } from 'bun:sqlite';
import type { ContextResponse, MessageView, MessagesPage, Reaction } from '../shared/api-types.ts';
import { notFound } from './http.ts';
import { MESSAGE_COLUMNS, loadAttachments, senderOf, toMessageView } from './messages.ts';
import type { Binding, MessageRow } from './messages.ts';
import { getChat, partiesForHandles } from './parties.ts';

const FROM_MESSAGES = 'FROM messages m LEFT JOIN handles h ON h.id = m.handle_id';

interface Scope {
  where: string;
  params: Binding[];
}

/** Which messages count as "the same conversation" as the anchor. */
function scopeFor(anchor: MessageRow): Scope {
  if (anchor.chat_id !== null) return { where: 'm.chat_id = ?', params: [anchor.chat_id] };
  if (anchor.handle_id !== null) return { where: 'm.handle_id = ?', params: [anchor.handle_id] };
  return { where: 'm.id = ?', params: [anchor.id] };
}

/**
 * `(date, id)` tuple comparison; without an id only the date is compared. Leads with a date range
 * (`date <= ? AND (date < ? OR id < ?)`) rather than the `date < ? OR (date = ? AND id < ?)` form: with
 * bound parameters SQLite only turns the former into a range on the (chat_id, date) index, so the scan stops
 * after LIMIT rows instead of walking the chat from one end to the cursor.
 */
function cursorClause(op: '<' | '>', date: number, id: number | undefined, params: Binding[]): string {
  if (id === undefined) {
    params.push(date);
    return `m.date ${op} ?`;
  }
  params.push(date, date, id);
  return `(m.date ${op}= ? AND (m.date ${op} ? OR m.id ${op} ?))`;
}

/** Complement of cursorClause(op, …), also as a sargable range: `NOT (…)` defeats the index. */
function notCursorClause(op: '<' | '>', date: number, id: number | undefined, params: Binding[]): string {
  const inv = op === '<' ? '>' : '<';
  if (id === undefined) {
    params.push(date);
    return `m.date ${inv}= ?`;
  }
  params.push(date, date, id);
  return `(m.date ${inv}= ? AND (m.date ${inv} ? OR m.id ${inv}= ?))`;
}

function fetchRows(db: Database, where: string, order: string, params: Binding[], limit: number): MessageRow[] {
  return db
    .query<MessageRow, Binding[]>(`SELECT ${MESSAGE_COLUMNS} ${FROM_MESSAGES} WHERE ${where} ORDER BY ${order} LIMIT ?`)
    .all(...params, limit);
}

function exists(db: Database, where: string, params: Binding[]): boolean {
  return db.query<{ x: number }, Binding[]>(`SELECT 1 AS x FROM messages m WHERE ${where} LIMIT 1`).get(...params) !== null;
}

interface ReactionRow extends MessageRow {
  associated_guid: string | null;
}

/** Reactions whose target guid is in the loaded window, grouped by target guid, in one statement. */
function loadReactions(db: Database, guids: string[]): Map<string, Reaction[]> {
  const map = new Map<string, Reaction[]>();
  if (guids.length === 0) return map;
  const rows = db
    .query<ReactionRow, [string]>(
      `SELECT ${MESSAGE_COLUMNS}, m.associated_guid ${FROM_MESSAGES}
       WHERE m.is_reaction = 1 AND m.associated_guid IN (SELECT value FROM json_each(?))
       ORDER BY m.date, m.id`,
    )
    .all(JSON.stringify(guids));
  for (const row of rows) {
    if (row.associated_guid === null) continue;
    const list = map.get(row.associated_guid) ?? [];
    list.push({ kind: row.reaction_kind ?? 'unknown', emoji: row.reaction_emoji, sender: senderOf(row) });
    map.set(row.associated_guid, list);
  }
  return map;
}

/** Converts rows to MessageViews with attachments and folded reactions (two batched statements). */
function toViews(db: Database, rows: MessageRow[]): MessageView[] {
  const attachments = loadAttachments(
    db,
    rows.map((r) => r.id),
  );
  const reactions = loadReactions(
    db,
    rows.map((r) => r.guid),
  );
  return rows.map((row) => ({
    ...toMessageView(row, attachments.get(row.id) ?? []),
    reactions: reactions.get(row.guid) ?? [],
  }));
}

/**
 * The message to anchor the window on. A reaction (tapback) hit is re-anchored on its target message: the
 * window only ever lists normal messages, with reactions folded under their targets, so anchoring on the
 * reaction row itself would leave nothing to outline or scroll to. When the target is not in the index
 * (chat.db can reference deleted messages) the reaction row stays the anchor.
 */
function resolveAnchor(db: Database, id: number): MessageRow {
  const anchor = db
    .query<ReactionRow, [number]>(`SELECT ${MESSAGE_COLUMNS}, m.associated_guid ${FROM_MESSAGES} WHERE m.id = ?`)
    .get(id);
  if (!anchor) throw notFound(`Message ${id} not found`);
  if (anchor.is_reaction !== 1 || anchor.associated_guid === null) return anchor;
  const target = db
    .query<MessageRow, [string]>(`SELECT ${MESSAGE_COLUMNS} ${FROM_MESSAGES} WHERE m.guid = ? AND m.is_reaction = 0 LIMIT 1`)
    .get(anchor.associated_guid);
  return target ?? anchor;
}

export function getContext(db: Database, id: number, before: number, after: number): ContextResponse {
  const anchor = resolveAnchor(db, id);

  const scope = scopeFor(anchor);
  const base = `${scope.where} AND m.is_reaction = 0`;

  const earlierParams: Binding[] = [...scope.params];
  const earlierWhere = `${base} AND ${cursorClause('<', anchor.date, anchor.id, earlierParams)}`;
  const earlier = fetchRows(db, earlierWhere, 'm.date DESC, m.id DESC', earlierParams, before + 1);

  const laterParams: Binding[] = [...scope.params];
  const laterWhere = `${base} AND ${cursorClause('>', anchor.date, anchor.id, laterParams)}`;
  const later = fetchRows(db, laterWhere, 'm.date ASC, m.id ASC', laterParams, after + 1);

  const rows = [...earlier.slice(0, before).reverse(), anchor, ...later.slice(0, after)];
  const messages = toViews(db, rows);

  let chat: ContextResponse['chat'];
  if (anchor.chat_id !== null) {
    const summary = getChat(db, anchor.chat_id);
    const handleIds = db
      .query<{ handle_id: number }, [number]>('SELECT handle_id FROM chat_participants WHERE chat_id = ? ORDER BY handle_id')
      .all(anchor.chat_id)
      .map((r) => r.handle_id);
    chat = {
      id: anchor.chat_id,
      title: summary?.title ?? anchor.sender_name ?? `Chat ${anchor.chat_id}`,
      isGroup: summary?.isGroup ?? false,
      participants: partiesForHandles(db, handleIds),
    };
  } else {
    chat = {
      id: null,
      title: anchor.sender_name ?? 'Unknown conversation',
      isGroup: false,
      participants: anchor.handle_id === null ? [] : partiesForHandles(db, [anchor.handle_id]),
    };
  }

  return {
    chat,
    anchorId: anchor.id,
    messages,
    hasMoreBefore: earlier.length > before,
    hasMoreAfter: later.length > after,
  };
}

export interface ChatPageOptions {
  /** exclusive upper bound (unix seconds); with `beforeId`, a (date, id) cursor */
  before?: number;
  beforeId?: number;
  /** exclusive lower bound (unix seconds); with `afterId`, a (date, id) cursor */
  after?: number;
  afterId?: number;
  limit: number;
}

/**
 * A page of a chat's messages ordered oldest → newest.
 *  - `before` only: the `limit` messages just before the cursor ("load earlier")
 *  - `after` only / both: the `limit` messages just after the cursor ("load later")
 *  - neither: the latest `limit` messages
 */
export function getChatMessages(db: Database, chatId: number, opts: ChatPageOptions): MessagesPage {
  if (!getChat(db, chatId)) throw notFound(`Chat ${chatId} not found`);
  const base = 'm.chat_id = ? AND m.is_reaction = 0';
  const { limit } = opts;

  let rows: MessageRow[];
  let hasMoreBefore: boolean;
  let hasMoreAfter: boolean;

  if (opts.before !== undefined && opts.after === undefined) {
    const params: Binding[] = [chatId];
    const where = `${base} AND ${cursorClause('<', opts.before, opts.beforeId, params)}`;
    const page = fetchRows(db, where, 'm.date DESC, m.id DESC', params, limit + 1);
    rows = page.slice(0, limit).reverse();
    hasMoreBefore = page.length > limit;
    const afterParams: Binding[] = [chatId];
    const afterWhere = `${base} AND ${notCursorClause('<', opts.before, opts.beforeId, afterParams)}`;
    hasMoreAfter = exists(db, afterWhere, afterParams);
  } else if (opts.after !== undefined) {
    const params: Binding[] = [chatId];
    let where = `${base} AND ${cursorClause('>', opts.after, opts.afterId, params)}`;
    if (opts.before !== undefined) where += ` AND ${cursorClause('<', opts.before, opts.beforeId, params)}`;
    const page = fetchRows(db, where, 'm.date ASC, m.id ASC', params, limit + 1);
    rows = page.slice(0, limit);
    hasMoreAfter = page.length > limit;
    if (!hasMoreAfter && opts.before !== undefined) {
      const beyondParams: Binding[] = [chatId];
      hasMoreAfter = exists(db, `${base} AND ${notCursorClause('<', opts.before, opts.beforeId, beyondParams)}`, beyondParams);
    }
    const beforeParams: Binding[] = [chatId];
    hasMoreBefore = exists(db, `${base} AND ${notCursorClause('>', opts.after, opts.afterId, beforeParams)}`, beforeParams);
  } else {
    const page = fetchRows(db, base, 'm.date DESC, m.id DESC', [chatId], limit + 1);
    rows = page.slice(0, limit).reverse();
    hasMoreBefore = page.length > limit;
    hasMoreAfter = false;
  }

  return { messages: toViews(db, rows), hasMoreBefore, hasMoreAfter };
}
