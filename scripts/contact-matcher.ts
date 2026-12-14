// Joins chat.db handles to AddressBook contacts via shared/normalize.ts.
//  1. exact match on the normalized key (phones, emails, short codes)
//  2. for phones: last-10-digit match, only when it is unambiguous and both sides have ≥ 10 digits

import { normalizeHandle, phoneSuffixKey, type HandleKind } from '../shared/normalize.ts';

export interface MatchableContact {
  id: number;
  phones: ReadonlyArray<string>;
  emails: ReadonlyArray<string>;
}

export interface ContactMatch {
  contactId: number;
  via: 'exact' | 'suffix';
}

export interface MatcherStats {
  /** distinct normalized keys owned by exactly one contact */
  exactKeys: number;
  /** keys claimed by more than one contact (first one wins) */
  conflictingKeys: number;
  /** last-10-digit keys that resolve to exactly one contact */
  suffixKeys: number;
  /** last-10-digit keys shared by several contacts (never used) */
  ambiguousSuffixKeys: number;
}

const AMBIGUOUS = -1;

export class ContactMatcher {
  private readonly exact = new Map<string, number>();
  private readonly suffix = new Map<string, number>();
  private conflictingKeys = 0;

  constructor(contacts: Iterable<MatchableContact>) {
    for (const contact of contacts) {
      for (const raw of [...contact.phones, ...contact.emails]) {
        const { normalized, kind } = normalizeHandle(raw);
        if (!normalized || kind === 'other') continue;
        this.addExact(normalized, contact.id);
        const suffixKey = phoneSuffixKey(normalized, kind);
        if (suffixKey) this.addSuffix(suffixKey, contact.id);
      }
    }
  }

  private addExact(key: string, contactId: number): void {
    const existing = this.exact.get(key);
    if (existing === undefined) this.exact.set(key, contactId);
    else if (existing !== contactId) this.conflictingKeys++;
  }

  private addSuffix(key: string, contactId: number): void {
    const existing = this.suffix.get(key);
    if (existing === undefined) this.suffix.set(key, contactId);
    else if (existing !== contactId) this.suffix.set(key, AMBIGUOUS);
  }

  match(normalized: string, kind: HandleKind): ContactMatch | null {
    if (!normalized || kind === 'other') return null;
    const exact = this.exact.get(normalized);
    if (exact !== undefined) return { contactId: exact, via: 'exact' };
    const suffixKey = phoneSuffixKey(normalized, kind);
    if (!suffixKey) return null;
    const bySuffix = this.suffix.get(suffixKey);
    if (bySuffix === undefined || bySuffix === AMBIGUOUS) return null;
    return { contactId: bySuffix, via: 'suffix' };
  }

  stats(): MatcherStats {
    let ambiguousSuffixKeys = 0;
    for (const v of this.suffix.values()) if (v === AMBIGUOUS) ambiguousSuffixKeys++;
    return {
      exactKeys: this.exact.size,
      conflictingKeys: this.conflictingKeys,
      suffixKeys: this.suffix.size - ambiguousSuffixKeys,
      ambiguousSuffixKeys,
    };
  }
}
