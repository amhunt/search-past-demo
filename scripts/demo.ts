// The demo always starts from invented messages, even if SEARCH_DB is set.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server/index.ts';
import { buildFixtureDb, JPEG_1X1 } from '../tests/fixtures/make-fixture-db.ts';

const dir = mkdtempSync(join(tmpdir(), 'search-past-demo-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const dbPath = join(dir, 'demo.db');
const attachmentsDir = join(dir, 'attachments');
buildFixtureDb(dbPath, { attachmentsDir });

const running = startServer({
  port: 4819,
  dbPath,
  quiet: true,
  attachmentPreviews: {
    roots: [attachmentsDir],
    cacheDir: join(dir, 'previews'),
    // The sample images are single pixels. Use a JPEG placeholder on every platform.
    converter: async (_src, dest) => {
      await Bun.write(dest, JPEG_1X1);
    },
  },
});

console.log(`Search fictional conversations at ${running.url}/?q=coffee`);
const shutdown = () => {
  running.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
