// Case/diacritic folding for name matching. Used by the index builder (to populate the *_folded columns)
// and by the server (to fold user input the same way). Dependency-free; must stay deterministic.

/**
 * Fold a display name / chat title / search term for matching:
 * NFKD → strip combining marks → lowercase → collapse whitespace → trim.
 * "José Núñez" → "jose nunez"; "İstanbul" → "i̇stanbul" is avoided by lowercasing after decomposition.
 */
export function foldName(s: string | null | undefined): string {
  if (!s) return '';
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}
