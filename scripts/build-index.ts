#!/usr/bin/env bun
// Build data/search.db — the index served by server/ — from:
//   - data/chat-snapshot.db     a read-only copy of ~/Library/Messages/chat.db
//   - the macOS AddressBook     (scratch copies opened read-only; see contacts.ts)
// The output is written to data/search.db.tmp and renamed over data/search.db atomically, so a failed build
// never leaves a half-written index behind. Idempotent: `bun run build-index`.
//
// Privacy: this script prints counts, ids, lengths and percentages only — never message text, names,
// phone numbers or emails.

import { Database } from 'bun:sqlite';
import { chmodSync, closeSync, existsSync, openSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { expandHome, isInsideRoots, messagesAttachmentRoots, previewFormatOf } from '../shared/attachments.ts';
import { foldName } from '../shared/fold.ts';
import { formatHandle, normalizeHandle } from '../shared/normalize.ts';
import { appleDateSql, attachmentName, chatTitle } from './build-helpers.ts';
import { ContactMatcher } from './contact-matcher.ts';
import { loadContacts } from './contacts.ts';
import { createLogger, formatCount, formatPct, type Logger } from './log.ts';
import { isEmojiReaction, isReactionType, reactionKind, stripAssociatedGuid } from './reactions.ts';
import { SCHEMA_INDEXES_SQL, SCHEMA_TABLES_SQL, SCHEMA_VERSION } from './schema.ts';
import { cleanText, decodeAttributedBody, extractMessageText } from './typedstream.ts';
import { reportVerification, verifyDecoder, type DecoderVerification } from './verify-decoder.ts';

const ROOT = resolve(import.meta.dir, '..');
const DATA_DIR = join(ROOT, 'data');
const PATHS = {
  snapshot: join(DATA_DIR, 'chat-snapshot.db'),
  legacy: join(DATA_DIR, 'messages_search.db'),
  output: join(DATA_DIR, 'search.db'),
  tmp: join(DATA_DIR, 'search.db.tmp'),
  addressBookTmp: join(DATA_DIR, 'tmp-addressbook'),
} as const;

const BATCH_SIZE = 10_000;
const PROGRESS_EVERY = 50_000;
const TOP_HANDLES_FOR_MATCH_CHECK = 50;
const TOP_HANDLES_MATCH_MIN = 30;
const SIDECAR_SUFFIXES = ['-journal', '-wal', '-shm'] as const;

// ---------------------------------------------------------------------------------------------------------
// Row shapes read from the snapshot
// ---------------------------------------------------------------------------------------------------------

interface SourceHandleRow {
  id: number;
  raw: string;
  service: string | null;
}

interface SourceChatRow {
  id: number;
  guid: string | null;
  style: number | null;
  identifier: string | null;
  service: string | null;
  displayName: string | null;
}

interface ChatHandleRow {
  chatId: number;
  handleId: number;
}

interface MessageChatRow {
  messageId: number;
  chatId: number;
}

interface SourceAttachmentRow {
  attachmentId: number;
  messageId: number;
  transferName: string | null;
  filename: string | null;
  mimeType: string | null;
  uti: string | null;
  totalBytes: number | null;
  isSticker: number | null;
}

interface SourceMessageRow {
  id: number;
  guid: string;
  text: string | null;
  attributedBody: Uint8Array | null;
  handleId: number | null;
  isFromMe: number | null;
  date: number;
  dateRead: number | null;
  dateDelivered: number | null;
  service: string | null;
  itemType: number | null;
  isSystemMessage: number | null;
  associatedMessageType: number | null;
  associatedMessageGuid: string | null;
  associatedMessageEmoji: string | null;
  threadOriginatorGuid: string | null;
  dateEdited: number | null;
  isAudioMessage: number | null;
}

interface MessageParams {
  [key: string]: string | number | null;
  $id: number;
  $guid: string;
  $chat_id: number | null;
  $handle_id: number | null;
  $is_from_me: number;
  $date: number;
  $date_read: number | null;
  $date_delivered: number | null;
  $text: string | null;
  $service: string | null;
  $item_type: number;
  $is_system: number;
  $is_reaction: number;
  $reaction_kind: string | null;
  $reaction_emoji: string | null;
  $associated_guid: string | null;
  $reply_to_guid: string | null;
  $is_edited: number;
  $has_attachment: number;
  $attachment_count: number;
  $is_audio: number;
}

interface CountRow {
  n: number;
}

// ---------------------------------------------------------------------------------------------------------
// Build state
// ---------------------------------------------------------------------------------------------------------

interface HandleInfo {
  displayName: string;
  contactId: number | null;
}

interface ContactStats {
  count: number;
  stores: number;
  names: Map<number, string>;
  matcher: ContactMatcher;
}

interface HandleStats {
  count: number;
  matched: number;
  matchedViaSuffix: number;
  info: Map<number, HandleInfo>;
}

interface ChatStats {
  count: number;
  groups: number;
  participantRows: number;
  skippedParticipants: number;
  chatByMessage: Map<number, number>;
  multiChatMessages: number;
}

interface AttachmentStats {
  rows: number;
  duplicatesDropped: number;
  /** image attachments whose file exists inside the Messages folders (shown as previews) */
  previewable: number;
  /** image attachments whose file is missing or outside the Messages folders (shown as placeholders) */
  imagesWithoutFile: number;
  countsByMessage: Map<number, number>;
}

interface MessageStats {
  total: number;
  withText: number;
  fromTextColumn: number;
  bothPresent: number;
  bothDiffer: number;
  bodyDecodeFailed: number;
  reactions: number;
  system: number;
  orphans: number;
  nullHandle: number;
  unknownHandle: number;
  replies: number;
  edited: number;
  audio: number;
  withAttachments: number;
}

interface Build {
  src: Database;
  out: Database;
  log: Logger;
}

// ---------------------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------------------

/** Path for log lines: relative to the repo when inside it, otherwise with the home directory as "~". */
function displayPath(path: string): string {
  const rel = relative(ROOT, path);
  if (!rel.startsWith('..')) return rel;
  return path.startsWith(homedir()) ? `~${path.slice(homedir().length)}` : path;
}

function removeWithSidecars(path: string): void {
  rmSync(path, { force: true });
  for (const suffix of SIDECAR_SUFFIXES) rmSync(`${path}${suffix}`, { force: true });
}

function createOutput(path: string): Database {
  // Create the scratch file owner-only before SQLite opens it (SQLite would apply the umask, typically 0644).
  // It holds decoded private messages from the first batch on, and an interrupted build leaves it behind.
  closeSync(openSync(path, 'w', 0o600));
  const out = new Database(path);
  // page_size must be set before the first table exists; the fast-but-unsafe settings are for the build only
  // (the file is a scratch .tmp until the final rename) and journal_mode is switched back to DELETE at the end.
  out.exec('PRAGMA page_size = 4096');
  out.exec('PRAGMA journal_mode = MEMORY');
  out.exec('PRAGMA synchronous = OFF');
  out.exec('PRAGMA temp_store = MEMORY');
  out.exec('PRAGMA cache_size = -262144');
  out.exec(SCHEMA_TABLES_SQL);
  return out;
}

function importContacts({ out, log }: Build): ContactStats {
  const result = loadContacts({ tempDir: PATHS.addressBookTmp });
  for (const w of result.warnings) log.warn(w);
  for (const s of result.sources) {
    const unnamed = s.unnamed > 0 ? `, ${s.unnamed} without a usable name skipped` : '';
    log.log(`  AddressBook store ${displayPath(s.path)}: ${s.records} contacts, ${s.phones} phones, ${s.emails} emails${unnamed}`);
  }

  const insert = out.prepare<void, [number, string, string, string | null, string | null, string | null, string | null]>(
    'INSERT INTO contacts (id, display_name, display_name_folded, first_name, last_name, organization, nickname) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const names = new Map<number, string>();
  const matchable = result.contacts.map((c, index) => ({ id: index + 1, phones: c.phones, emails: c.emails }));
  out.transaction(() => {
    result.contacts.forEach((c, index) => {
      const id = index + 1;
      insert.run(id, c.displayName, foldName(c.displayName), c.firstName, c.lastName, c.organization, c.nickname);
      names.set(id, c.displayName);
    });
  })();

  const matcher = new ContactMatcher(matchable);
  const ms = matcher.stats();
  log.log(
    `contacts: ${formatCount(result.contacts.length)} from ${result.sources.length} store(s); ` +
      `${ms.exactKeys} distinct handle keys (${ms.conflictingKeys} shared by several contacts), ` +
      `${ms.suffixKeys} last-10-digit keys (${ms.ambiguousSuffixKeys} ambiguous)`,
  );
  return { count: result.contacts.length, stores: result.sources.length, names, matcher };
}

function importHandles({ src, out, log }: Build, contacts: ContactStats): HandleStats {
  const rows = src.query<SourceHandleRow, []>('SELECT ROWID AS id, id AS raw, service FROM handle ORDER BY ROWID').all();
  const insert = out.prepare<void, [number, string, string, string, string | null, number | null, string, string]>(
    'INSERT INTO handles (id, raw, normalized, kind, service, contact_id, display_name, display_name_folded) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const info = new Map<number, HandleInfo>();
  let matched = 0;
  let matchedViaSuffix = 0;
  out.transaction(() => {
    for (const row of rows) {
      const { normalized, kind } = normalizeHandle(row.raw);
      const match = contacts.matcher.match(normalized, kind);
      const contactName = match ? contacts.names.get(match.contactId) : undefined;
      const fallback = formatHandle(normalized, kind) || row.raw.trim() || `handle ${row.id}`;
      const displayName = contactName ?? fallback;
      if (match) {
        matched++;
        if (match.via === 'suffix') matchedViaSuffix++;
      }
      insert.run(row.id, row.raw, normalized || row.raw.trim(), kind, row.service, match?.contactId ?? null, displayName, foldName(displayName));
      info.set(row.id, { displayName, contactId: match?.contactId ?? null });
    }
  })();
  log.log(
    `handles: ${formatCount(rows.length)}; matched to a contact ${formatCount(matched)} ` +
      `(${formatPct(matched, rows.length)}; ${matchedViaSuffix} via last-10-digit fallback)`,
  );
  return { count: rows.length, matched, matchedViaSuffix, info };
}

function importChats({ src, out, log }: Build, handles: HandleStats): ChatStats {
  const chats = src
    .query<SourceChatRow, []>(
      'SELECT ROWID AS id, guid, style, chat_identifier AS identifier, service_name AS service, display_name AS displayName FROM chat ORDER BY ROWID',
    )
    .all();
  const joins = src
    .query<ChatHandleRow, []>('SELECT chat_id AS chatId, handle_id AS handleId FROM chat_handle_join ORDER BY chat_id, handle_id')
    .all();

  const participants = new Map<number, number[]>();
  let skippedParticipants = 0;
  for (const { chatId, handleId } of joins) {
    if (!handles.info.has(handleId)) {
      skippedParticipants++;
      continue;
    }
    const list = participants.get(chatId);
    if (list) list.push(handleId);
    else participants.set(chatId, [handleId]);
  }

  const insertChat = out.prepare<void, [number, string | null, string, number, string | null, string, string, string | null, number]>(
    'INSERT INTO chats (id, guid, identifier, is_group, display_name, title, title_folded, service, participant_count, message_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
  );
  const insertParticipant = out.prepare<void, [number, number]>('INSERT OR IGNORE INTO chat_participants (chat_id, handle_id) VALUES (?, ?)');

  let groups = 0;
  let participantRows = 0;
  out.transaction(() => {
    for (const chat of chats) {
      const handleIds = participants.get(chat.id) ?? [];
      const names = handleIds.map((h) => handles.info.get(h)?.displayName ?? '');
      const identifier = chat.identifier?.trim() || chat.guid?.trim() || `chat ${chat.id}`;
      const isGroup = chat.style === 43 ? 1 : 0;
      groups += isGroup;
      const title = chatTitle(chat.displayName, names, identifier);
      insertChat.run(chat.id, chat.guid, identifier, isGroup, cleanText(chat.displayName), title, foldName(title), chat.service, handleIds.length);
      for (const handleId of handleIds) {
        insertParticipant.run(chat.id, handleId);
        participantRows++;
      }
    }
  })();

  // message → chat (lowest chat ROWID when a message is joined to several chats)
  const chatByMessage = new Map<number, number>();
  let multiChatMessages = 0;
  const links = src
    .query<MessageChatRow & { n: number }, []>('SELECT message_id AS messageId, min(chat_id) AS chatId, count(*) AS n FROM chat_message_join GROUP BY message_id')
    .all();
  for (const link of links) {
    chatByMessage.set(link.messageId, link.chatId);
    if (link.n > 1) multiChatMessages++;
  }

  log.log(
    `chats: ${formatCount(chats.length)} (${formatCount(groups)} groups); ${formatCount(participantRows)} participant rows` +
      (skippedParticipants ? ` (${skippedParticipants} referencing unknown handles skipped)` : '') +
      `; ${formatCount(chatByMessage.size)} messages linked to a chat (${multiChatMessages} linked to several → lowest chat id)`,
  );
  return { count: chats.length, groups, participantRows, skippedParticipants, chatByMessage, multiChatMessages };
}

function importAttachments({ src, out, log }: Build): AttachmentStats {
  const rows = src
    .query<SourceAttachmentRow, []>(
      `SELECT a.ROWID AS attachmentId, j.message_id AS messageId, a.transfer_name AS transferName, a.filename,
              a.mime_type AS mimeType, a.uti, a.total_bytes AS totalBytes, a.is_sticker AS isSticker
         FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id
        ORDER BY j.message_id, a.ROWID`,
    )
    .all();
  const insert = out.prepare<
    void,
    [number, number, string | null, string | null, string | null, number | null, number, string | null, string | null]
  >(
    `INSERT OR IGNORE INTO attachments (id, message_id, name, mime_type, uti, total_bytes, is_sticker, path, preview_format)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const home = homedir();
  const roots = messagesAttachmentRoots(home);
  let inserted = 0;
  let previewable = 0;
  let imagesWithoutFile = 0;
  out.transaction(() => {
    for (const a of rows) {
      const path = a.filename?.trim() ? resolve(expandHome(a.filename.trim(), home)) : null;
      const format = previewFormatOf(path ?? a.transferName, a.mimeType, a.uti);
      // Only stat image files; previews are limited to files inside the Messages folders.
      const preview = format !== null && path !== null && isInsideRoots(path, roots) && isFile(path) ? format : null;
      const changes = insert.run(
        a.attachmentId,
        a.messageId,
        attachmentName(a.transferName, a.filename),
        a.mimeType,
        a.uti,
        a.totalBytes,
        a.isSticker ? 1 : 0,
        path,
        preview,
      );
      inserted += changes.changes;
      if (changes.changes === 0 || format === null) continue;
      if (preview) previewable++;
      else imagesWithoutFile++;
    }
  })();
  const countsByMessage = new Map<number, number>();
  for (const row of out.query<{ messageId: number; n: number }, []>('SELECT message_id AS messageId, count(*) AS n FROM attachments GROUP BY message_id').all()) {
    countsByMessage.set(row.messageId, row.n);
  }
  const duplicatesDropped = rows.length - inserted;
  log.log(
    `attachments: ${formatCount(inserted)} on ${formatCount(countsByMessage.size)} messages` +
      (duplicatesDropped ? ` (${duplicatesDropped} join rows reused an attachment already attached to another message; kept the first)` : ''),
  );
  log.log(`attachment previews: ${formatCount(previewable)} images on disk; ${formatCount(imagesWithoutFile)} images missing their file`);
  return { rows: inserted, duplicatesDropped, previewable, imagesWithoutFile, countsByMessage };
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function importMessages(build: Build, handles: HandleStats, chats: ChatStats, attachments: AttachmentStats): MessageStats {
  const { src, out, log } = build;
  const total = src.query<CountRow, []>('SELECT count(*) AS n FROM message').get()?.n ?? 0;
  const select = src.query<SourceMessageRow, [number, number]>(
    `SELECT ROWID AS id, guid, text, attributedBody, handle_id AS handleId, is_from_me AS isFromMe,
            ${appleDateSql('date', '0')} AS date,
            ${appleDateSql('date_read', 'NULL')} AS dateRead,
            ${appleDateSql('date_delivered', 'NULL')} AS dateDelivered,
            service, item_type AS itemType, is_system_message AS isSystemMessage,
            associated_message_type AS associatedMessageType, associated_message_guid AS associatedMessageGuid,
            associated_message_emoji AS associatedMessageEmoji, thread_originator_guid AS threadOriginatorGuid,
            date_edited AS dateEdited, is_audio_message AS isAudioMessage
       FROM message WHERE ROWID > ? ORDER BY ROWID LIMIT ?`,
  );
  const insert = out.prepare<void, MessageParams>(
    `INSERT INTO messages (id, guid, chat_id, handle_id, is_from_me, date, date_read, date_delivered, text, service,
                           item_type, is_system, is_reaction, reaction_kind, reaction_emoji, associated_guid,
                           reply_to_guid, is_edited, has_attachment, attachment_count, is_audio)
     VALUES ($id, $guid, $chat_id, $handle_id, $is_from_me, $date, $date_read, $date_delivered, $text, $service,
             $item_type, $is_system, $is_reaction, $reaction_kind, $reaction_emoji, $associated_guid,
             $reply_to_guid, $is_edited, $has_attachment, $attachment_count, $is_audio)`,
  );

  const stats: MessageStats = {
    total: 0,
    withText: 0,
    fromTextColumn: 0,
    bothPresent: 0,
    bothDiffer: 0,
    bodyDecodeFailed: 0,
    reactions: 0,
    system: 0,
    orphans: 0,
    nullHandle: 0,
    unknownHandle: 0,
    replies: 0,
    edited: 0,
    audio: 0,
    withAttachments: 0,
  };

  const toParams = (row: SourceMessageRow): MessageParams => {
    const assocType = row.associatedMessageType ?? 0;
    const reaction = isReactionType(assocType);
    const itemType = row.itemType ?? 0;
    const system = itemType !== 0 || row.isSystemMessage === 1;
    const text = extractMessageText(row.text, row.attributedBody);
    const chatId = chats.chatByMessage.get(row.id) ?? null;
    const attachmentCount = attachments.countsByMessage.get(row.id) ?? 0;

    let handleId: number | null = null;
    if (row.handleId !== null && row.handleId > 0) {
      if (handles.info.has(row.handleId)) handleId = row.handleId;
      else stats.unknownHandle++;
    }

    stats.total++;
    if (text !== null) stats.withText++;
    if (cleanText(row.text) !== null) {
      stats.fromTextColumn++;
      if (row.attributedBody) {
        stats.bothPresent++;
        if (cleanText(decodeAttributedBody(row.attributedBody)) !== text) stats.bothDiffer++;
      }
    } else if (row.attributedBody && text === null && decodeAttributedBody(row.attributedBody) === null) {
      stats.bodyDecodeFailed++;
    }
    if (reaction) stats.reactions++;
    if (system) stats.system++;
    if (chatId === null) stats.orphans++;
    if (handleId === null) stats.nullHandle++;
    if (row.threadOriginatorGuid) stats.replies++;
    if ((row.dateEdited ?? 0) > 0) stats.edited++;
    if (row.isAudioMessage === 1) stats.audio++;
    if (attachmentCount > 0) stats.withAttachments++;

    return {
      $id: row.id,
      $guid: row.guid,
      $chat_id: chatId,
      $handle_id: handleId,
      $is_from_me: row.isFromMe === 1 ? 1 : 0,
      $date: row.date,
      $date_read: row.dateRead,
      $date_delivered: row.dateDelivered,
      $text: text,
      $service: row.service,
      $item_type: itemType,
      $is_system: system ? 1 : 0,
      $is_reaction: reaction ? 1 : 0,
      $reaction_kind: reactionKind(assocType),
      $reaction_emoji: reaction && isEmojiReaction(assocType) ? cleanText(row.associatedMessageEmoji) : null,
      $associated_guid: stripAssociatedGuid(row.associatedMessageGuid),
      $reply_to_guid: row.threadOriginatorGuid?.trim() || null,
      $is_edited: (row.dateEdited ?? 0) > 0 ? 1 : 0,
      $has_attachment: attachmentCount > 0 ? 1 : 0,
      $attachment_count: attachmentCount,
      $is_audio: row.isAudioMessage === 1 ? 1 : 0,
    };
  };

  const insertBatch = out.transaction((rows: SourceMessageRow[]) => {
    for (const row of rows) insert.run(toParams(row));
  });

  let lastId = -1;
  let nextProgress = PROGRESS_EVERY;
  for (;;) {
    const rows = select.all(lastId, BATCH_SIZE);
    const last = rows[rows.length - 1];
    if (!last) break;
    insertBatch(rows);
    lastId = last.id;
    if (stats.total >= nextProgress || stats.total === total) {
      log.log(`  messages ${formatCount(stats.total)} / ${formatCount(total)} (${formatPct(stats.total, total, 0)})`);
      while (nextProgress <= stats.total) nextProgress += PROGRESS_EVERY;
    }
  }

  // Safety net for the invariant "text is NULL or non-empty": cleanText never returns '', but a string the
  // binding layer cannot represent (e.g. only noncharacters) could still arrive as an empty string.
  const emptied = out.run("UPDATE messages SET text = NULL WHERE text = ''").changes;
  if (emptied > 0) {
    stats.withText -= emptied;
    log.warn(`${emptied} message(s) stored an empty string for text after binding; set to NULL`);
  }

  log.log(
    `messages: ${formatCount(stats.total)}; with text ${formatCount(stats.withText)} (${formatPct(stats.withText, stats.total)}); ` +
      `reactions ${formatCount(stats.reactions)}; system ${formatCount(stats.system)}; orphans (no chat) ${formatCount(stats.orphans)}; ` +
      `replies ${formatCount(stats.replies)}; edited ${stats.edited}; audio ${stats.audio}; with attachments ${formatCount(stats.withAttachments)}`,
  );
  log.log(
    `  text source: plain text column ${stats.fromTextColumn} (both present ${stats.bothPresent}, differing after cleaning ${stats.bothDiffer}); ` +
      `attributedBody that failed to decode: ${stats.bodyDecodeFailed}; messages referencing an unknown handle: ${stats.unknownHandle}`,
  );
  return stats;
}

function buildFullText({ out, log }: Build): number {
  out.exec(`INSERT INTO messages_fts (rowid, text) SELECT id, text FROM messages WHERE text IS NOT NULL AND is_reaction = 0 AND is_system = 0`);
  out.exec(`INSERT INTO messages_fts (messages_fts) VALUES ('optimize')`);
  const indexed = out.query<CountRow, []>('SELECT count(*) AS n FROM messages WHERE text IS NOT NULL AND is_reaction = 0 AND is_system = 0').get()?.n ?? 0;
  log.log(`full-text index: ${formatCount(indexed)} normal messages indexed and optimized`);
  return indexed;
}

function createIndexes({ out, log }: Build): void {
  out.exec(SCHEMA_INDEXES_SQL);
  log.log('indexes created');
}

/** SQL predicate for the rows the default search returns (server/search.ts always adds it). */
function searchableSql(alias = ''): string {
  return `${alias}is_system = 0 AND ${alias}is_reaction = 0`;
}

/** message_count / searchable_count / last_date / first_date on handles, contacts and chats. */
function computeCounts({ out, log }: Build): void {
  // A handle "participates" in a message when it is the message's counterpart or a participant of its chat;
  // this matches the party-filter semantics in the spec. message_count covers every such row (tapbacks and
  // group events included); searchable_count only the rows the default search returns, so it predicts what
  // selecting the party yields. Date ranges are over all rows.
  out.exec(
    `CREATE TEMP TABLE handle_messages (handle_id INTEGER NOT NULL, message_id INTEGER NOT NULL, date INTEGER NOT NULL,
                                       searchable INTEGER NOT NULL, PRIMARY KEY (handle_id, message_id)) WITHOUT ROWID`,
  );
  out.exec(`INSERT OR IGNORE INTO handle_messages SELECT handle_id, id, date, (${searchableSql()}) FROM messages WHERE handle_id IS NOT NULL`);
  out.exec(
    `INSERT OR IGNORE INTO handle_messages
       SELECT cp.handle_id, m.id, m.date, (${searchableSql('m.')})
         FROM messages m JOIN chat_participants cp ON cp.chat_id = m.chat_id`,
  );
  out.exec(
    `UPDATE handles SET
       message_count = coalesce((SELECT count(*) FROM handle_messages hm WHERE hm.handle_id = handles.id), 0),
       searchable_count = coalesce((SELECT sum(searchable) FROM handle_messages hm WHERE hm.handle_id = handles.id), 0),
       last_date = (SELECT max(date) FROM handle_messages hm WHERE hm.handle_id = handles.id AND hm.date > 0)`,
  );

  out.exec(
    `CREATE TEMP TABLE contact_messages (contact_id INTEGER NOT NULL, message_id INTEGER NOT NULL, date INTEGER NOT NULL,
                                        searchable INTEGER NOT NULL, PRIMARY KEY (contact_id, message_id)) WITHOUT ROWID`,
  );
  out.exec(
    `INSERT OR IGNORE INTO contact_messages
       SELECT h.contact_id, hm.message_id, hm.date, hm.searchable
         FROM handle_messages hm JOIN handles h ON h.id = hm.handle_id WHERE h.contact_id IS NOT NULL`,
  );
  out.exec(
    `UPDATE contacts SET
       message_count = coalesce((SELECT count(*) FROM contact_messages cm WHERE cm.contact_id = contacts.id), 0),
       searchable_count = coalesce((SELECT sum(searchable) FROM contact_messages cm WHERE cm.contact_id = contacts.id), 0),
       last_date = (SELECT max(date) FROM contact_messages cm WHERE cm.contact_id = contacts.id AND cm.date > 0)`,
  );

  out.exec(
    `UPDATE chats SET
       message_count = coalesce((SELECT count(*) FROM messages m WHERE m.chat_id = chats.id), 0),
       searchable_count = coalesce((SELECT count(*) FROM messages m WHERE m.chat_id = chats.id AND ${searchableSql('m.')}), 0),
       first_date = (SELECT min(date) FROM messages m WHERE m.chat_id = chats.id AND m.date > 0),
       last_date = (SELECT max(date) FROM messages m WHERE m.chat_id = chats.id AND m.date > 0)`,
  );
  out.exec('DROP TABLE handle_messages');
  out.exec('DROP TABLE contact_messages');
  log.log('message counts (all rows and searchable) and date ranges computed for handles, contacts and chats');
}

function runDecoderVerification(log: Logger): DecoderVerification | null {
  if (!existsSync(PATHS.legacy)) {
    log.warn(`legacy ${relative(ROOT, PATHS.legacy)} not found; skipping decoder cross-check`);
    return null;
  }
  const verification = verifyDecoder({ snapshotPath: PATHS.snapshot, legacyPath: PATHS.legacy });
  reportVerification(verification, log);
  return verification;
}

interface MetaInput {
  contacts: ContactStats;
  handles: HandleStats;
  chats: ChatStats;
  attachments: AttachmentStats;
  messages: MessageStats;
  ftsCount: number;
  verification: DecoderVerification | null;
  log: Logger;
}

function writeMeta(out: Database, input: MetaInput): { minDate: number | null; maxDate: number | null } {
  const range = out.query<{ minDate: number | null; maxDate: number | null }, []>('SELECT min(date) AS minDate, max(date) AS maxDate FROM messages WHERE date > 0').get();
  const source = statSync(PATHS.snapshot);
  const rows: Array<[string, string | null]> = [
    ['schema_version', SCHEMA_VERSION],
    ['built_at', new Date().toISOString()],
    ['source_path', PATHS.snapshot],
    ['source_mtime', source.mtime.toISOString()],
    ['source_size', String(source.size)],
    ['message_count', String(input.messages.total)],
    ['text_message_count', String(input.messages.withText)],
    ['fts_count', String(input.ftsCount)],
    ['reaction_count', String(input.messages.reactions)],
    ['system_count', String(input.messages.system)],
    ['contact_count', String(input.contacts.count)],
    ['handle_count', String(input.handles.count)],
    ['matched_handle_count', String(input.handles.matched)],
    ['chat_count', String(input.chats.count)],
    ['attachment_count', String(input.attachments.rows)],
    ['attachment_preview_count', String(input.attachments.previewable)],
    ['min_date', range?.minDate === null || range?.minDate === undefined ? null : String(range.minDate)],
    ['max_date', range?.maxDate === null || range?.maxDate === undefined ? null : String(range.maxDate)],
    ['decoder_agreement_pct', input.verification ? input.verification.agreementPct.toFixed(3) : null],
    ['decoder_sample_size', input.verification ? String(input.verification.compared) : null],
    ['build_ms', String(Math.round(input.log.elapsedMs()))],
  ];
  const insert = out.prepare<void, [string, string | null]>('INSERT INTO meta (key, value) VALUES (?, ?)');
  out.transaction(() => {
    for (const [key, value] of rows) insert.run(key, value);
  })();
  return { minDate: range?.minDate ?? null, maxDate: range?.maxDate ?? null };
}

function finalizeOutput(out: Database, log: Logger): void {
  out.exec('ANALYZE');
  out.exec('PRAGMA journal_mode = DELETE');
  out.close();
  chmodSync(PATHS.tmp, 0o600); // private data: owner-only, like the snapshot it was built from
  removeWithSidecars(PATHS.output);
  renameSync(PATHS.tmp, PATHS.output);
  for (const suffix of SIDECAR_SUFFIXES) {
    if (existsSync(`${PATHS.output}${suffix}`)) log.warn(`unexpected sidecar ${PATHS.output}${suffix} present after build`);
  }
  log.log(`wrote ${relative(ROOT, PATHS.output)} (${(statSync(PATHS.output).size / 1_048_576).toFixed(1)} MiB)`);
}

interface QualityChecks {
  topHandlesChecked: number;
  topHandlesMatched: number;
  nonSystemMessages: number;
  namedCounterpart: number;
  noCounterpart: number;
  journalMode: string;
}

/** Post-build checks against the final file, opened read-only like the server does. */
function runQualityChecks(log: Logger): QualityChecks {
  const db = new Database(PATHS.output, { readonly: true });
  try {
    const journalMode = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode ?? 'unknown';
    const top = db
      .query<{ matched: number }, [number]>('SELECT (contact_id IS NOT NULL) AS matched FROM handles ORDER BY message_count DESC, id LIMIT ?')
      .all(TOP_HANDLES_FOR_MATCH_CHECK);
    const topHandlesMatched = top.filter((r) => r.matched === 1).length;
    const counterpart = db
      .query<{ total: number; named: number; none: number }, []>(
        `WITH direct_handle AS (
           SELECT cp.chat_id, min(cp.handle_id) AS handle_id
             FROM chat_participants cp JOIN chats c ON c.id = cp.chat_id
            WHERE c.is_group = 0 GROUP BY cp.chat_id HAVING count(*) = 1
         ),
         counterpart AS (
           SELECT m.id, coalesce(m.handle_id, dh.handle_id) AS handle_id
             FROM messages m LEFT JOIN direct_handle dh ON dh.chat_id = m.chat_id
            WHERE m.is_system = 0
         )
         SELECT count(*) AS total,
                coalesce(sum(h.contact_id IS NOT NULL), 0) AS named,
                coalesce(sum(c.handle_id IS NULL), 0) AS none
           FROM counterpart c LEFT JOIN handles h ON h.id = c.handle_id`,
      )
      .get();
    return {
      topHandlesChecked: top.length,
      topHandlesMatched,
      nonSystemMessages: counterpart?.total ?? 0,
      namedCounterpart: counterpart?.named ?? 0,
      noCounterpart: counterpart?.none ?? 0,
      journalMode,
    };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------------------

function main(): number {
  const log = createLogger();
  if (!existsSync(PATHS.snapshot)) {
    console.error(
      'The optional importer needs a local snapshot at data/chat-snapshot.db.\n' +
        'Run "bun run demo" to search fictional conversations without importing anything.',
    );
    return 1;
  }
  log.log(`building ${relative(ROOT, PATHS.output)} from ${relative(ROOT, PATHS.snapshot)}`);
  removeWithSidecars(PATHS.tmp);

  const src = new Database(PATHS.snapshot, { readonly: true });
  let out: Database | null = null;
  try {
    out = createOutput(PATHS.tmp);
    const build: Build = { src, out, log };

    const contacts = importContacts(build);
    const handles = importHandles(build, contacts);
    const chats = importChats(build, handles);
    const attachments = importAttachments(build);
    const messages = importMessages(build, handles, chats, attachments);
    createIndexes(build);
    const ftsCount = buildFullText(build);
    computeCounts(build);
    const verification = runDecoderVerification(log);
    const range = writeMeta(out, { contacts, handles, chats, attachments, messages, ftsCount, verification, log });
    finalizeOutput(out, log);
    out = null;
    src.close();

    const quality = runQualityChecks(log);
    printSummary(log, { contacts, handles, chats, attachments, messages, ftsCount, verification, quality, range });
    return 0;
  } catch (err) {
    out?.close();
    src.close();
    removeWithSidecars(PATHS.tmp);
    console.error(`build failed after ${log.elapsed()}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    return 1;
  }
}

interface SummaryInput {
  contacts: ContactStats;
  handles: HandleStats;
  chats: ChatStats;
  attachments: AttachmentStats;
  messages: MessageStats;
  ftsCount: number;
  verification: DecoderVerification | null;
  quality: QualityChecks;
  range: { minDate: number | null; maxDate: number | null };
}

function printSummary(log: Logger, s: SummaryInput): void {
  const { messages: m, handles: h, quality: q } = s;
  const day = (unix: number | null): string => (unix === null ? 'unknown' : new Date(unix * 1000).toISOString().slice(0, 10));
  log.log('summary');
  log.log(`  messages ${formatCount(m.total)} (${day(s.range.minDate)} → ${day(s.range.maxDate)}); with text ${formatCount(m.withText)}; in full-text index ${formatCount(s.ftsCount)}`);
  log.log(`  reactions ${formatCount(m.reactions)}; system ${formatCount(m.system)}; orphans ${formatCount(m.orphans)}; attachments ${formatCount(s.attachments.rows)}`);
  log.log(`  contacts ${formatCount(s.contacts.count)}; chats ${formatCount(s.chats.count)} (${formatCount(s.chats.groups)} groups)`);
  log.log(`  handles ${formatCount(h.count)}; matched to a contact ${formatCount(h.matched)} = ${formatPct(h.matched, h.count)}`);
  log.log(
    `  non-system messages with a named counterpart: ${formatCount(q.namedCounterpart)} / ${formatCount(q.nonSystemMessages)} = ${formatPct(q.namedCounterpart, q.nonSystemMessages)} ` +
      `(${formatPct(q.noCounterpart, q.nonSystemMessages)} have no identifiable counterpart, e.g. sent by me in a group)`,
  );
  const topLine = `  top ${q.topHandlesChecked} handles by message_count resolved to a contact: ${q.topHandlesMatched}`;
  if (q.topHandlesMatched < TOP_HANDLES_MATCH_MIN) log.warn(`${topLine.trim()} (< ${TOP_HANDLES_MATCH_MIN}; check normalization)`);
  else log.log(topLine);
  if (s.verification) {
    log.log(`  decoder agreement with legacy: ${s.verification.agreementPct.toFixed(3)}% on ${formatCount(s.verification.compared)} rows (${s.verification.mismatches.length} mismatches)`);
  }
  log.log(`  journal_mode ${q.journalMode}; elapsed ${log.elapsed()}`);
}

if (import.meta.main) {
  process.exit(main());
}
