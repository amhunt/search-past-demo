// Decode `message.attributedBody` (a NeXT "typedstream"-archived NSAttributedString, not NSKeyedArchiver) to
// plain text.
//
// Example of the supported typedstream layout:
//
//   04 0B 'streamtyped' 81 E8 03 84 01 40 84 84 84 12 'NSAttributedString' 00 84 84 08 'NSObject' 00 85 92
//   84 84 84 08 'NSString' 01 9x 84 01 '+' <length> <utf-8 bytes> 86 84 02 'iI' … (attribute runs follow)
//
// We do not implement a general typedstream reader. We locate the `NSString` class name, the `84 01 2B` tag
// that introduces its UTF-8 payload (a new type string of length 1: "+"), read the typedstream length integer
// and slice that many bytes. The search for the tag stays within PLUS_WINDOW bytes of the class name.

const NSSTRING = new TextEncoder().encode('NSString');
const PLUS = 0x2b;
const TAG_NEW = 0x84;
const TAG_END = 0x86;
/** Bytes after the class name within which the "+" type tag must appear (it is at +4 in practice). */
const PLUS_WINDOW = 32;

const utf8 = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

interface LengthPrefix {
  value: number;
  dataStart: number;
}

/**
 * Read a typedstream integer at `at`: a single byte for 0–127, or a marker byte (0x81 → int16, 0x82 → int32,
 * 0x83 → int64; all little-endian) followed by the value. Returns null when the blob ends mid-integer.
 */
function readLength(blob: Uint8Array, at: number): LengthPrefix | null {
  const head = blob[at];
  if (head === undefined) return null;
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  switch (head) {
    case 0x81:
      if (at + 2 >= blob.length) return null;
      return { value: view.getUint16(at + 1, true), dataStart: at + 3 };
    case 0x82:
      if (at + 4 >= blob.length) return null;
      return { value: view.getUint32(at + 1, true), dataStart: at + 5 };
    case 0x83: {
      if (at + 8 >= blob.length) return null;
      const big = view.getBigUint64(at + 1, true);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      return { value: Number(big), dataStart: at + 9 };
    }
    default:
      return { value: head, dataStart: at + 1 };
  }
}

function indexOfSequence(haystack: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0];
  if (first === undefined) return -1;
  const last = haystack.length - needle.length;
  outer: for (let i = Math.max(0, from); i <= last; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

interface PlusTag {
  at: number;
  /** true when found as the canonical `84 01 2B` type tag, false when only a bare "+" byte was found */
  canonical: boolean;
}

/** Find the "+" that introduces the string payload, searching a bounded window after the class name. */
function findPlusTag(blob: Uint8Array, from: number): PlusTag | null {
  const limit = Math.min(blob.length, from + PLUS_WINDOW);
  for (let i = from; i + 2 < limit; i++) {
    if (blob[i] === TAG_NEW && blob[i + 1] === 0x01 && blob[i + 2] === PLUS) return { at: i + 2, canonical: true };
  }
  for (let i = from; i < limit; i++) {
    if (blob[i] === PLUS) return { at: i, canonical: false };
  }
  return null;
}

/**
 * Extract the plain-text content of an attributedBody blob.
 * Returns null for empty/absent blobs, blobs without an NSString payload, and truncated blobs. Never throws.
 */
export function decodeAttributedBody(blob: Uint8Array | null | undefined): string | null {
  if (!blob || blob.length === 0) return null;
  let from = 0;
  for (;;) {
    const classAt = indexOfSequence(blob, NSSTRING, from);
    if (classAt < 0) return null;
    const headerEnd = classAt + NSSTRING.length;
    from = headerEnd;

    const plus = findPlusTag(blob, headerEnd);
    if (!plus) continue; // no payload tag near this occurrence; scan forward to the next NSString

    const length = readLength(blob, plus.at + 1);
    if (!length) return null; // blob ends inside the length prefix
    const end = length.dataStart + length.value;
    if (end > blob.length) return null; // blob ends inside the payload

    // A bare "+" (not the canonical tag) is only trusted when the payload is followed by the end-of-object
    // marker, which guards against a "+" that merely happened to appear in the header bytes.
    if (!plus.canonical && end < blob.length && blob[end] !== TAG_END) continue;
    return utf8.decode(blob.subarray(length.dataStart, end));
  }
}

/**
 * Characters removed outright:
 *  - U+FFFC (object replacement, marks attachments) and U+FFFD (decoder replacement)
 *  - purely presentational zero-width characters (ZWSP, word joiner, BOM). U+200C/U+200D are kept on purpose:
 *    they are meaningful inside emoji ZWJ sequences and several scripts.
 *  - C0/DEL control characters other than tab, LF and CR. A NUL would truncate the value when bound as a
 *    C string and SQLite's text functions stop at it; U+0001/U+0002 are the API's snippet highlight markers.
 *  - the U+FFFE/U+FFFF noncharacters (a byte-swapped BOM shows up as the sole content of a few messages)
 */
const STRIP_RE = /[￼�￾￿​⁠﻿\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Apply the spec's cleaning rules: strip markers/controls, normalize CR/CRLF to LF, trim; empty → null. */
export function cleanText(s: string | null | undefined): string | null {
  if (s === null || s === undefined) return null;
  const cleaned = s.replace(STRIP_RE, '').replace(/\r\n?/g, '\n').trim();
  return cleaned.length === 0 ? null : cleaned;
}

/**
 * The text of a message row: the plain `text` column when it has content, otherwise the decoded
 * attributedBody. Both go through `cleanText`.
 */
export function extractMessageText(text: string | null, attributedBody: Uint8Array | null): string | null {
  return cleanText(text) ?? cleanText(decodeAttributedBody(attributedBody));
}
