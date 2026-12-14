// Optionally check the typedstream decoder against a reference database by sampling message IDs.
// Report only IDs and lengths for discrepancies.

import { Database } from 'bun:sqlite';
import { formatCount, formatPct, type Logger } from './log.ts';
import { cleanText, extractMessageText } from './typedstream.ts';

export interface DecoderMismatch {
  id: number;
  ourLength: number;
  legacyLength: number;
}

export interface DecoderVerification {
  sampleTarget: number;
  /** rows with text on both sides that were compared */
  compared: number;
  agreed: number;
  agreementPct: number;
  mismatches: DecoderMismatch[];
  /** sampled rows where the legacy decoder produced text but ours did not (ids only) */
  ourNullLegacyText: number[];
  /** sampled rows where we produced text but the legacy did not */
  legacyNullOurText: number;
  /** random rowids probed (including gaps and rows without text on either side) */
  attempts: number;
}

export interface VerifyDecoderOptions {
  snapshotPath: string;
  legacyPath: string;
  sampleSize?: number;
  /** PRNG seed so a run can be reproduced */
  seed?: number;
}

interface SnapshotRow {
  text: string | null;
  attributedBody: Uint8Array | null;
}

interface LegacyRow {
  text: string | null;
}

interface Bounds {
  lo: number | null;
  hi: number | null;
}

export const DEFAULT_SAMPLE_SIZE = 5000;
export const AGREEMENT_TARGET_PCT = 99.5;
const MAX_ATTEMPT_FACTOR = 8;
const MAX_REPORTED_MISMATCHES = 10;

/** Small deterministic PRNG (mulberry32). */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function verifyDecoder(options: VerifyDecoderOptions): DecoderVerification {
  const sampleTarget = options.sampleSize ?? DEFAULT_SAMPLE_SIZE;
  const random = createRandom(options.seed ?? 20261010);
  const snapshot = new Database(options.snapshotPath, { readonly: true });
  const legacy = new Database(options.legacyPath, { readonly: true });
  try {
    const bounds = snapshot.query<Bounds, []>('SELECT min(ROWID) AS lo, max(ROWID) AS hi FROM message').get();
    if (!bounds || bounds.lo === null || bounds.hi === null) {
      throw new Error(`${options.snapshotPath}: message table is empty`);
    }
    const snapshotRow = snapshot.query<SnapshotRow, [number]>('SELECT text, attributedBody FROM message WHERE ROWID = ?');
    const legacyRow = legacy.query<LegacyRow, [number]>('SELECT text FROM messages WHERE msg_rowid = ?');

    const seen = new Set<number>();
    const result: DecoderVerification = {
      sampleTarget,
      compared: 0,
      agreed: 0,
      agreementPct: 0,
      mismatches: [],
      ourNullLegacyText: [],
      legacyNullOurText: 0,
      attempts: 0,
    };
    const span = bounds.hi - bounds.lo + 1;
    const maxAttempts = sampleTarget * MAX_ATTEMPT_FACTOR;

    while (result.compared < sampleTarget && result.attempts < maxAttempts) {
      result.attempts++;
      const id = bounds.lo + Math.floor(random() * span);
      if (seen.has(id)) continue;
      seen.add(id);

      const row = snapshotRow.get(id);
      if (!row) continue;
      const ours = extractMessageText(row.text, row.attributedBody);
      const theirs = cleanText(legacyRow.get(id)?.text ?? null);
      if (ours === null && theirs === null) continue;
      if (ours === null) {
        result.ourNullLegacyText.push(id);
        continue;
      }
      if (theirs === null) {
        result.legacyNullOurText++;
        continue;
      }
      result.compared++;
      if (ours === theirs) result.agreed++;
      else result.mismatches.push({ id, ourLength: ours.length, legacyLength: theirs.length });
    }
    result.agreementPct = result.compared === 0 ? 0 : (100 * result.agreed) / result.compared;
    return result;
  } finally {
    snapshot.close();
    legacy.close();
  }
}

/** Prints the verification outcome (ids and lengths only). Returns true when the target is met. */
export function reportVerification(v: DecoderVerification, log: Logger): boolean {
  const ok = v.compared >= v.sampleTarget && v.agreementPct >= AGREEMENT_TARGET_PCT;
  log.log(
    `decoder check vs legacy: ${formatCount(v.agreed)} / ${formatCount(v.compared)} agree ` +
      `(${v.agreementPct.toFixed(3)}%, target ${AGREEMENT_TARGET_PCT}%) from ${formatCount(v.attempts)} probes; ` +
      `ours-null/legacy-text ${v.ourNullLegacyText.length}, legacy-null/ours-text ${v.legacyNullOurText}`,
  );
  if (v.mismatches.length > 0) {
    log.log(`  mismatches (rowid: our length vs legacy length), showing ${Math.min(v.mismatches.length, MAX_REPORTED_MISMATCHES)} of ${v.mismatches.length}:`);
    for (const m of v.mismatches.slice(0, MAX_REPORTED_MISMATCHES)) {
      log.log(`    rowid ${m.id}: ${m.ourLength} vs ${m.legacyLength}`);
    }
  }
  if (v.ourNullLegacyText.length > 0) {
    log.log(`  rows where legacy has text and we decoded nothing (ids): ${v.ourNullLegacyText.slice(0, MAX_REPORTED_MISMATCHES).join(', ')}`);
  }
  if (!ok) {
    log.warn(`decoder agreement ${formatPct(v.agreed, v.compared, 3)} is below the ${AGREEMENT_TARGET_PCT}% target`);
  }
  return ok;
}
