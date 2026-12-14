// Row → MessageView mapping shared by search and context, plus the batched attachment loader.

import type { Database } from 'bun:sqlite';
import type { AttachmentSummary, MessageView, Sender } from '../shared/api-types.ts';

/** Bindable parameter types we use (a subset of bun:sqlite's SQLQueryBindings). */
export type Binding = string | number | null;

/** Column list for message rows; requires the aliases `m` (messages) and `h` (LEFT JOIN handles ON h.id = m.handle_id). */
export const MESSAGE_COLUMNS = `
  m.id, m.guid, m.chat_id, m.handle_id, m.is_from_me, m.date, m.text, m.service,
  m.is_system, m.is_reaction, m.reaction_kind, m.reaction_emoji, m.reply_to_guid, m.is_edited,
  h.display_name AS sender_name, h.contact_id AS sender_contact_id`;

export interface MessageRow {
  id: number;
  guid: string;
  chat_id: number | null;
  handle_id: number | null;
  is_from_me: number;
  date: number;
  text: string | null;
  service: string | null;
  is_system: number;
  is_reaction: number;
  reaction_kind: string | null;
  reaction_emoji: string | null;
  reply_to_guid: string | null;
  is_edited: number;
  sender_name: string | null;
  sender_contact_id: number | null;
}

export function senderOf(row: MessageRow): Sender {
  if (row.is_from_me === 1) return { isMe: true, name: 'You', handleId: null, contactId: null };
  return {
    isMe: false,
    name: row.sender_name ?? 'Unknown',
    handleId: row.handle_id,
    contactId: row.sender_contact_id,
  };
}

export function toMessageView(row: MessageRow, attachments: AttachmentSummary[]): MessageView {
  return {
    id: row.id,
    guid: row.guid,
    chatId: row.chat_id,
    date: row.date,
    sender: senderOf(row),
    text: row.text,
    service: row.service,
    isSystem: row.is_system === 1,
    isReaction: row.is_reaction === 1,
    reactionKind: row.reaction_kind,
    replyToGuid: row.reply_to_guid,
    isEdited: row.is_edited === 1,
    attachments,
  };
}

interface AttachmentRow {
  id: number;
  message_id: number;
  name: string | null;
  mime_type: string | null;
  uti: string | null;
  total_bytes: number | null;
  is_sticker: number;
  preview_format: string | null;
}

const ATTACHMENTS_SQL = `
  SELECT id, message_id, name, mime_type, uti, total_bytes, is_sticker, preview_format
  FROM attachments
  WHERE message_id IN (SELECT value FROM json_each(?))
  ORDER BY message_id, id`;

/** Loads attachments for a page of message ids in one statement; ids without attachments map to []. */
export function loadAttachments(db: Database, messageIds: number[]): Map<number, AttachmentSummary[]> {
  const byMessage = new Map<number, AttachmentSummary[]>();
  for (const id of messageIds) byMessage.set(id, []);
  if (messageIds.length === 0) return byMessage;
  const rows = db.query<AttachmentRow, [string]>(ATTACHMENTS_SQL).all(JSON.stringify(messageIds));
  for (const row of rows) {
    const list = byMessage.get(row.message_id);
    if (!list) continue;
    list.push({
      id: row.id,
      name: row.name,
      mimeType: row.mime_type,
      uti: row.uti,
      totalBytes: row.total_bytes,
      isSticker: row.is_sticker === 1,
      preview: row.preview_format !== null,
    });
  }
  return byMessage;
}

/** Escapes LIKE wildcards so user text is matched literally; pair with `ESCAPE '\'`. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
