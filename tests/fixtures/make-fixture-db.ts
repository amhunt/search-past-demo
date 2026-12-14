// Builds a small SYNTHETIC search.db (docs/SPEC.md schema, version 3) for the API tests.
// Every name, number and message here is invented; nothing comes from real data.

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PreviewFormat } from '../../shared/attachments.ts';
import { foldName } from '../../shared/fold.ts';
import { normalizeHandle, formatHandle } from '../../shared/normalize.ts';

export interface FixtureAttachment {
  name: string;
  mime: string | null;
  uti: string | null;
  bytes: number;
  sticker?: boolean;
  /** preview format recorded in the index (images only) */
  preview?: PreviewFormat;
  /** false: the index records a preview but the file is gone (default true) */
  file?: boolean;
}

/** A 1×1 PNG and a 1×1 JPEG (synthetic pixels) written for previewable fixture attachments. */
export const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const JPEG_1X1 = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwQDAwMEBQQEBAQFBwUFBQUFBwgHBwcHBwcICAgICAgICAoKCgoKCgsLCwsLDQ0NDQ0NDQ0NDf/bAEMBAgICAwMDBgMDBg0JBwkNDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDf/dAAQAAf/aAAwDAQACEQMRAD8A+mKKKK/Kz/QA/9k=', 'base64');

export interface FixtureMessage {
  id: number;
  chat: number | null;
  /** handle id of the other party; null for my messages in group chats */
  handle: number | null;
  me: boolean;
  /** unix seconds; 0 = unknown */
  date: number;
  text: string | null;
  service?: string;
  system?: boolean;
  reaction?: { kind: string; emoji?: string; target: number };
  replyTo?: number;
  edited?: boolean;
  audio?: boolean;
  attachments?: FixtureAttachment[];
}

export const at = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

/** The schema version the server requires (meta.schema_version); see server/db.ts. */
export const FIXTURE_SCHEMA_VERSION = '3';

export const CONTACTS = [
  { id: 1, display_name: 'Ada Lovelace', first: 'Ada', last: 'Lovelace' },
  { id: 2, display_name: 'Grace Hopper', first: 'Grace', last: 'Hopper' },
  { id: 3, display_name: 'Alan Turing', first: 'Alan', last: 'Turing' },
  // Diacritics in the name: exercises the folded columns (`jose` / `nunez` must match).
  { id: 4, display_name: 'José Núñez', first: 'José', last: 'Núñez' },
] as const;

export const HANDLES = [
  { id: 1, raw: '+15550000001', contact: 1, service: 'iMessage' },
  { id: 2, raw: '+15550000002', contact: 2, service: 'iMessage' },
  { id: 3, raw: '+15550000003', contact: 3, service: 'SMS' },
  { id: 4, raw: '+15550000099', contact: null, service: 'SMS' },
  { id: 5, raw: '22395', contact: null, service: 'SMS' },
  { id: 6, raw: 'ada@example.com', contact: 1, service: 'iMessage' },
  { id: 7, raw: '+34600000007', contact: 4, service: 'iMessage' },
] as const;

export const CHATS = [
  { id: 1, identifier: '+15550000001', group: false, display_name: null, service: 'iMessage', participants: [1, 6] },
  { id: 2, identifier: '+15550000002', group: false, display_name: null, service: 'iMessage', participants: [2] },
  { id: 3, identifier: 'chat300000000000001', group: true, display_name: 'Lab Group', service: 'iMessage', participants: [1, 2, 3] },
  { id: 4, identifier: '+15550000003', group: false, display_name: null, service: 'SMS', participants: [3] },
  { id: 5, identifier: '+15550000099', group: false, display_name: null, service: 'SMS', participants: [4] },
  { id: 6, identifier: '22395', group: false, display_name: null, service: 'SMS', participants: [5] },
  { id: 7, identifier: '+34600000007', group: false, display_name: null, service: 'iMessage', participants: [7] },
] as const;

