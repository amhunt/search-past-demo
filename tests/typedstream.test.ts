// Tests for scripts/typedstream.ts.
//  - synthetic typedstream blobs (no real message content)
//  - a data-backed cross-check against the legacy decoder, skipped when data/ files are absent; it prints
//    counts and ids only, never text.

import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cleanText, decodeAttributedBody, extractMessageText } from '../scripts/typedstream.ts';
import { AGREEMENT_TARGET_PCT, verifyDecoder } from '../scripts/verify-decoder.ts';

const DATA_DIR = resolve(import.meta.dir, '..', 'data');
const SNAPSHOT = join(DATA_DIR, 'chat-snapshot.db');
const LEGACY = join(DATA_DIR, 'messages_search.db');
const haveData = existsSync(SNAPSHOT) && existsSync(LEGACY);

const ascii = (s: string): number[] => Array.from(new TextEncoder().encode(s));
const hex = (s: string): number[] => s.split(/\s+/).filter(Boolean).map((b) => parseInt(b, 16));

type LengthMode = 'auto' | 'int16' | 'int32';

function lengthPrefix(n: number, mode: LengthMode): number[] {
  const useInt32 = mode === 'int32' || (mode === 'auto' && n > 0xffff);
  const useInt16 = mode === 'int16' || (mode === 'auto' && n >= 128 && !useInt32);
  if (useInt32) return [0x82, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  if (useInt16) return [0x81, n & 0xff, (n >>> 8) & 0xff];
  return [n];
}

/** Header bytes exactly as Messages.app writes them, up to and including the "+" payload tag. */
const HEADER = [
  ...hex('04 0B'), ...ascii('streamtyped'), ...hex('81 E8 03 84 01 40 84 84 84 12'), ...ascii('NSAttributedString'),
  ...hex('00 84 84 08'), ...ascii('NSObject'), ...hex('00 85 92 84 84 84 08'), ...ascii('NSString'), ...hex('01 94 84 01 2B'),
];
/** End-of-object marker followed by the start of the attribute-run section. */
const TRAILER = hex('86 84 02 69 49 01');

function blobFor(text: string, mode: LengthMode = 'auto'): Uint8Array {
  const payload = ascii(text);
  return Uint8Array.from([...HEADER, ...lengthPrefix(payload.length, mode), ...payload, ...TRAILER, payload.length]);
}

describe('decodeAttributedBody', () => {
  test('decodes a short ASCII payload (single-byte length)', () => {
    expect(decodeAttributedBody(blobFor('Sounds good'))).toBe('Sounds good');
  });

  test('length prefix counts UTF-8 bytes, not characters', () => {
    const text = 'héllo wörld 👋 — ça va?';
    const bytes = new TextEncoder().encode(text).length;
    expect(bytes).toBeGreaterThan(text.length);
    expect(decodeAttributedBody(blobFor(text))).toBe(text);
  });

  test('two-byte little-endian length (0x81) for 128+ byte payloads', () => {
    const exactly128 = 'x'.repeat(128);
    expect(decodeAttributedBody(blobFor(exactly128))).toBe(exactly128);
    const long = 'word '.repeat(600).trim();
    expect(decodeAttributedBody(blobFor(long))).toBe(long);
    expect(decodeAttributedBody(blobFor('short', 'int16'))).toBe('short');
  });

  test('four-byte little-endian length (0x82) for 64 KiB+ payloads', () => {
    const huge = 'y'.repeat(70_000);
    expect(decodeAttributedBody(blobFor(huge))).toBe(huge);
    expect(decodeAttributedBody(blobFor('tiny', 'int32'))).toBe('tiny');
  });

  test('returns null for absent, empty and NSString-less blobs', () => {
    expect(decodeAttributedBody(null)).toBeNull();
    expect(decodeAttributedBody(undefined)).toBeNull();
    expect(decodeAttributedBody(new Uint8Array(0))).toBeNull();
    expect(decodeAttributedBody(Uint8Array.from(ascii('streamtyped with nothing useful')))).toBeNull();
    expect(decodeAttributedBody(Uint8Array.from(hex('04 0B 00 00 2B 05 68 65 6C 6C 6F')))).toBeNull();
  });

  test('returns null (never throws) for truncated blobs', () => {
    const full = blobFor('a message that is long enough to cut ' + 'z'.repeat(200));
    const payloadStart = HEADER.length + 3; // 0x81 + 2 bytes
    expect(decodeAttributedBody(full.subarray(0, HEADER.length))).toBeNull(); // ends right after "+"
    expect(decodeAttributedBody(full.subarray(0, HEADER.length + 1))).toBeNull(); // ends inside the int16 prefix
    expect(decodeAttributedBody(full.subarray(0, HEADER.length + 2))).toBeNull(); // still inside the prefix
    expect(decodeAttributedBody(full.subarray(0, payloadStart + 10))).toBeNull(); // ends inside the payload
    expect(decodeAttributedBody(full.subarray(0, full.length - TRAILER.length - 2))).toBeNull(); // one byte short
  });

  test('payload ending exactly at the end of the blob is accepted', () => {
    const full = blobFor('ends at the edge');
    expect(decodeAttributedBody(full.subarray(0, full.length - TRAILER.length - 1))).toBe('ends at the edge');
  });

  test('a payload containing "+" or "NSString" decodes in full', () => {
    const text = '1+1=2 and NSString is a class name';
    expect(decodeAttributedBody(blobFor(text))).toBe(text);
  });

  test('skips an NSString occurrence that is not followed by a "+" tag and scans forward', () => {
    const decoy = [...ascii('NSString'), ...new Array<number>(40).fill(0)];
    const real = blobFor('found the real one');
    expect(decodeAttributedBody(Uint8Array.from([...decoy, ...real]))).toBe('found the real one');
  });

  test('accepts a bare "+" (non-canonical tag) only when the payload is terminated by 0x86', () => {
    const payload = ascii('bare plus');
    const good = Uint8Array.from([...ascii('NSString'), ...hex('01 94 2B'), payload.length, ...payload, ...TRAILER]);
    expect(decodeAttributedBody(good)).toBe('bare plus');
    const bad = Uint8Array.from([...ascii('NSString'), ...hex('01 94 2B'), payload.length, ...payload, 0x00, 0x00]);
    expect(decodeAttributedBody(bad)).toBeNull();
  });

  test('never throws on arbitrary bytes', () => {
    let seed = 12345;
    const next = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    const base = blobFor('fuzz target ' + 'q'.repeat(300));
    for (let i = 0; i < 300; i++) {
      const len = next() % 200;
      const random = Uint8Array.from({ length: len }, () => next() & 0xff);
      expect(() => decodeAttributedBody(random)).not.toThrow();
      const cut = base.subarray(0, next() % base.length);
      expect(() => decodeAttributedBody(cut)).not.toThrow();
      const mutated = Uint8Array.from(base);
      mutated[next() % mutated.length] = next() & 0xff;
      expect(() => decodeAttributedBody(mutated)).not.toThrow();
    }
  });
});

describe('cleanText', () => {
  test('null and empty inputs become null', () => {
    expect(cleanText(null)).toBeNull();
    expect(cleanText(undefined)).toBeNull();
    expect(cleanText('')).toBeNull();
    expect(cleanText('   \n\t ')).toBeNull();
  });

  test('strips object-replacement, replacement and zero-width characters', () => {
    expect(cleanText('￼')).toBeNull();
    expect(cleanText('￼photo￼')).toBe('photo');
    expect(cleanText('bad�byte')).toBe('badbyte');
    expect(cleanText('​zero⁠width﻿')).toBe('zerowidth');
  });

  test('strips the U+FFFE/U+FFFF noncharacters', () => {
    expect(cleanText('￾')).toBeNull();
    expect(cleanText('￾ok￿')).toBe('ok');
  });

  test('strips control characters except tab and newline', () => {
    expect(cleanText('\u0000')).toBeNull();
    expect(cleanText('\u0000\u0000')).toBeNull();
    expect(cleanText('a\u0000b\u0001c\u0002d\u001Fe\u007Ff')).toBe('abcdef');
    expect(cleanText('col1\tcol2\nrow2')).toBe('col1\tcol2\nrow2');
    expect(cleanText('\u000Bvertical\u000Ctab')).toBe('verticaltab');
  });

  test('keeps ZWJ emoji sequences intact', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    expect(cleanText(family)).toBe(family);
  });

  test('normalizes CRLF and CR to LF, trims, keeps inner newlines', () => {
    expect(cleanText('  line1\r\nline2\rline3  ')).toBe('line1\nline2\nline3');
    expect(cleanText('\n\nhello\n\n')).toBe('hello');
    expect(cleanText('a\n\nb')).toBe('a\n\nb');
  });
});

