// Unit tests for shared/normalize.ts. Uses only fictional 555 numbers and example.com addresses.

import { describe, expect, test } from 'bun:test';
import { digitsOnly, formatHandle, normalizeHandle, phoneSuffixKey, stripExtension, vanityToDigits } from '../shared/normalize.ts';

describe('digitsOnly', () => {
  test('keeps only ASCII digits', () => {
    expect(digitsOnly('+1 (503) 555-1234')).toBe('15035551234');
    expect(digitsOnly('abc')).toBe('');
    expect(digitsOnly('')).toBe('');
  });
});

describe('normalizeHandle', () => {
  test('blank input is "other" with an empty key', () => {
    expect(normalizeHandle('')).toEqual({ normalized: '', kind: 'other' });
    expect(normalizeHandle('   ')).toEqual({ normalized: '', kind: 'other' });
  });

  test('emails are trimmed and lower-cased', () => {
    expect(normalizeHandle('  Someone@Example.COM ')).toEqual({ normalized: 'someone@example.com', kind: 'email' });
  });

  test('10-digit US numbers in any formatting get +1', () => {
    for (const raw of ['5035551234', '(503) 555-1234', '503-555-1234', '503.555.1234', '503 555 1234']) {
      expect(normalizeHandle(raw)).toEqual({ normalized: '+15035551234', kind: 'phone' });
    }
  });

  test('11-digit numbers starting with 1 get a +', () => {
    expect(normalizeHandle('15035551234')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('1 (503) 555-1234')).toEqual({ normalized: '+15035551234', kind: 'phone' });
  });

  test('E.164 input is kept as digits with a +', () => {
    expect(normalizeHandle('+15035551234')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('+1 (503) 555-1234')).toEqual({ normalized: '+15035551234', kind: 'phone' });
  });

  test('international numbers with + keep their own country code', () => {
    expect(normalizeHandle('+44 20 7946 0958')).toEqual({ normalized: '+442079460958', kind: 'phone' });
    expect(normalizeHandle('+62 81234 567')).toEqual({ normalized: '+6281234567', kind: 'phone' });
    expect(normalizeHandle('+33 1 55 55 55 55')).toEqual({ normalized: '+33155555555', kind: 'phone' });
  });

  test('written-out international dialing prefixes (00, 011) act like +', () => {
    expect(normalizeHandle('00 44 20 7946 0958')).toEqual({ normalized: '+442079460958', kind: 'phone' });
    expect(normalizeHandle('011 44 20 7946 0958')).toEqual({ normalized: '+442079460958', kind: 'phone' });
    // a 10-digit number that merely starts with 00 is not an international prefix
    expect(normalizeHandle('0012345678')).toEqual({ normalized: '+10012345678', kind: 'phone' });
  });

  test('3–6 digit numbers are short codes, with or without a +', () => {
    expect(normalizeHandle('22395')).toEqual({ normalized: '22395', kind: 'shortcode' });
    expect(normalizeHandle(' 888 ')).toEqual({ normalized: '888', kind: 'shortcode' });
    expect(normalizeHandle('611')).toEqual({ normalized: '611', kind: 'shortcode' });
    expect(normalizeHandle('+22395')).toEqual({ normalized: '22395', kind: 'shortcode' });
    expect(normalizeHandle('123456')).toEqual({ normalized: '123456', kind: 'shortcode' });
  });

  test('other digit counts of 7+ without + are best-effort phones', () => {
    expect(normalizeHandle('447946095812')).toEqual({ normalized: '+447946095812', kind: 'phone' });
    expect(normalizeHandle('1234567')).toEqual({ normalized: '+1234567', kind: 'phone' });
    expect(normalizeHandle('05035551234')).toEqual({ normalized: '+05035551234', kind: 'phone' });
    expect(normalizeHandle('55512345')).toEqual({ normalized: '+55512345', kind: 'phone' });
  });

  test('dialing extensions and pause sequences are stripped', () => {
    expect(normalizeHandle('503-555-1234 x12')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('(503) 555-1234 ext. 304')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('503-555-1234 extension 7')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('5035551234,,123')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('5035551234;1')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('+1 503 555 1234 #55')).toEqual({ normalized: '+15035551234', kind: 'phone' });
  });

  test('vanity letters map to keypad digits', () => {
    expect(normalizeHandle('1-800-MY-APPLE')).toEqual({ normalized: '+18006927753', kind: 'phone' });
    expect(normalizeHandle('1-800-FLOWERS')).toEqual({ normalized: '+18003569377', kind: 'phone' });
    expect(normalizeHandle('1-800-MAX1')).toEqual({ normalized: '+18006291', kind: 'phone' });
  });

  test('words next to a complete number are annotations, not vanity letters', () => {
    expect(normalizeHandle('(503) 555-1234 (cell)')).toEqual({ normalized: '+15035551234', kind: 'phone' });
    expect(normalizeHandle('+1 503 555 1234 work')).toEqual({ normalized: '+15035551234', kind: 'phone' });
  });

  test('scheme-prefixed and non-dial identifiers are "other" even when they contain digits', () => {
    const urn = 'urn:biz:1A2B3C4D-5E6F-7A8B-9C0D-1E2F3A4B5C6D';
    expect(normalizeHandle(urn)).toEqual({ normalized: urn, kind: 'other' });
    expect(normalizeHandle(' urn:biz:1A2B3C4D-5E6F-7A8B-9C0D-1E2F3A4B5C6D ')).toEqual({ normalized: urn, kind: 'other' });
    expect(normalizeHandle('label:5035551234')).toEqual({ normalized: 'label:5035551234', kind: 'other' });
    expect(normalizeHandle("label'label:5035551234")).toEqual({ normalized: "label'label:5035551234", kind: 'other' });
    expect(normalizeHandle('acct_5035551234')).toEqual({ normalized: 'acct_5035551234', kind: 'other' });
  });

  test('unusual separators without letters are still read as digits', () => {
    expect(normalizeHandle('503\u2011555\u20111234')).toEqual({ normalized: '+15035551234', kind: 'phone' }); // non-breaking hyphens
    expect(normalizeHandle('\u202a+1 (503) 555-1234\u202c')).toEqual({ normalized: '+15035551234', kind: 'phone' }); // bidi marks
    expect(normalizeHandle('\u202a1-800-MY-APPLE\u202c')).toEqual({ normalized: '+18006927753', kind: 'phone' });
  });

  test('more than 15 digits is not a phone number', () => {
    expect(normalizeHandle('1234567890123456')).toEqual({ normalized: '1234567890123456', kind: 'other' });
    expect(normalizeHandle('+1234567890123456')).toEqual({ normalized: '+1234567890123456', kind: 'other' });
    expect(normalizeHandle('+123456789012345')).toEqual({ normalized: '+123456789012345', kind: 'phone' });
  });

  test('alphanumeric sender ids without digits stay "other", trimmed', () => {
    expect(normalizeHandle(' PagerDuty ')).toEqual({ normalized: 'PagerDuty', kind: 'other' });
    expect(normalizeHandle('PGRSTATUS')).toEqual({ normalized: 'PGRSTATUS', kind: 'other' });
  });

  test('one or two digits are not a usable handle', () => {
    expect(normalizeHandle('12')).toEqual({ normalized: '12', kind: 'other' });
    expect(normalizeHandle('+1')).toEqual({ normalized: '+1', kind: 'other' });
  });

  test('AddressBook formatting and chat.db E.164 produce the same key', () => {
    expect(normalizeHandle('(503) 555-1234').normalized).toBe(normalizeHandle('+15035551234').normalized);
    expect(normalizeHandle('Someone@Example.com').normalized).toBe(normalizeHandle('someone@example.com').normalized);
    expect(normalizeHandle('22395').normalized).toBe(normalizeHandle('+22395').normalized);
  });
});