const IMG: FixtureAttachment = { name: 'IMG_0001.HEIC', mime: null, uti: 'public.heic', bytes: 1_234_567, preview: 'heic' };
const JPG = (n: number): FixtureAttachment => ({ name: `IMG_000${n}.jpeg`, mime: 'image/jpeg', uti: 'public.jpeg', bytes: 500_000 + n, preview: 'jpeg' });
const MOV: FixtureAttachment = { name: 'clip.mov', mime: 'video/quicktime', uti: 'com.apple.quicktime-movie', bytes: 9_000_000 };
const CAF: FixtureAttachment = { name: 'Audio Message.caf', mime: null, uti: 'com.apple.coreaudio-format', bytes: 80_000 };
const STICKER: FixtureAttachment = { name: 'sticker.png', mime: 'image/png', uti: 'public.png', bytes: 20_000, sticker: true, preview: 'png' };

/** Fixture id that no message carries, so a reaction targeting it never resolves. */
export const DANGLING_TARGET = 9999;

export const MESSAGES: FixtureMessage[] = [
  // Direct chat with Ada (chat 1, handle 1)
  { id: 1, chat: 1, handle: 1, me: false, date: at('2024-01-05T15:00:00Z'), text: 'Coffee tomorrow morning?' },
  { id: 2, chat: 1, handle: 1, me: true, date: at('2024-01-05T15:05:00Z'), text: 'Yes! See you at 5 at the usual place' },
  { id: 3, chat: 1, handle: 1, me: false, date: at('2024-01-05T15:06:00Z'), text: 'Perfect, see you at 5' },
  { id: 4, chat: 1, handle: 1, me: true, date: at('2024-02-14T18:00:00Z'), text: 'Happy valentine day! Here is a photo', attachments: [IMG] },
  { id: 5, chat: 1, handle: 1, me: false, date: at('2024-02-14T18:02:00Z'), text: null, reaction: { kind: 'love', target: 4 } },
  { id: 6, chat: 1, handle: 1, me: false, date: at('2024-02-14T18:03:00Z'), text: 'The café on 5th street has the best espresso' },
  // 2024-03-10 is the US spring-forward day. 06:30Z = 01:30 EST; 12:00Z = 08:00 EDT.
  { id: 7, chat: 1, handle: 1, me: true, date: at('2024-03-10T06:30:00Z'), text: 'Early coffee run before the clocks change' },
  { id: 8, chat: 1, handle: 1, me: true, date: at('2024-03-10T12:00:00Z'), text: 'Coffee count today: 42.5 cups haha' },
  // 04:30Z on 03-11 = 00:30 EDT on 03-11 (but still 03-10 in America/Los_Angeles)
  { id: 9, chat: 1, handle: 1, me: false, date: at('2024-03-11T04:30:00Z'), text: 'Check this out https://example.com/coffee-beans' },
  { id: 10, chat: 1, handle: 1, me: false, date: at('2024-03-11T05:00:00Z'), text: null, attachments: [MOV] },
  { id: 11, chat: 1, handle: 1, me: true, date: at('2024-03-11T05:10:00Z'), text: null, audio: true, attachments: [CAF] },
  { id: 12, chat: 1, handle: 1, me: false, date: at('2024-06-01T12:00:00Z'), text: "Don't forget the co-op meeting", edited: true },
  { id: 13, chat: 1, handle: 1, me: true, date: at('2024-06-01T12:05:00Z'), text: null, reaction: { kind: 'like', target: 12 } },
  { id: 14, chat: 1, handle: 1, me: true, date: at('2024-06-01T12:06:00Z'), text: null, reaction: { kind: 'like-removed', target: 12 } },
  { id: 15, chat: 1, handle: 1, me: false, date: at('2024-06-01T12:07:00Z'), text: 'Replying: ok noted', replyTo: 12 },
  // Direct chat with Grace (chat 2, handle 2)
  { id: 16, chat: 2, handle: 2, me: false, date: at('2023-11-20T10:00:00Z'), text: 'Compiler bug found in the nanosecond timer' },
  { id: 17, chat: 2, handle: 2, me: true, date: at('2023-11-20T10:05:00Z'), text: 'Coffee first, then debugging' },
  { id: 18, chat: 2, handle: 2, me: false, date: at('2023-12-31T23:30:00Z'), text: 'Happy new year from the lab' },
  // 03:00Z on Jan 1 2024 is still Dec 31 2023 in New York (22:00 EST)
  { id: 19, chat: 2, handle: 2, me: false, date: at('2024-01-01T03:00:00Z'), text: 'It is 2024 now' },
  { id: 20, chat: 2, handle: 2, me: true, date: at('2024-01-01T06:00:00Z'), text: 'New year coffee' },
  { id: 21, chat: 2, handle: 2, me: false, date: at('2024-04-02T09:00:00Z'), text: 'Here are the pictures from the party', attachments: [JPG(2), { ...JPG(3), file: false }] },
  // Group chat (chat 3; Ada, Grace, Alan)
  { id: 22, chat: 3, handle: 1, me: false, date: at('2024-05-01T14:00:00Z'), text: 'Group question: who wants coffee?' },
  { id: 23, chat: 3, handle: 2, me: false, date: at('2024-05-01T14:01:00Z'), text: 'Me! Espresso please' },
  { id: 24, chat: 3, handle: 3, me: false, date: at('2024-05-01T14:02:00Z'), text: 'Tea for me, thanks' },
  { id: 25, chat: 3, handle: null, me: true, date: at('2024-05-01T14:03:00Z'), text: 'Coffee order noted for everyone' },
  { id: 26, chat: 3, handle: 3, me: false, date: at('2024-05-01T14:04:00Z'), text: null, reaction: { kind: 'laugh', target: 25 } },
  { id: 27, chat: 3, handle: 2, me: false, date: at('2024-05-01T14:05:00Z'), text: null, reaction: { kind: 'emoji', emoji: '🎉', target: 25 } },
  { id: 28, chat: 3, handle: 1, me: false, date: at('2024-05-02T10:00:00Z'), text: 'Ada renamed the group to Coffee Lab', system: true },
  { id: 29, chat: 3, handle: 3, me: false, date: at('2024-05-03T10:00:00Z'), text: 'Machines could think about coffee someday' },
  { id: 30, chat: 3, handle: null, me: true, date: at('2024-05-03T10:01:00Z'), text: 'Turing test over coffee and espresso' },
  // Direct SMS chat with Alan (chat 4, handle 3)
  { id: 31, chat: 4, handle: 3, me: false, date: at('2023-06-15T12:00:00Z'), text: 'SMS from Alan about the enigma puzzle', service: 'SMS' },
  { id: 32, chat: 4, handle: 3, me: true, date: at('2023-06-15T12:30:00Z'), text: 'Puzzle solved, coffee to celebrate', service: 'SMS' },
  // Unmatched phone number (chat 5, handle 4)
  { id: 33, chat: 5, handle: 4, me: false, date: at('2024-07-04T16:00:00Z'), text: 'Your package has shipped', service: 'SMS' },
  { id: 34, chat: 5, handle: 4, me: false, date: at('2024-07-05T16:00:00Z'), text: 'Your package was delivered', service: 'SMS' },
  // Short code (chat 6, handle 5)
  { id: 35, chat: 6, handle: 5, me: false, date: at('2024-08-01T12:00:00Z'), text: 'Your verification code is 123456', service: 'SMS' },
  // Orphans (no chat row), attributed to Grace's handle
  { id: 36, chat: null, handle: 2, me: false, date: at('2024-09-01T12:00:00Z'), text: 'Orphan message about coffee with no chat row' },
  { id: 37, chat: null, handle: 2, me: true, date: at('2024-09-01T12:01:00Z'), text: 'Orphan reply' },
  // Unknown date
  { id: 38, chat: 1, handle: 1, me: false, date: 0, text: 'Undated message mentioning coffee' },
  // RCS, embedded quotes, stickers, diacritics, repeated terms
  { id: 39, chat: 1, handle: 1, me: false, date: at('2024-10-10T10:00:00Z'), text: 'RCS says hi', service: 'RCS' },
  { id: 40, chat: 1, handle: 1, me: true, date: at('2024-10-10T10:01:00Z'), text: 'Don\'t "quote" me on this: it\'s 42.5% done' },
  { id: 41, chat: 1, handle: 1, me: false, date: at('2024-10-11T10:00:00Z'), text: null, attachments: [STICKER] },
  { id: 42, chat: 1, handle: 6, me: false, date: at('2024-10-12T10:00:00Z'), text: 'Café résumé naïve' },
  { id: 43, chat: 1, handle: 1, me: true, date: at('2024-10-12T10:01:00Z'), text: 'coffee coffee coffee coffee' },
  // A reaction whose target is not in the index (chat.db can reference messages that were deleted).
  { id: 44, chat: 1, handle: 1, me: false, date: at('2024-06-01T12:08:00Z'), text: null, reaction: { kind: 'love', target: DANGLING_TARGET } },
  // Direct chat with José (chat 7, handle 7)
  { id: 45, chat: 7, handle: 7, me: false, date: at('2024-09-15T09:00:00Z'), text: 'Hola desde Madrid' },
  { id: 46, chat: 7, handle: 7, me: false, date: at('2024-09-15T09:01:00Z'), text: 'Nos vemos mañana en la plaza' },
  { id: 47, chat: 7, handle: 7, me: true, date: at('2024-09-15T09:05:00Z'), text: 'Perfecto, hasta mañana' },
];

