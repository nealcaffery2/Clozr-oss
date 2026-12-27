// One page of the Buyers list from the server (buyers_page, migration 578),
// the shared record-page contract people_page set for sellers (lib/people-page.ts):
// 50 rows, offset, sort and the server-mappable filters in one call, instead
// of the whole buyer corpus in memory.
//
// This backs the DEFAULT-profile main "Buyers" list only. `buyerServerFilters`
// returns the function's jsonb for that list, or null when the open list, a
// filter or the search has no server equivalent (useClozr then keeps the
// in-memory path). Free-text search, the discovered toggle, the type/entity/
// status/location/touches/deal/plan filters and the Compr buckets stay in
// memory, where the Buyers map, search-all and scoring already read the
// corpus; this first cut moves the plain list read (and its owner and
// contact-presence filters) server-side. V-B/#5 can widen the server filters.
//
// shortcut: server filters cover phone/email/owner only; every other Buyers
// filter and search stay in memory. Widen buyers_page + this mapping when
// lesson #5 (unified Find) needs the rest server-side.

'use client';

import { useEffect, useMemo, useState } from 'react';
import type { Buyer } from './clozr-types';
import { mapPagedBuyer, type PagedBuyerRow } from './crm';
import { picksOf } from './multi-filter';
import { SECRET_BLACKLIST_TAG } from './secret-list';
import { supabase } from './supabase';
import { boundedSet } from './bounded-cache';
import { onWorkspaceReset } from './active-workspace';

/** buyers_page's p_filters. Every key optional; see the migration for each. */
export type BuyerPageFilters = {
  owners?: string[]; unassigned?: boolean;
  phone?: 'has' | 'none'; email?: 'has' | 'none';
  not_tags?: string[]; not_ids?: number[];
  ids_only?: boolean;
};
export type BuyerPageSort = 'created' | 'name' | 'status' | 'activity';
export type BuyerPageDir = 'asc' | 'desc';
export type BuyerPageSpec = { filters: BuyerPageFilters; sort: BuyerPageSort; dir: BuyerPageDir };

/** The Buyers sort keys the server can order by (others sort in memory). */
const SORTS: Record<string, BuyerPageSort> = { added: 'created', buyer: 'name', status: 'status', lastActivity: 'activity' };

export type BuyerFilterInput = {
  /** The open list id, and the workspace's buyer profile. */
  list: string; profile: 'default' | 'compr';
  /** The discovered-only toggle. */
  geniusOnly: boolean;
  /** The Buyers search box. */
  q: string;
  /** useClozr buyer filters (V.gf), read by key so this module does not import the hook. */
  gf: Record<string, string | undefined>;
  /** The Buyers sort key and direction. */
  sortKey: string; sortDir: BuyerPageDir;
  /** Rep name to user id, for the Owner filter. */
  teamIds: Record<string, string>;
  /** Buyers hidden this session (Account › secret list), as 'b123' ids. */
  hiddenIds: string[];
};

/** Filters with no server equivalent yet; any set means the in-memory path. */
const CLIENT_ONLY = ['buyerType', 'buyerEntity', 'buyerStatus', 'buyerStage', 'buyerCity', 'buyerState', 'buyerTouches', 'buyerDeal', 'buyerPlan', 'buyerTag', 'buyerRunning'] as const;

/**
 * The server's filters for the open Buyers list and its owner/contact
 * filters, or null when the list, a filter or the search needs the in-memory
 * path. Pure, so tools/buyer-page.test.ts can run it.
 */
export function buyerServerFilters(input: BuyerFilterInput): BuyerPageSpec | null {
  // Only the real-estate desk's main list; search-all and the discovered toggle stay in memory.
  if (input.profile !== 'default' || input.list !== 'buyers' || input.geniusOnly || input.q.trim()) return null;
  const sort = SORTS[input.sortKey];
  if (!sort) return null;
  const { gf } = input;
  if (CLIENT_ONLY.some((k) => gf[k] && gf[k] !== 'Any')) return null;

  const f: BuyerPageFilters = { not_tags: [SECRET_BLACKLIST_TAG] };
  const owners = picksOf(gf.buyerOwner);
  if (owners.length) {
    const ids = owners.filter((o) => o !== 'Unassigned').map((o) => input.teamIds[o]);
    if (ids.some((id) => !id)) return null; // a name we cannot resolve: fall back.
    if (ids.length) f.owners = ids;
    if (owners.includes('Unassigned')) f.unassigned = true;
  }
  const phones = picksOf(gf.buyerPhone);
  if (phones.length === 1) f.phone = phones[0] === 'Has phone' ? 'has' : 'none';
  else if (phones.length > 1) return null;
  const emails = picksOf(gf.buyerEmail);
  if (emails.length === 1) f.email = emails[0] === 'Has email' ? 'has' : 'none';
  else if (emails.length > 1) return null;
  const hidden = input.hiddenIds.map((id) => Number(id.replace(/^b/, ''))).filter((n) => Number.isFinite(n));
  if (hidden.length) f.not_ids = hidden;
  return { filters: f, sort, dir: input.sortDir };
}