describe('stripExtension', () => {
  test('removes trailing extension markers only after a digit', () => {
    expect(stripExtension('555-1234 x12')).toBe('555-1234');
    expect(stripExtension('555-1234 Ext 9')).toBe('555-1234');
    expect(stripExtension('555-1234#12')).toBe('555-1234');
    expect(stripExtension('1-800-MAX1')).toBe('1-800-MAX1');
    expect(stripExtension('555-1234')).toBe('555-1234');
  });

  test('drops everything after a pause/wait character', () => {
    expect(stripExtension('555-1234,,42')).toBe('555-1234');
    expect(stripExtension('555-1234;2')).toBe('555-1234');
  });
});

describe('vanityToDigits', () => {
  test('maps letters by the standard keypad and leaves the rest', () => {
    expect(vanityToDigits('MY-APPLE')).toBe('69-27753');
    expect(vanityToDigits('abcDEF')).toBe('222333');
    expect(vanityToDigits('wxyz')).toBe('9999');
    expect(vanityToDigits('123')).toBe('123');
  });
});

describe('formatHandle', () => {
  test('US numbers are formatted +1 (NXX) NXX-XXXX', () => {
    expect(formatHandle('+15035551234', 'phone')).toBe('+1 (503) 555-1234');
  });
  test('other phones keep + and digits', () => {
    expect(formatHandle('+442079460958', 'phone')).toBe('+442079460958');
    expect(formatHandle('+1234567', 'phone')).toBe('+1234567');
  });
  test('emails, short codes and others pass through', () => {
    expect(formatHandle('someone@example.com', 'email')).toBe('someone@example.com');
    expect(formatHandle('22395', 'shortcode')).toBe('22395');
    expect(formatHandle('PagerDuty', 'other')).toBe('PagerDuty');
  });
});

describe('phoneSuffixKey', () => {
  test('last 10 digits for phones with at least 10 digits', () => {
    expect(phoneSuffixKey('+15035551234', 'phone')).toBe('5035551234');
    expect(phoneSuffixKey('+442079460958', 'phone')).toBe('2079460958');
    expect(phoneSuffixKey('+5035551234', 'phone')).toBe('5035551234');
  });
  test('undefined for short phones and non-phones', () => {
    expect(phoneSuffixKey('+1234567', 'phone')).toBeNull();
    expect(phoneSuffixKey('22395', 'shortcode')).toBeNull();
    expect(phoneSuffixKey('someone@example.com', 'email')).toBeNull();
    expect(phoneSuffixKey('PagerDuty', 'other')).toBeNull();
  });
});