export const guidOf = (id: number): string => `FIXTURE-GUID-${String(id).padStart(4, '0')}`;

/** Messages that /api/search can ever return without includeReactions. */
export function searchableMessages(): FixtureMessage[] {
  return MESSAGES.filter((m) => !m.system && !m.reaction);
}

/** Case-insensitive, ASCII-ish approximation of FTS5 unicode61 tokenization, good enough for the fixture text. */
export function tokensOf(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function idsWithToken(token: string): number[] {
  return searchableMessages()
    .filter((m) => m.text !== null && tokensOf(m.text).includes(token.toLowerCase()))
    .map((m) => m.id);
}

const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, display_name_folded TEXT NOT NULL,
  first_name TEXT, last_name TEXT, organization TEXT, nickname TEXT,
  message_count INTEGER NOT NULL DEFAULT 0, searchable_count INTEGER NOT NULL DEFAULT 0, last_date INTEGER
);
CREATE TABLE handles (
  id INTEGER PRIMARY KEY, raw TEXT NOT NULL, normalized TEXT NOT NULL, kind TEXT NOT NULL, service TEXT,
  contact_id INTEGER, display_name TEXT NOT NULL, display_name_folded TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0, searchable_count INTEGER NOT NULL DEFAULT 0, last_date INTEGER
);
CREATE INDEX handles_normalized ON handles(normalized);
CREATE INDEX handles_contact ON handles(contact_id);
CREATE TABLE chats (
  id INTEGER PRIMARY KEY, guid TEXT, identifier TEXT NOT NULL, is_group INTEGER NOT NULL, display_name TEXT,
  title TEXT NOT NULL, title_folded TEXT NOT NULL, service TEXT, participant_count INTEGER NOT NULL,
  message_count INTEGER NOT NULL, searchable_count INTEGER NOT NULL DEFAULT 0, first_date INTEGER, last_date INTEGER
);
CREATE TABLE chat_participants (chat_id INTEGER NOT NULL, handle_id INTEGER NOT NULL, PRIMARY KEY (chat_id, handle_id));
CREATE INDEX chat_participants_handle ON chat_participants(handle_id);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, guid TEXT NOT NULL, chat_id INTEGER, handle_id INTEGER, is_from_me INTEGER NOT NULL,
  date INTEGER NOT NULL, date_read INTEGER, date_delivered INTEGER, text TEXT, service TEXT,
  item_type INTEGER NOT NULL, is_system INTEGER NOT NULL, is_reaction INTEGER NOT NULL,
  reaction_kind TEXT, reaction_emoji TEXT, associated_guid TEXT, reply_to_guid TEXT,
  is_edited INTEGER NOT NULL, has_attachment INTEGER NOT NULL, attachment_count INTEGER NOT NULL DEFAULT 0,
  is_audio INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX messages_date ON messages(date);
