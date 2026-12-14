// Handle (phone / email / short code) normalization shared by the index builder and the server.
// Owned by scripts/ (index builder). Keep it dependency-free.
//
// The same function is applied to AddressBook numbers and to chat.db `handle.id` values so that the two
// sources can be joined exactly on `normalized`. When an exact join fails for phones, callers may fall back
// to `phoneSuffixKey` (last 10 digits, only when both sides have at least 10 digits).

export type HandleKind = 'phone' | 'email' | 'shortcode' | 'other';

export interface NormalizedHandle {
  normalized: string;
  kind: HandleKind;
}

/** Keep only ASCII digits. */
export function digitsOnly(s: string): string {
  return s.replace(/\D+/g, '');
}

/** Telephone keypad mapping used for vanity numbers such as "1-800-MY-APPLE". */
const KEYPAD: Readonly<Record<string, string>> = {
  a: '2', b: '2', c: '2',
  d: '3', e: '3', f: '3',
  g: '4', h: '4', i: '4',
  j: '5', k: '5', l: '5',
  m: '6', n: '6', o: '6',
  p: '7', q: '7', r: '7', s: '7',
  t: '8', u: '8', v: '8',
  w: '9', x: '9', y: '9', z: '9',
};

/**
 * Remove a trailing dialing extension or menu sequence from a free-form phone string:
 * `"555-0100 x12"`, `"555-0100 ext. 304"`, `"555-0100 #55"`, `"555-0100,,123"`, `"555-0100;1"`.
 * The extension marker must follow a digit so that vanity letters ("1-800-MAX1") are not mistaken for one.
 */
export function stripExtension(s: string): string {
  const beforePause = s.split(/[;,]/, 1)[0] ?? '';
  return beforePause.replace(/(?<=\d)\s*(?:ext(?:ension)?\.?|x|#)\s*\d{1,7}\s*$/i, '').trim();
}

/** Replace vanity letters with their keypad digits; everything else is left untouched. */
export function vanityToDigits(s: string): string {
  return s.replace(/[a-z]/gi, (ch) => KEYPAD[ch.toLowerCase()] ?? '');
}

const SHORTCODE_MIN = 3;
const SHORTCODE_MAX = 6;
const PHONE_MIN = 7;
/** E.164 allows at most 15 digits; anything longer is an identifier that merely contains digits. */
const PHONE_MAX = 15;

/** `scheme:` identifiers such as `urn:biz:<uuid>` (Apple Business Chat) or `label:<digits>` are never dial strings. */
const SCHEME_PREFIX_RE = /^[a-z][a-z0-9+.-]*:/i;
/**
 * Besides digits and vanity letters, a dial string only carries separators (whitespace, parentheses, dots,
 * any dash, invisible formatting marks) and extension/pause markers. Checked only when letters are present, so
 * a plain number with an unusual separator is still read by `digitsOnly`.
 */
const NON_DIAL_CHAR_RE = /[^\da-z\s()+.#*;,\-\p{Pd}\p{Cf}]/iu;

/**
 * Normalize a raw handle (from chat.db `handle.id` or an AddressBook phone/email) into a canonical key.
 *
 * Rules, in order:
 *  - trim; empty → `other`
 *  - contains `@` → `email`, lower-cased
 *  - a `scheme:` prefix, or letters mixed with characters a dial string never has → `other`, raw trimmed string
 *  - strip a trailing dialing extension; map vanity letters to keypad digits only when the string has fewer than
 *    7 digits of its own (`1-800-MY-APPLE` maps; `555-1234 (cell)` keeps its number)
 *  - a written-out international prefix (`00…`, `011…`) counts as a leading `+`
 *  - more than 15 digits → `other` (not a phone number)
 *  - 3–6 digits → `shortcode` (digits as-is, with or without a `+`)
 *  - 10 digits without `+` → `+1` + digits (US default); 11 digits starting with `1` → `+` + digits
 *  - any other count ≥ 7 digits → `phone`, `+` + digits (best effort, with or without a `+`)
 *  - anything else → `other`, raw trimmed string
 */
export function normalizeHandle(raw: string): NormalizedHandle {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { normalized: '', kind: 'other' };
  if (trimmed.includes('@')) return { normalized: trimmed.toLowerCase(), kind: 'email' };
  if (SCHEME_PREFIX_RE.test(trimmed)) return { normalized: trimmed, kind: 'other' };

  let candidate = stripExtension(trimmed) || trimmed;
  const hasLetters = /[a-z]/i.test(candidate);
  if (hasLetters && NON_DIAL_CHAR_RE.test(candidate)) return { normalized: trimmed, kind: 'other' };
  const hasPlus = candidate.startsWith('+');
  if (hasLetters && /\d/.test(candidate) && digitsOnly(candidate).length < PHONE_MIN) candidate = vanityToDigits(candidate);

  let digits = digitsOnly(candidate);
  if (!digits) return { normalized: trimmed, kind: 'other' };

  let international = hasPlus;
  if (!international && digits.length >= 11 && digits.startsWith('00')) {
    digits = digits.slice(2);
    international = true;
  } else if (!international && digits.length >= 12 && digits.startsWith('011')) {
    digits = digits.slice(3);
    international = true;
  }

  if (digits.length > PHONE_MAX) return { normalized: trimmed, kind: 'other' };
  if (digits.length >= SHORTCODE_MIN && digits.length <= SHORTCODE_MAX) {
    return { normalized: digits, kind: 'shortcode' };
  }
  if (!international && digits.length === 10) return { normalized: `+1${digits}`, kind: 'phone' };
  if (!international && digits.length === 11 && digits.startsWith('1')) {
    return { normalized: `+${digits}`, kind: 'phone' };
  }
  if (digits.length >= PHONE_MIN) return { normalized: `+${digits}`, kind: 'phone' };
  return { normalized: trimmed, kind: 'other' };
}

/** Human-friendly rendering of a normalized handle for when no contact name is known. */
export function formatHandle(normalized: string, kind: HandleKind): string {
  if (kind === 'phone') {
    const d = normalized.replace(/^\+/, '');
    if (d.length === 11 && d.startsWith('1')) {
      return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
    }
    return `+${d}`;
  }
  return normalized;
}

/**
 * Secondary phone-matching key: the last 10 digits. Only defined for phones with at least 10 digits, so a
 * number stored without its country code (or with a different one) can still be matched to a contact.
 */
export function phoneSuffixKey(normalized: string, kind: HandleKind): string | null {
  if (kind !== 'phone') return null;
  const d = digitsOnly(normalized);
  return d.length >= 10 ? d.slice(-10) : null;
}
