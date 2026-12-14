// Entry point: `bun server/index.ts` (or `bun run start` / `bun run dev`).
// Serves the JSON API under /api and the built web app from web/dist on http://127.0.0.1:4817.

import type { Database } from 'bun:sqlite';
import type { Server } from 'bun';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.ts';
import type { AttachmentPreviewOptions } from './attachments.ts';
import { openDatabase, resolveDbPath } from './db.ts';
import { getHealth, getStats } from './parties.ts';

export const DEFAULT_PORT = 4817;
export const DEFAULT_DIST_DIR = resolve(import.meta.dir, '../web/dist');

export interface ServerOptions {
  /** 0 picks an ephemeral port (tests) */
  port: number;
  hostname?: string;
  dbPath: string;
  distDir?: string;
  log?: (line: string) => void;
  /** disables the startup banner */
  quiet?: boolean;
  /** image preview roots / cache dir / converter (tests point these at a fixture) */
  attachmentPreviews?: Partial<AttachmentPreviewOptions>;
}

export interface RunningServer {
  server: Server<undefined>;
  db: Database;
  port: number;
  url: string;
  stop(): void;
}

export function startServer(opts: ServerOptions): RunningServer {
  const hostname = opts.hostname ?? '127.0.0.1';
  const distDir = opts.distDir ?? DEFAULT_DIST_DIR;
  const db = openDatabase(opts.dbPath);
  // A non-default bind hostname must stay reachable under its own name.
  const app = createApp({
    db,
    distDir,
    allowedHosts: [hostname],
    ...(opts.log ? { log: opts.log } : {}),
    ...(opts.attachmentPreviews ? { attachmentPreviews: opts.attachmentPreviews } : {}),
  });

  const server = Bun.serve({
    hostname,
    port: opts.port,
    development: false,
    fetch: app.fetch,
    error(err) {
      console.error(err.stack ?? err.message);
      return Response.json({ error: 'Internal server error' }, { status: 500 });
    },
  });

  const port = server.port ?? opts.port;
  const url = `http://${hostname}:${port}`;
  // Warm the memoised stats once the port is open, so the first /api/stats hit is instant.
  setTimeout(() => {
    try {
      getStats(db);
    } catch (err) {
      console.error(`stats warm-up failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, 0);
  if (!opts.quiet) {
    const health = getHealth(db);
    const web = existsSync(distDir) ? `web: ${distDir}` : 'web: not built (dev mode; use bun run dev)';
    console.log(`search-past API listening on ${url} (db: ${opts.dbPath}, ${health.messageCount.toLocaleString('en-US')} messages; ${web})`);
  }

  return {
    server,
    db,
    port,
    url,
    stop() {
      server.stop(true);
      db.close();
    },
  };
}

function portFromEnv(): number {
  const raw = process.env.PORT;
  if (raw === undefined || raw.trim() === '') return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT "${raw}": expected an integer between 0 and 65535`);
  }
  return port;
}

if (import.meta.main) {
  try {
    const running = startServer({ port: portFromEnv(), dbPath: resolveDbPath() });
    const shutdown = (): void => {
      running.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (err) {
    console.error(`search-past: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
