// Opens data/search.db read-only and validates that it looks like an index we built.

import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const DEFAULT_DB_PATH = resolve(import.meta.dir, '../data/search.db');

const REQUIRED_TABLES = ['meta', 'contacts', 'handles', 'chats', 'chat_participants', 'messages', 'attachments', 'messages_fts'];

/**
 * meta.schema_version this server is written against. Version 2 added the folded name columns
 * (`contacts.display_name_folded`, `handles.display_name_folded`, `chats.title_folded`) and the
 * `searchable_count` columns the name filters and autocompletes rely on; version 3 added
 * `attachments.path` / `attachments.preview_format` for image previews.
 */
export const REQUIRED_SCHEMA_VERSION = '3';

/** `SEARCH_DB` overrides the default location (used by tests). */
export function resolveDbPath(env: Record<string, string | undefined> = process.env): string {
  const override = env.SEARCH_DB;
  return override && override.trim() !== '' ? resolve(override) : DEFAULT_DB_PATH;
}

export function openDatabase(path: string): Database {
  if (!existsSync(path)) {
    throw new Error(`Search index not found at ${path}.\nBuild it first with: bun run build-index`);
  }
  let db: Database;
  try {
    db = new Database(path, { readonly: true });
  } catch (err) {
    throw new Error(`Could not open search index at ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const present = new Set(
    db
      .query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type IN ('table', 'view')`)
      .all()
      .map((r) => r.name),
  );
  const missing = REQUIRED_TABLES.filter((t) => !present.has(t));
  if (missing.length > 0) {
    db.close();
    throw new Error(
      `Search index at ${path} is missing table(s) ${missing.join(', ')}; it is incomplete or from an older build.\nRebuild it with: bun run build-index`,
    );
  }
  const version = readMeta(db).get('schema_version') ?? '(none)';
  if (version !== REQUIRED_SCHEMA_VERSION) {
    db.close();
    throw new Error(
      `Search index at ${path} has schema version ${version}; this server needs version ${REQUIRED_SCHEMA_VERSION}.\nRebuild it with: bun run build-index`,
    );
  }
  // Connection-level tuning; all of these are legal on a read-only connection and are per-connection
  // settings, so this is the one place they live.
  db.exec('PRAGMA query_only = 1');
  db.exec('PRAGMA cache_size = -65536'); // 64 MiB page cache
  // Read-only cursors can fetch pages directly from a lazy mapping. The builder replaces
  // the whole file atomically, so open mappings keep pointing at the original index.
  db.exec('PRAGMA mmap_size = 1073741824');
  return db;
}

export function readMeta(db: Database): Map<string, string> {
  const rows = db.query<{ key: string; value: string | null }, []>('SELECT key, value FROM meta').all();
  const meta = new Map<string, string>();
  for (const row of rows) if (row.value !== null) meta.set(row.key, row.value);
  return meta;
}
