// Pure helpers behind <Snippet>: split the server's marked snippet into parts, or mark terms ourselves.
import { SNIPPET_END, SNIPPET_START } from '@shared/api-types';

export interface SnippetPart {
  text: string;
  hit: boolean;
}

/** Split FTS snippet text on the \u0001 … \u0002 markers. Tolerates unbalanced markers. */
export function splitSnippet(snippet: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let buffer = '';
  let inHit = false;
  for (const ch of snippet) {
    if (ch === SNIPPET_START) {
      if (buffer) parts.push({ text: buffer, hit: inHit });
      buffer = '';
      inHit = true;
    } else if (ch === SNIPPET_END) {
      if (buffer) parts.push({ text: buffer, hit: inHit });
      buffer = '';
      inHit = false;
    } else {
      buffer += ch;
    }
  }
  if (buffer) parts.push({ text: buffer, hit: inHit });
  return parts;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Client-side fallback when the server did not mark anything (e.g. no FTS text): highlight the plain terms
 * from `parsed.terms`. Prefix terms (`coff*`) match word starts; phrases match literally. Terms shorter than
 * two characters are ignored so a stray letter does not light up the whole snippet.
 */
export function highlightTerms(text: string, terms: readonly string[]): SnippetPart[] {
  const cleaned = terms.map((t) => t.replace(/\*+$/, '').trim()).filter((t) => t.length >= 2);
  if (!cleaned.length) return [{ text, hit: false }];
  const pattern = new RegExp(cleaned.map(escapeRegExp).join('|'), 'giu');
  const parts: SnippetPart[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const start = m.index;
    if (start > last) parts.push({ text: text.slice(last, start), hit: false });
    parts.push({ text: m[0], hit: true });
    last = start + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), hit: false });
  return parts;
}

/** Collapse newlines (and surrounding spaces) so a snippet reads as one line in a result row. */
export function flattenSnippet(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ');
}

/** Parts to render for a snippet: the server's marks when present, otherwise our own term highlighting. */
export function snippetParts(text: string, terms: readonly string[]): SnippetPart[] {
  const flat = flattenSnippet(text);
  const marked = splitSnippet(flat);
  if (marked.some((p) => p.hit)) return marked;
  return highlightTerms(flat, terms);
}
