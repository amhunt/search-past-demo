// Snippet splitting and client-side highlighting (web/src/lib/snippet.ts). Pure module; no DOM needed.

import { describe, expect, test } from 'bun:test';
import { SNIPPET_END as E, SNIPPET_START as S } from '../shared/api-types.ts';
import { flattenSnippet, highlightTerms, snippetParts, splitSnippet } from '../web/src/lib/snippet.ts';

describe('splitSnippet', () => {
  test('plain text is one unmarked part', () => {
    expect(splitSnippet('see you at 5')).toEqual([{ text: 'see you at 5', hit: false }]);
  });

  test('empty input and bare markers produce no parts', () => {
    expect(splitSnippet('')).toEqual([]);
    expect(splitSnippet(`${S}${E}`)).toEqual([]);
    expect(splitSnippet(`${S}${E}${S}${E}`)).toEqual([]);
  });

  test('marked spans become hit parts', () => {
    expect(splitSnippet(`a ${S}b${E} c`)).toEqual([
      { text: 'a ', hit: false },
      { text: 'b', hit: true },
      { text: ' c', hit: false },
    ]);
  });

  test('adjacent and multiple hits keep their order', () => {
    expect(splitSnippet(`${S}x${E}${S}y${E}`)).toEqual([
      { text: 'x', hit: true },
      { text: 'y', hit: true },
    ]);
    expect(splitSnippet(`…${S}one${E} two ${S}three${E}…`)).toEqual([
      { text: '…', hit: false },
      { text: 'one', hit: true },
      { text: ' two ', hit: false },
      { text: 'three', hit: true },
      { text: '…', hit: false },
    ]);
  });

  test('tolerates unbalanced markers', () => {
    expect(splitSnippet(`a ${S}rest`)).toEqual([
      { text: 'a ', hit: false },
      { text: 'rest', hit: true },
    ]);
    expect(splitSnippet(`stray${E} end`)).toEqual([
      { text: 'stray', hit: false },
      { text: ' end', hit: false },
    ]);
    expect(splitSnippet(`${S}${S}double${E}`)).toEqual([{ text: 'double', hit: true }]);
  });

  test('iterates by code point so emoji and astral characters are not split', () => {
    expect(splitSnippet(`🎉 ${S}café${E} 👩‍💻`)).toEqual([
      { text: '🎉 ', hit: false },
      { text: 'café', hit: true },
      { text: ' 👩‍💻', hit: false },
    ]);
  });
});

describe('highlightTerms', () => {
  test('no usable terms leaves the text unmarked', () => {
    expect(highlightTerms('hello', [])).toEqual([{ text: 'hello', hit: false }]);
    // single characters are too noisy to highlight
    expect(highlightTerms('hello', ['h', 'e'])).toEqual([{ text: 'hello', hit: false }]);
    expect(highlightTerms('hello', ['  ', '*'])).toEqual([{ text: 'hello', hit: false }]);
  });

  test('matches case-insensitively and marks every occurrence', () => {
    expect(highlightTerms('Coffee? coffee! COFFEE', ['coffee'])).toEqual([
      { text: 'Coffee', hit: true },
      { text: '? ', hit: false },
      { text: 'coffee', hit: true },
      { text: '! ', hit: false },
      { text: 'COFFEE', hit: true },
    ]);
  });

  test('prefix terms match the start of longer words', () => {
    expect(highlightTerms('coffeehouse', ['coff*'])).toEqual([
      { text: 'coff', hit: true },
      { text: 'eehouse', hit: false },
    ]);
  });

  test('phrases match literally and regex metacharacters are escaped', () => {
    expect(highlightTerms('we said see you at 5 ok', ['see you at 5'])).toEqual([
      { text: 'we said ', hit: false },
      { text: 'see you at 5', hit: true },
      { text: ' ok', hit: false },
    ]);
    expect(highlightTerms('learn c++ or a.b (soon)', ['c++', 'a.b', '(soon)'])).toEqual([
      { text: 'learn ', hit: false },
      { text: 'c++', hit: true },
      { text: ' or ', hit: false },
      { text: 'a.b', hit: true },
      { text: ' ', hit: false },
      { text: '(soon)', hit: true },
    ]);
    // "a.b" must not match "axb"
    expect(highlightTerms('axb', ['a.b'])).toEqual([{ text: 'axb', hit: false }]);
  });

  test('no match leaves one unmarked part; a full match is one hit', () => {
    expect(highlightTerms('nothing here', ['coffee'])).toEqual([{ text: 'nothing here', hit: false }]);
    expect(highlightTerms('coffee', ['coffee'])).toEqual([{ text: 'coffee', hit: true }]);
  });

  test('the parts always concatenate back to the original text', () => {
    const text = 'Déjà vu: coffee, Coffee and coffeehouse at 5';
    const join = (parts: { text: string }[]) => parts.map((p) => p.text).join('');
    expect(join(highlightTerms(text, ['coffee', 'vu']))).toBe(text);
    expect(join(highlightTerms(text, ['coff*', 'at 5']))).toBe(text);
  });
});

describe('flattenSnippet / snippetParts', () => {
  test('newlines (with surrounding spaces) collapse to one space', () => {
    expect(flattenSnippet('a\nb')).toBe('a b');
    expect(flattenSnippet('a  \n\n  b\r\n c')).toBe('a b c');
    expect(flattenSnippet('no newline')).toBe('no newline');
  });

  test('server marks win over client-side terms', () => {
    expect(snippetParts(`x ${S}y${E}`, ['x'])).toEqual([
      { text: 'x ', hit: false },
      { text: 'y', hit: true },
    ]);
  });

  test('falls back to term highlighting when nothing is marked, after flattening', () => {
    expect(snippetParts('see\nyou soon', ['you'])).toEqual([
      { text: 'see ', hit: false },
      { text: 'you', hit: true },
      { text: ' soon', hit: false },
    ]);
    expect(snippetParts('plain', [])).toEqual([{ text: 'plain', hit: false }]);
  });
});
