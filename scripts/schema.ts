// Keep the importer and demo fixture compatible with the SQLite schema described in docs/SPEC.md.
// Tables and indexes are split so the builder can bulk-load first and index afterwards.

// 2: *_folded name columns (foldName), searchable_count on contacts/handles/chats, partial indexes over normal messages.
// 3: attachments.path (absolute file path) and attachments.preview_format (image previews).
export const SCHEMA_VERSION = '3';

export const SCHEMA_TABLES_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);

-- message_count: every message in any chat where the party participates (both directions), tapbacks and group events
-- included. searchable_count: the subset the default search returns (is_system = 0 AND is_reaction = 0).
-- *_folded: foldName() of the display column (case/diacritic-insensitive matching).
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY,
  display_name TEXT NOT NULL,
  display_name_folded TEXT NOT NULL,
  first_name TEXT, last_name TEXT, organization TEXT, nickname TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  searchable_count INTEGER NOT NULL DEFAULT 0,
  last_date INTEGER
);

CREATE TABLE handles (
  id INTEGER PRIMARY KEY,
  raw TEXT NOT NULL,
  normalized TEXT NOT NULL,
  kind TEXT NOT NULL,
  service TEXT,
  contact_id INTEGER,
  display_name TEXT NOT NULL,
  display_name_folded TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  searchable_count INTEGER NOT NULL DEFAULT 0,
  last_date INTEGER
);

CREATE TABLE chats (
  id INTEGER PRIMARY KEY,
  guid TEXT, identifier TEXT NOT NULL,
  is_group INTEGER NOT NULL,
  display_name TEXT,
  title TEXT NOT NULL,
  title_folded TEXT NOT NULL,
  service TEXT,
  participant_count INTEGER NOT NULL,
  message_count INTEGER NOT NULL, searchable_count INTEGER NOT NULL DEFAULT 0, first_date INTEGER, last_date INTEGER
);
CREATE TABLE chat_participants (chat_id INTEGER NOT NULL, handle_id INTEGER NOT NULL, PRIMARY KEY (chat_id, handle_id));

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  guid TEXT NOT NULL,
  chat_id INTEGER,
  handle_id INTEGER,
  is_from_me INTEGER NOT NULL,
  date INTEGER NOT NULL,
  date_read INTEGER, date_delivered INTEGER,
  text TEXT,
  service TEXT,
  item_type INTEGER NOT NULL,
  is_system INTEGER NOT NULL,
  is_reaction INTEGER NOT NULL,
  reaction_kind TEXT,
  reaction_emoji TEXT,
  associated_guid TEXT,
  reply_to_guid TEXT,
  is_edited INTEGER NOT NULL,
  has_attachment INTEGER NOT NULL, attachment_count INTEGER NOT NULL DEFAULT 0,
  is_audio INTEGER NOT NULL DEFAULT 0
);

-- path: absolute path of the file as recorded by Messages (may no longer exist).
-- preview_format: set only for images we can show (shared/attachments.ts PreviewFormat) whose file existed inside
-- ~/Library/Messages/{Attachments,StickerCache} when the index was built; NULL otherwise.
CREATE TABLE attachments (
  id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL,
  name TEXT,
  mime_type TEXT, uti TEXT, total_bytes INTEGER, is_sticker INTEGER NOT NULL DEFAULT 0,
  path TEXT, preview_format TEXT
);

CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='id',
                                             tokenize = "unicode61 remove_diacritics 2");
`;

export const SCHEMA_INDEXES_SQL = `
CREATE INDEX contacts_display_name_folded ON contacts(display_name_folded);
CREATE INDEX handles_normalized ON handles(normalized);
CREATE INDEX handles_contact ON handles(contact_id);
CREATE INDEX handles_display_name_folded ON handles(display_name_folded);
CREATE INDEX chats_title_folded ON chats(title_folded);
CREATE INDEX chat_participants_handle ON chat_participants(handle_id);
CREATE INDEX messages_date ON messages(date);
CREATE INDEX messages_chat_date ON messages(chat_id, date);
CREATE INDEX messages_handle_date ON messages(handle_id, date);
CREATE INDEX messages_guid ON messages(guid);
CREATE INDEX messages_assoc ON messages(associated_guid) WHERE associated_guid IS NOT NULL;
CREATE INDEX attachments_message ON attachments(message_id);
-- Partial covering indexes for the default search predicate (is_system = 0 AND is_reaction = 0): filter-only
-- counts, direction/chat/attachment filters and the party split-count read these instead of scanning the table.
-- They only apply when both predicates are in the WHERE, so includeReactions=1 and the context window still use
-- the full indexes above.
CREATE INDEX messages_normal_date ON messages(date) WHERE is_system = 0 AND is_reaction = 0;
CREATE INDEX messages_normal_chat_date ON messages(chat_id, date) WHERE is_system = 0 AND is_reaction = 0;
CREATE INDEX messages_normal_handle_date ON messages(handle_id, date) WHERE is_system = 0 AND is_reaction = 0;
CREATE INDEX messages_normal_from_date ON messages(is_from_me, date) WHERE is_system = 0 AND is_reaction = 0;
CREATE INDEX messages_normal_attachment_date ON messages(date) WHERE has_attachment = 1 AND is_system = 0 AND is_reaction = 0;
`;

/** Names the server and tests can rely on. */
export const SCHEMA_TABLES = ['meta', 'contacts', 'handles', 'chats', 'chat_participants', 'messages', 'attachments', 'messages_fts'] as const;
export const SCHEMA_INDEXES = [
  'contacts_display_name_folded',
  'handles_normalized',
  'handles_contact',
  'handles_display_name_folded',
  'chats_title_folded',
  'chat_participants_handle',
  'messages_date',
  'messages_chat_date',
  'messages_handle_date',
  'messages_guid',
  'messages_assoc',
  'attachments_message',
  'messages_normal_date',
  'messages_normal_chat_date',
  'messages_normal_handle_date',
  'messages_normal_from_date',
  'messages_normal_attachment_date',
] as const;
