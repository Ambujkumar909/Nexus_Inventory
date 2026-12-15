import { sql } from 'kysely';
import type { Executor } from '../../db/database';

/**
 * Seals queued audit events into the hash chain (migration 0015) until none
 * are left or `maxBatches` batches are done. Returns how many were sealed.
 */
export async function sealAuditEvents(db: Executor, batchSize = 5000, maxBatches = 20): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const { rows } = await sql<{ n: number }>`SELECT nexus_audit_seal(${batchSize}) AS n`.execute(db);
    const n = Number(rows[0]?.n ?? 0);
    total += n;
    if (n < batchSize) break;
  }
  return total;
}

export interface ChainProblem {
  problem: string;
  seq: string | null;
  event_id: string | null;
}

export interface ChainHead {
  seq: string;
  hash: string;
}

/** The latest link: keep a copy of it away from the server to catch a rebuilt chain later. */
export async function chainHead(db: Executor): Promise<ChainHead | null> {
  const { rows } = await sql<ChainHead>`SELECT seq::text AS seq, encode(hash, 'hex') AS hash FROM audit_chain ORDER BY audit_chain.seq DESC LIMIT 1`.execute(db);
  return rows[0] ?? null;
}

/** Checks the whole chain, and that an earlier saved head is still there unchanged. */
export async function verifyAuditChain(db: Executor, savedHead?: ChainHead): Promise<ChainProblem[]> {
  const { rows } = savedHead
    ? await sql<ChainProblem>`SELECT problem, seq::text AS seq, event_id::text AS event_id FROM nexus_audit_verify(${savedHead.seq}::bigint, decode(${savedHead.hash}, 'hex'))`.execute(db)
    : await sql<ChainProblem>`SELECT problem, seq::text AS seq, event_id::text AS event_id FROM nexus_audit_verify()`.execute(db);
  return rows;
}
