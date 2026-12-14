// Reads the macOS AddressBook (Contacts.app) Core Data SQLite stores and returns name + phone/email records.
//
// The live files under ~/Library are WAL-mode databases that Contacts.app keeps open. To avoid lock contention
// and to never write next to the originals, each store (plus its -wal/-shm siblings) is copied into a scratch
// directory under data/ first; the copy is opened read-only and the scratch directory is removed afterwards.

import { Database } from 'bun:sqlite';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface ContactRecord {
  /** AddressBook ZUNIQUEID (stable across the per-source stores) */
  uniqueId: string;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  organization: string | null;
  nickname: string | null;
  /** raw, free-form values exactly as stored (callers normalize) */
  phones: string[];
  emails: string[];
}

export interface ContactSourceSummary {
  path: string;
  records: number;
  phones: number;
  emails: number;
  /** records without any usable name (skipped) */
  unnamed: number;
}

export interface ContactsResult {
  contacts: ContactRecord[];
  sources: ContactSourceSummary[];
  warnings: string[];
}

export interface LoadContactsOptions {
  /** AddressBook store paths; defaults to `defaultAddressBookPaths()` */
  paths?: string[];
  /** scratch directory for the read-only copies; created and removed by this function */
  tempDir: string;
  home?: string;
}

const STORE_FILENAME = 'AddressBook-v22.abcddb';
const SIDECAR_SUFFIXES = ['-wal', '-shm'] as const;
const CONTACT_ENTITY_NAME = 'ABCDContact';
/** Documented value for ABCDContact; only used when Z_PRIMARYKEY cannot be consulted. */
const FALLBACK_CONTACT_ENTITY = 22;

/** The main store plus every per-account store under Sources/, in a stable order. Missing files are skipped. */
export function defaultAddressBookPaths(home: string = homedir()): string[] {
  const base = join(home, 'Library', 'Application Support', 'AddressBook');
  const paths: string[] = [];
  const root = join(base, STORE_FILENAME);
  if (existsSync(root)) paths.push(root);
  const sourcesDir = join(base, 'Sources');
  if (existsSync(sourcesDir)) {
    for (const entry of readdirSync(sourcesDir).sort()) {
      const candidate = join(sourcesDir, entry, STORE_FILENAME);
      if (existsSync(candidate)) paths.push(candidate);
    }
  }
  return paths;
}

interface RecordRow {
  pk: number;
  uniqueId: string | null;
  first: string | null;
  middle: string | null;
  last: string | null;
  nickname: string | null;
  organization: string | null;
}

interface ValueRow {
  owner: number;
  value: string | null;
}

interface EntityRow {
  ent: number;
  name: string;
  superEnt: number | null;
}

function blank(s: string | null | undefined): string | null {
  const t = s?.trim();
  return t ? t : null;
}

/** Display name = "First [Middle] Last" → organization → nickname → null (record skipped). */
export function composeDisplayName(parts: {
  first: string | null;
  middle: string | null;
  last: string | null;
  organization: string | null;
  nickname: string | null;
}): string | null {
  const name = [parts.first, parts.middle, parts.last]
    .map((p) => blank(p))
    .filter((p): p is string => p !== null)
    .join(' ');
  return name || blank(parts.organization) || blank(parts.nickname);
}

