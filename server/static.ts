// Serves the built web app from web/dist with path-traversal protection and an SPA fallback.

import { existsSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';

function text(body: string, status: number): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': NO_CACHE } });
}

const DEV_HINT = `search-past: web/dist is not built.

For development run \`bun run dev\` and open http://127.0.0.1:4818 (vite proxies /api to this server).
For a production build run \`bun run build\`, then restart with \`bun run start\`.
The JSON API is available under /api (try /api/health).
`;

/** Resolves a request path to a real file inside `distDir`, or null when it is outside / missing / not a file. */
function resolveInside(distDir: string, requestPath: string): string | null {
  const target = resolve(distDir, `.${requestPath.startsWith('/') ? requestPath : `/${requestPath}`}`);
  if (target !== distDir && !target.startsWith(distDir + sep)) return null;
  try {
    const real = realpathSync(target);
    if (real !== distDir && !real.startsWith(distDir + sep)) return null; // symlink escaping dist
    return statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function fileResponse(path: string, method: string, cacheControl: string, status = 200): Response {
  const file = Bun.file(path);
  const headers: Record<string, string> = {
    'content-type': file.type || 'application/octet-stream',
    'cache-control': cacheControl,
    'content-length': String(file.size),
  };
  if (method === 'HEAD') return new Response(null, { status, headers });
  return new Response(file, { status, headers });
}

export interface StaticHandler {
  (req: Request, pathname: string): Response;
}

/**
 * `distDir` is checked on every request so a `bun run build` while the server is running takes effect.
 * When it is missing, `/` answers with a plain-text hint and everything else is 404.
 */
export function createStaticHandler(distDir: string): StaticHandler {
  return (req, pathname) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return text('Method not allowed', 405);

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return text('Bad request', 400);
    }
    if (decoded.includes('\0')) return text('Bad request', 400);
    // No asset or SPA route ever has a `..` segment; a request that still carries one after decoding
    // (`/assets/..%2findex.html`) is a probe, not a page, so it gets no file and no cache header.
    if (decoded.split('/').includes('..')) return text('Not found', 404);

    if (!existsSync(distDir)) {
      return decoded === '/' || decoded === '/index.html' ? text(DEV_HINT, 200) : text('Not found', 404);
    }
    const realDist = realpathSync(distDir);

    const file = resolveInside(realDist, decoded === '/' ? '/index.html' : decoded);
    if (file) {
      // Only content-hashed files under dist/assets may be cached for a year; decide by where the resolved
      // file lives, not by the request text, so no spelling of a path can pin the mutable HTML shell.
      const cache = file.startsWith(join(realDist, 'assets') + sep) ? IMMUTABLE : NO_CACHE;
      return fileResponse(file, req.method, cache);
    }
    // Hashed assets that do not exist are a real 404; everything else falls back to the SPA shell.
    if (decoded.startsWith('/assets/')) return text('Not found', 404);
    const index = resolveInside(realDist, '/index.html');
    if (!index) return text('Not found', 404);
    return fileResponse(index, req.method, NO_CACHE);
  };
}
