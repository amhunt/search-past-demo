// Image-preview rules shared by the index builder (which decides what is previewable) and the server
// (which serves previews). Dependency-free apart from node:path.

import { join, resolve, sep } from 'node:path';

/** Source formats we can show. Browser-native ones are served as-is at full size; the rest are converted. */
export type PreviewFormat = 'jpeg' | 'png' | 'gif' | 'webp' | 'heic' | 'tiff';

const BY_EXTENSION: Readonly<Record<string, PreviewFormat>> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  gif: 'gif',
  webp: 'webp',
  heic: 'heic',
  heics: 'heic',
  heif: 'heic',
  tif: 'tiff',
  tiff: 'tiff',
};

const BY_MIME: Readonly<Record<string, PreviewFormat>> = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'image/heic-sequence': 'heic',
  'image/tiff': 'tiff',
};

const BY_UTI: Readonly<Record<string, PreviewFormat>> = {
  'public.jpeg': 'jpeg',
  'public.png': 'png',
  'com.compuserve.gif': 'gif',
  'org.webmproject.webp': 'webp',
  'public.heic': 'heic',
  'public.heics': 'heic',
  'public.heif': 'heic',
  'public.tiff': 'tiff',
};

/**
 * The preview format of an attachment, from its file extension first (what is actually on disk), then
 * its MIME type, then its UTI. SVG is deliberately absent: it can carry script.
 */
export function previewFormatOf(
  path: string | null,
  mimeType: string | null,
  uti: string | null,
): PreviewFormat | null {
  const ext = path?.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  if (ext && BY_EXTENSION[ext]) return BY_EXTENSION[ext];
  return BY_MIME[mimeType?.toLowerCase() ?? ''] ?? BY_UTI[uti?.toLowerCase() ?? ''] ?? null;
}

/** Formats every browser can display directly. */
export const BROWSER_NATIVE: ReadonlySet<PreviewFormat> = new Set(['jpeg', 'png', 'gif', 'webp']);

export const CONTENT_TYPES: Readonly<Record<PreviewFormat, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  tiff: 'image/tiff',
};

/** Where Messages keeps attachment files. Previews are only ever read from inside these directories. */
export function messagesAttachmentRoots(home: string): string[] {
  const lib = join(home, 'Library', 'Messages');
  return [join(lib, 'Attachments'), join(lib, 'StickerCache')];
}

/** chat.db stores paths like `~/Library/Messages/Attachments/…`; expand the `~`. */
export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return path;
}

/** True when `path` (already absolute and normalized) is strictly inside one of `roots`. */
export function isInsideRoots(path: string, roots: readonly string[]): boolean {
  const target = resolve(path);
  return roots.some((root) => {
    const r = resolve(root);
    return target.startsWith(r + sep);
  });
}
