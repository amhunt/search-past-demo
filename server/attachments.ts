// GET /api/attachments/:id/thumb and /api/attachments/:id/full — image previews for attachments.
//
// Files are read (never written) from Messages' own folders, and only for paths recorded in the index:
// the request carries an attachment id, never a path. Formats browsers cannot display (HEIC, TIFF) and
// every thumbnail are converted to JPEG with macOS `sips` and cached under data/cache/attachments/
// (owner-only). Missing files, unknown ids and failed conversions are 404s; the UI falls back to a
// placeholder.

import type { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  BROWSER_NATIVE,
  CONTENT_TYPES,
  isInsideRoots,
  messagesAttachmentRoots,
  type PreviewFormat,
} from '../shared/attachments.ts';
import { HttpError, notFound } from './http.ts';

export type PreviewVariant = 'thumb' | 'full';

/** Longest edge, in pixels, of each variant when it has to be converted. */
export const VARIANT_MAX_PX: Readonly<Record<PreviewVariant, number>> = { thumb: 480, full: 2560 };

/**
 * Converts `src` to a JPEG at `dest`, scaled down (never up) so its longest edge is at most `maxPx`.
 * Must write `dest` completely or throw.
 */
export type ImageConverter = (src: string, dest: string, maxPx: number) => Promise<void>;

export interface AttachmentPreviewOptions {
  /** directories files must live in (default: ~/Library/Messages/{Attachments,StickerCache}) */
  roots?: readonly string[];
  /** where converted JPEGs are cached */
  cacheDir: string;
  converter?: ImageConverter;
  /** concurrent conversions (each one is a sips process) */
  maxConcurrent?: number;
}

/** Default cache for converted previews: data/cache/attachments (gitignored with the rest of data/). */
export const DEFAULT_PREVIEW_CACHE_DIR = resolve(import.meta.dir, '../data/cache/attachments');

const CONVERT_TIMEOUT_MS = 20_000;
const CACHE_CONTROL = 'private, max-age=86400';

async function runSips(args: string[]): Promise<string> {
  const proc = Bun.spawn(['sips', ...args], { stdout: 'pipe', stderr: 'pipe', timeout: CONVERT_TIMEOUT_MS });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`sips exited with ${proc.signalCode ?? code}`);
  return out;
}

/** The default converter: macOS `sips`, which reads HEIC, TIFF, PNG, JPEG and GIF. */
export const sipsConverter: ImageConverter = async (src, dest, maxPx) => {
  const info = await runSips(['-g', 'pixelWidth', '-g', 'pixelHeight', src]);
  const width = Number(/pixelWidth:\s*(\d+)/.exec(info)?.[1] ?? 0);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(info)?.[1] ?? 0);
  // `sips -Z` scales small images up too, so only pass it when the image is larger than the target.
  const resize = Math.max(width, height) > maxPx ? ['-Z', String(maxPx)] : [];
  await runSips(['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', ...resize, src, '--out', dest]);
  if (!existsSync(dest)) throw new Error('sips produced no output');
};

interface AttachmentFileRow {
  path: string | null;
  preview_format: string | null;
}

function isPreviewFormat(value: string | null): value is PreviewFormat {
  return value !== null && value in CONTENT_TYPES;
}

/** Small counting semaphore so a page of 50 thumbnails does not start 50 sips processes at once. */
function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (active >= max) await new Promise<void>((release) => waiting.push(release));
    active++;
    try {
      return await task();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

function imageResponse(path: string, contentType: string, method: string): Response {
  const file = Bun.file(path);
  const headers: Record<string, string> = {
    'content-type': contentType,
    'content-length': String(file.size),
    'cache-control': CACHE_CONTROL,
    'x-content-type-options': 'nosniff',
    // Opened directly in a tab, the image is shown in a sandboxed document with no script.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  };
  return new Response(method === 'HEAD' ? null : file, { headers });
}

export interface AttachmentPreviews {
  serve(id: number, variant: PreviewVariant, method: string): Promise<Response>;
}

export function createAttachmentPreviews(db: Database, opts: AttachmentPreviewOptions): AttachmentPreviews {
  const roots = (opts.roots ?? messagesAttachmentRoots(homedir())).map((root) => {
    try {
      return realpathSync(root);
    } catch {
      return resolve(root);
    }
  });
  const cacheDir = resolve(opts.cacheDir);
  const convert = opts.converter ?? sipsConverter;
  const limit = createLimiter(opts.maxConcurrent ?? 4);
  const inFlight = new Map<string, Promise<string>>();
  const lookup = db.query<AttachmentFileRow, [number]>('SELECT path, preview_format FROM attachments WHERE id = ?');

  /** Real path of the attachment's file, or null when it is gone or (after resolving symlinks) outside the roots. */
  function sourceFile(path: string): string | null {
    try {
      const real = realpathSync(path);
      return isInsideRoots(real, roots) && statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  }

  function ensureCacheDir(): void {
    if (!existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  }

  /** Converts once per (file, variant); concurrent requests for the same preview share one conversion. */
  async function cachedJpeg(id: number, variant: PreviewVariant, src: string): Promise<string> {
    const st = statSync(src);
    // The source's size and mtime are part of the name, so a changed file (or a reused id after a rebuild
    // from a newer snapshot) never serves a stale preview.
    const key = `${id}-${variant}-${Bun.hash(`${src}\0${st.size}\0${st.mtimeMs}`).toString(36)}`;
    const dest = join(cacheDir, `${key}.jpg`);
    if (existsSync(dest)) return dest;
    const pending = inFlight.get(key);
    if (pending) return pending;
    const job = limit(async () => {
      ensureCacheDir();
      const tmp = join(cacheDir, `${key}.${process.pid}.tmp.jpg`);
      try {
        await convert(src, tmp, VARIANT_MAX_PX[variant]);
        chmodSync(tmp, 0o600);
        renameSync(tmp, dest);
        return dest;
      } finally {
        rmSync(tmp, { force: true });
      }
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, job);
    return job;
  }

  return {
    async serve(id, variant, method) {
      const row = lookup.get(id);
      if (!row) throw notFound('Attachment not found');
      if (!isPreviewFormat(row.preview_format) || row.path === null) throw notFound('No preview for this attachment');
      const src = sourceFile(row.path);
      if (src === null) throw notFound('Attachment file not found');

      const format = row.preview_format;
      // Full size: browser-native files as they are. Thumbnails: GIFs as they are (keeps the animation).
      const passThrough = variant === 'full' ? BROWSER_NATIVE.has(format) : format === 'gif';
      if (passThrough) return imageResponse(src, CONTENT_TYPES[format], method);

      let jpeg: string;
      try {
        jpeg = await cachedJpeg(id, variant, src);
      } catch {
        // No detail: the error can carry the file path.
        throw new HttpError(404, 'Could not convert this image');
      }
      return imageResponse(jpeg, 'image/jpeg', method);
    },
  };
}