describe('extractMessageText', () => {
  test('prefers the plain text column when it has content', () => {
    expect(extractMessageText('plain', blobFor('from blob'))).toBe('plain');
  });
  test('falls back to the decoded blob, cleaned', () => {
    expect(extractMessageText(null, blobFor('  ￼from blob  '))).toBe('from blob');
    expect(extractMessageText('   ', blobFor('from blob'))).toBe('from blob');
  });
  test('null when neither has content', () => {
    expect(extractMessageText(null, null)).toBeNull();
    expect(extractMessageText('', blobFor('￼'))).toBeNull();
  });
});

describe.skipIf(!haveData)('decoder cross-check against the legacy database (data-backed)', () => {
  test(
    `agrees with the legacy decoder on >= ${AGREEMENT_TARGET_PCT}% of 5,000 random rows`,
    () => {
      const v = verifyDecoder({ snapshotPath: SNAPSHOT, legacyPath: LEGACY, sampleSize: 5000 });
      // ids and lengths only
      console.log(
        `typedstream cross-check: compared=${v.compared} agreed=${v.agreed} agreement=${v.agreementPct.toFixed(3)}% ` +
          `mismatches=${v.mismatches.length} oursNull=${v.ourNullLegacyText.length} legacyNull=${v.legacyNullOurText}` +
          (v.mismatches.length ? ` sample=${v.mismatches.slice(0, 5).map((m) => `${m.id}(${m.ourLength}/${m.legacyLength})`).join(' ')}` : ''),
      );
      expect(v.compared).toBeGreaterThanOrEqual(5000);
      expect(v.agreementPct).toBeGreaterThanOrEqual(AGREEMENT_TARGET_PCT);
      expect(v.ourNullLegacyText.length).toBe(0);
    },
    120_000,
  );
});