// ---- the read ---------------------------------------------------------------

export type BuyerPageArgs = {
  /** Null (demo, or a list the server cannot page) reads nothing. */
  workspaceId: number | null;
  filters: BuyerPageFilters;
  sort?: BuyerPageSort;
  dir?: BuyerPageDir;
  /** Zero-based. */
  page: number;
  pageSize?: number;
};

export type BuyerPage = {
  rows: Buyer[];
  total: number;
  /** A read is in flight; `rows` are the previous page's until it lands. */
  loading: boolean;
  error: string | null;
  refetch: () => void;
  /** Every id the filters match, in list order, for "select all N matching". */
  matchingIds: () => Promise<string[]>;
};

type Cached = { rows: Buyer[]; total: number; at: number };
const CACHE_MS = 2 * 60_000;
const cache = new Map<string, Cached>();
const CACHE_MAX = 30;
onWorkspaceReset(() => cache.clear());
const LAST_KEY = 'clozr.buyerPage';

type RpcResult = { total?: number; rows?: PagedBuyerRow[]; ids?: number[] };
const NO_ROWS: Buyer[] = [];

function argsOf(k: string) {
  const [ws, f, so, di, pg, ps] = JSON.parse(k) as [number, BuyerPageFilters, BuyerPageSort, BuyerPageDir, number, number];
  return { workspaceId: ws, filters: f, sort: so, dir: di, page: pg, pageSize: ps };
}

async function readPage(args: Required<Omit<BuyerPageArgs, 'workspaceId'>> & { workspaceId: number }, signal?: AbortSignal): Promise<RpcResult> {
  if (!supabase) throw new Error('No database');
  let q = supabase.rpc('buyers_page' as never, {
    p_ws: args.workspaceId, p_filters: args.filters, p_sort: args.sort, p_dir: args.dir,
    p_lim: args.pageSize, p_off: args.page * args.pageSize,
  } as never);
  if (signal) q = q.abortSignal(signal);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? {}) as RpcResult;
}

function readLast(key: string): Cached | null {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    const v = raw ? JSON.parse(raw) as { key: string } & Cached : null;
    return v && v.key === key && Array.isArray(v.rows) ? { rows: v.rows, total: v.total, at: v.at } : null;
  } catch { return null; }
}
function writeLast(key: string, c: Cached) {
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ key, ...c })); } catch { /* storage full or off */ }
}

export function useBuyerPage({ workspaceId, filters, sort = 'created', dir = 'desc', page, pageSize = 50 }: BuyerPageArgs): BuyerPage {
  const key = workspaceId == null ? '' : JSON.stringify([workspaceId, filters, sort, dir, page, pageSize]);
  const [got, setGot] = useState<{ key: string; n: number; data: Cached | null; error: string | null }>({ key: '', n: -1, data: null, error: null });
  const [again, setAgain] = useState({ key: '', n: 0 });
  const n = again.key === key ? again.n : 0;
  const hit = key ? cache.get(key) : undefined;
  const fresh = !!hit && n === 0;
  const settled = got.key === key && got.n === n;
  const last = useMemo(() => (key ? readLast(key) : null), [key]);
  // This page once it has landed, else a cached copy, else the previous rows
  // (keepPreviousData), else the last page this browser saw.
  const data = settled ? got.data : hit ?? got.data ?? last;
  const loading = !!key && !settled && !fresh;

  useEffect(() => {
    if (!key) return;
    const c = cache.get(key);
    if (c && Date.now() - c.at < CACHE_MS && n === 0) return;
    const ac = new AbortController();
    const a = argsOf(key);
    void readPage(a, ac.signal).then((r) => {
      if (ac.signal.aborted) return;
      const next = { rows: (r.rows ?? []).map(mapPagedBuyer), total: r.total ?? 0, at: Date.now() };
      boundedSet(cache, key, next, CACHE_MAX);
      writeLast(key, next);
      setGot({ key, n, data: next, error: null });
    }).catch((e: unknown) => {
      if (ac.signal.aborted) return;
      setGot((prev) => ({ key, n, data: prev.data, error: e instanceof Error ? e.message : 'The read failed' }));
    });
    return () => { ac.abort(); };
  }, [key, n]);

  const refetch = () => { cache.delete(key); setAgain((a) => ({ key, n: (a.key === key ? a.n : 0) + 1 })); };

  const matchingIds = async () => {
    if (!key) return [];
    const a = argsOf(key);
    const r = await readPage({ ...a, filters: { ...a.filters, ids_only: true } });
    return (r.ids ?? []).map((id) => 'b' + id);
  };

  return { rows: data?.rows ?? NO_ROWS, total: data?.total ?? 0, loading, error: settled ? got.error : null, refetch, matchingIds };
}