CREATE INDEX messages_chat_date ON messages(chat_id, date);
CREATE INDEX messages_handle_date ON messages(handle_id, date);
CREATE INDEX messages_guid ON messages(guid);
CREATE INDEX messages_assoc ON messages(associated_guid) WHERE associated_guid IS NOT NULL;
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL, name TEXT, mime_type TEXT, uti TEXT,
  total_bytes INTEGER, is_sticker INTEGER NOT NULL DEFAULT 0, path TEXT, preview_format TEXT
);
CREATE INDEX attachments_message ON attachments(message_id);
CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id',
                                             tokenize = "unicode61 remove_diacritics 2");
`;

/** Writes the fixture database at `path` (replacing any previous file). */
export interface FixtureOptions {
  /**
   * When set, previewable attachments get a path inside this directory and (unless `file: false`) a real
   * 1×1 image file there; HEIC attachments hold PNG bytes, which sips reads by content.
   */
  attachmentsDir?: string;
}

const FIXTURE_FILE_BYTES: Readonly<Record<PreviewFormat, Buffer>> = {
  jpeg: JPEG_1X1,
  png: PNG_1X1,
  gif: PNG_1X1,
  webp: PNG_1X1,
  heic: PNG_1X1,
  tiff: PNG_1X1,
};

export function buildFixtureDb(path: string, opts: FixtureOptions = {}): void {
  for (const suffix of ['', '-wal', '-shm', '-journal']) if (existsSync(path + suffix)) unlinkSync(path + suffix);
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = DELETE; PRAGMA page_size = 4096;');
  db.exec(SCHEMA);

  db.transaction(() => {
    const insertContact = db.prepare(
      'INSERT INTO contacts (id, display_name, display_name_folded, first_name, last_name) VALUES (?, ?, ?, ?, ?)',
    );
    for (const c of CONTACTS) insertContact.run(c.id, c.display_name, foldName(c.display_name), c.first, c.last);

    const insertHandle = db.prepare(
      `INSERT INTO handles (id, raw, normalized, kind, service, contact_id, display_name, display_name_folded)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const h of HANDLES) {
      const { normalized, kind } = normalizeHandle(h.raw);
      const contact = h.contact === null ? null : CONTACTS.find((c) => c.id === h.contact);
      const displayName = contact ? contact.display_name : formatHandle(normalized, kind);
      insertHandle.run(h.id, h.raw, normalized, kind, h.service, h.contact, displayName, foldName(displayName));
    }

    const insertChat = db.prepare(
      `INSERT INTO chats (id, guid, identifier, is_group, display_name, title, title_folded, service, participant_count, message_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    );
    const insertParticipant = db.prepare('INSERT INTO chat_participants (chat_id, handle_id) VALUES (?, ?)');
    for (const chat of CHATS) {
      const names = chat.participants.map((hid) => {
        const h = HANDLES.find((x) => x.id === hid);
        const contact = h && h.contact !== null ? CONTACTS.find((c) => c.id === h.contact) : undefined;
        if (contact) return contact.display_name;
        const { normalized, kind } = normalizeHandle(h?.raw ?? '');
        return formatHandle(normalized, kind);
      });
      const title = chat.display_name ?? Array.from(new Set(names)).join(', ');
      insertChat.run(chat.id, `${chat.service};${chat.group ? '+' : '-'};${chat.identifier}`, chat.identifier, chat.group ? 1 : 0, chat.display_name, title, foldName(title), chat.service, chat.participants.length);
      for (const hid of chat.participants) insertParticipant.run(chat.id, hid);
    }

    const insertMessage = db.prepare(
      `INSERT INTO messages (id, guid, chat_id, handle_id, is_from_me, date, text, service, item_type, is_system, is_reaction,
         reaction_kind, reaction_emoji, associated_guid, reply_to_guid, is_edited, has_attachment, attachment_count, is_audio)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertAttachment = db.prepare(
      'INSERT INTO attachments (message_id, name, mime_type, uti, total_bytes, is_sticker, path, preview_format) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    if (opts.attachmentsDir) mkdirSync(opts.attachmentsDir, { recursive: true });
    for (const m of MESSAGES) {
      const attachments = m.attachments ?? [];
      insertMessage.run(
        m.id,
        guidOf(m.id),
        m.chat,
        m.handle,
        m.me ? 1 : 0,
        m.date,
        m.text,
        m.service ?? 'iMessage',
        m.system ? 2 : 0,
        m.system ? 1 : 0,
        m.reaction ? 1 : 0,
        m.reaction?.kind ?? null,
        m.reaction?.emoji ?? null,
        m.reaction ? guidOf(m.reaction.target) : null,
        m.replyTo === undefined ? null : guidOf(m.replyTo),
        m.edited ? 1 : 0,
        attachments.length > 0 ? 1 : 0,
        attachments.length,
        m.audio ? 1 : 0,
      );
      attachments.forEach((a, i) => {
        const filePath = opts.attachmentsDir ? join(opts.attachmentsDir, `${m.id}-${i}-${a.name}`) : null;
        if (filePath && a.preview && a.file !== false) writeFileSync(filePath, FIXTURE_FILE_BYTES[a.preview]);
        insertAttachment.run(m.id, a.name, a.mime, a.uti, a.bytes, a.sticker ? 1 : 0, filePath, a.preview ?? null);
      });
    }

    db.exec(`INSERT INTO messages_fts (rowid, text) SELECT id, text FROM messages
             WHERE text IS NOT NULL AND is_reaction = 0 AND is_system = 0`);

    // Denormalized counts, derived from the rows above so the fixture stays self-consistent.
    // `searchable_count` counts only what /api/search returns by default (no system rows, no reactions).
    const SEARCHABLE = 'm.is_system = 0 AND m.is_reaction = 0';
    const inHandleChats = 'm.chat_id IN (SELECT chat_id FROM chat_participants cp WHERE cp.handle_id = handles.id)';
    const inContactChats =
      'm.chat_id IN (SELECT chat_id FROM chat_participants cp JOIN handles h ON h.id = cp.handle_id WHERE h.contact_id = contacts.id)';
    const byContactHandle = 'm.handle_id IN (SELECT id FROM handles h WHERE h.contact_id = contacts.id)';
    db.exec(`UPDATE chats SET
      message_count = (SELECT COUNT(*) FROM messages m WHERE m.chat_id = chats.id),
      searchable_count = (SELECT COUNT(*) FROM messages m WHERE m.chat_id = chats.id AND ${SEARCHABLE}),
      first_date = (SELECT MIN(date) FROM messages m WHERE m.chat_id = chats.id AND date > 0),
      last_date = (SELECT MAX(date) FROM messages m WHERE m.chat_id = chats.id)`);
    db.exec(`UPDATE handles SET
      message_count = (SELECT COUNT(*) FROM messages m WHERE m.handle_id = handles.id OR ${inHandleChats}),
      searchable_count = (SELECT COUNT(*) FROM messages m WHERE (m.handle_id = handles.id OR ${inHandleChats}) AND ${SEARCHABLE}),
      last_date = (SELECT MAX(date) FROM messages m WHERE m.handle_id = handles.id OR ${inHandleChats})`);
    db.exec(`UPDATE contacts SET
      message_count = (SELECT COUNT(*) FROM messages m WHERE ${byContactHandle} OR ${inContactChats}),
      searchable_count = (SELECT COUNT(*) FROM messages m WHERE (${byContactHandle} OR ${inContactChats}) AND ${SEARCHABLE}),
      last_date = (SELECT MAX(date) FROM messages m WHERE ${byContactHandle} OR ${inContactChats})`);

    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    insertMeta.run('schema_version', FIXTURE_SCHEMA_VERSION);
    insertMeta.run('built_at', '2024-10-12T12:00:00.000Z');
    insertMeta.run('source_mtime', '2024-10-12T11:00:00.000Z');
    insertMeta.run('message_count', String(MESSAGES.length));
    insertMeta.run('contact_count', String(CONTACTS.length));
    insertMeta.run('matched_handle_count', String(HANDLES.filter((h) => h.contact !== null).length));
    const dates = MESSAGES.map((m) => m.date).filter((d) => d > 0);
    insertMeta.run('min_date', String(Math.min(...dates)));
    insertMeta.run('max_date', String(Math.max(...dates)));
  })();

  db.close();
}

if (import.meta.main) {
  const out = process.argv[2];
  if (!out) {
    console.error('usage: bun tests/fixtures/make-fixture-db.ts <output.db>');
    process.exit(1);
  }
  buildFixtureDb(out);
  console.log(`wrote ${out} (${MESSAGES.length} messages)`);
}
