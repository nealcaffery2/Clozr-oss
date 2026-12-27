// A throwaway Postgres (PGlite, in process) with the slice of the CLOZR schema
// that the seller dedupe migrations touch, then 502's vendor matcher, 571 and
// 572 run as written. Used by tools/seller-resolve.test.ts and seller-merge.test.ts.
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

const file = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

export async function sellerTestDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pg_trgm } });
  await db.exec(file('./fixtures/seller-schema.sql'));
  const m502 = file('../supabase/migrations/502_dealsubmit_vendor_match.sql');
  await db.exec(m502.slice(0, m502.indexOf('create or replace function public.ingest_apply_flat')));
  await db.exec(file('../supabase/migrations/571_seller_dedupe.sql'));
  await db.exec(file('../supabase/migrations/572_seller_merge.sql'));
  await db.exec(file('../supabase/migrations/575_seller_match_tighten.sql'));
  return db;
}

/** First column of the first row. */
export async function one<T = unknown>(db: PGlite, sql: string, params: unknown[] = []): Promise<T> {
  const r = await db.query<Record<string, unknown>>(sql, params);
  const row = r.rows[0];
  return (row ? Object.values(row)[0] : undefined) as T;
}

/** Calls resolve_or_create_seller and returns its jsonb. */
export async function resolve(db: PGlite, ws: number, payload: Record<string, unknown>) {
  return one<{ seller_id: number | null; contact_id: number | null; vendor_id: number | null; matched_by: string | null; created: boolean; queued: number | null }>(
    db, 'select public.resolve_or_create_seller($1, $2::jsonb) as r', [ws, JSON.stringify(payload)]);
}