/** Z_ENT values for ABCDContact and every entity inheriting from it (e.g. ABCDSubscribedContact). */
function contactEntityIds(db: Database, sourcePath: string, warnings: string[]): number[] {
  let rows: EntityRow[];
  try {
    rows = db.query<EntityRow, []>('SELECT Z_ENT AS ent, Z_NAME AS name, Z_SUPER AS superEnt FROM Z_PRIMARYKEY').all();
  } catch (err) {
    warnings.push(`${sourcePath}: cannot read Z_PRIMARYKEY (${describe(err)}); assuming Z_ENT ${FALLBACK_CONTACT_ENTITY}`);
    return [FALLBACK_CONTACT_ENTITY];
  }
  const contact = rows.find((r) => r.name === CONTACT_ENTITY_NAME);
  if (!contact) {
    warnings.push(`${sourcePath}: Z_PRIMARYKEY has no ${CONTACT_ENTITY_NAME} entity; assuming Z_ENT ${FALLBACK_CONTACT_ENTITY}`);
    return [FALLBACK_CONTACT_ENTITY];
  }
  const ids = new Set<number>([contact.ent]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (r.superEnt !== null && ids.has(r.superEnt) && !ids.has(r.ent)) {
        ids.add(r.ent);
        grew = true;
      }
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function groupValues(rows: ValueRow[]): Map<number, string[]> {
  const byOwner = new Map<number, string[]>();
  for (const { owner, value } of rows) {
    const v = blank(value);
    if (!v) continue;
    const list = byOwner.get(owner);
    if (list) {
      if (!list.includes(v)) list.push(v);
    } else {
      byOwner.set(owner, [v]);
    }
  }
  return byOwner;
}

function readStore(copyPath: string, sourcePath: string, warnings: string[]): { records: ContactRecord[]; summary: ContactSourceSummary } {
  const db = new Database(copyPath, { readonly: true });
  try {
    const ents = contactEntityIds(db, sourcePath, warnings);
    const placeholders = ents.map(() => '?').join(', ');
    const records = db
      .query<RecordRow, number[]>(
        `SELECT Z_PK AS pk, ZUNIQUEID AS uniqueId, ZFIRSTNAME AS first, ZMIDDLENAME AS middle, ZLASTNAME AS last,
                ZNICKNAME AS nickname, ZORGANIZATION AS organization
           FROM ZABCDRECORD WHERE Z_ENT IN (${placeholders}) ORDER BY Z_PK`,
      )
      .all(...ents);
    const phones = groupValues(
      db
        .query<ValueRow, number[]>(
          `SELECT p.ZOWNER AS owner, p.ZFULLNUMBER AS value
             FROM ZABCDPHONENUMBER p JOIN ZABCDRECORD r ON r.Z_PK = p.ZOWNER
            WHERE r.Z_ENT IN (${placeholders}) ORDER BY p.ZOWNER, p.ZORDERINGINDEX, p.Z_PK`,
        )
        .all(...ents),
    );
    const emails = groupValues(
      db
        .query<ValueRow, number[]>(
          `SELECT e.ZOWNER AS owner, e.ZADDRESS AS value
             FROM ZABCDEMAILADDRESS e JOIN ZABCDRECORD r ON r.Z_PK = e.ZOWNER
            WHERE r.Z_ENT IN (${placeholders}) ORDER BY e.ZOWNER, e.ZORDERINGINDEX, e.Z_PK`,
        )
        .all(...ents),
    );

    const out: ContactRecord[] = [];
    let unnamed = 0;
    for (const r of records) {
      const displayName = composeDisplayName(r);
      if (!displayName) {
        unnamed++;
        continue;
      }
      out.push({
        uniqueId: blank(r.uniqueId) ?? `${sourcePath}#${r.pk}`,
        displayName,
        firstName: blank(r.first),
        lastName: blank(r.last),
        organization: blank(r.organization),
        nickname: blank(r.nickname),
        phones: phones.get(r.pk) ?? [],
        emails: emails.get(r.pk) ?? [],
      });
    }
    let phoneCount = 0;
    let emailCount = 0;
    for (const c of out) {
      phoneCount += c.phones.length;
      emailCount += c.emails.length;
    }
    return { records: out, summary: { path: sourcePath, records: out.length, phones: phoneCount, emails: emailCount, unnamed } };
  } finally {
    db.close();
  }
}

/** Restrict scratch copies to the owner even when the source file has broader permissions. */
function copyStore(sourcePath: string, destDir: string): string {
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const dest = join(destDir, STORE_FILENAME);
  copyFileSync(sourcePath, dest);
  chmodSync(dest, 0o600);
  for (const suffix of SIDECAR_SUFFIXES) {
    const side = `${sourcePath}${suffix}`;
    if (!existsSync(side)) continue;
    copyFileSync(side, `${dest}${suffix}`);
    chmodSync(`${dest}${suffix}`, 0o600);
  }
  return dest;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function mergeInto(target: ContactRecord, extra: ContactRecord): void {
  for (const p of extra.phones) if (!target.phones.includes(p)) target.phones.push(p);
  for (const e of extra.emails) if (!target.emails.includes(e)) target.emails.push(e);
}

/**
 * Load contacts from every readable AddressBook store, deduped by ZUNIQUEID (first store wins; phones/emails
 * from later duplicates are merged in). Never throws because of an unreadable store: it warns and continues,
 * and returns an empty list (with a warning) when nothing is readable.
 */
export function loadContacts(options: LoadContactsOptions): ContactsResult {
  const warnings: string[] = [];
  const sources: ContactSourceSummary[] = [];
  const byUniqueId = new Map<string, ContactRecord>();
  const paths = options.paths ?? defaultAddressBookPaths(options.home);

  if (paths.length === 0) {
    warnings.push('no AddressBook store found; contact names will fall back to formatted handles');
    return { contacts: [], sources, warnings };
  }

  rmSync(options.tempDir, { recursive: true, force: true });
  try {
    paths.forEach((sourcePath, index) => {
      try {
        const copyPath = copyStore(sourcePath, join(options.tempDir, String(index)));
        const { records, summary } = readStore(copyPath, sourcePath, warnings);
        sources.push(summary);
        for (const record of records) {
          const existing = byUniqueId.get(record.uniqueId);
          if (existing) mergeInto(existing, record);
          else byUniqueId.set(record.uniqueId, record);
        }
      } catch (err) {
        warnings.push(`skipping AddressBook store ${sourcePath}: ${describe(err)}`);
      }
    });
  } finally {
    rmSync(options.tempDir, { recursive: true, force: true });
  }

  if (sources.length === 0) {
    warnings.push('no AddressBook store was readable; contact names will fall back to formatted handles');
  }
  return { contacts: [...byUniqueId.values()], sources, warnings };
}
