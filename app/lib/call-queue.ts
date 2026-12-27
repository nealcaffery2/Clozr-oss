// The rep's own call queue — who the dialer's Queue tab calls next.
//
// Signed in, it lives in `call_queue_items` (migration 79): one queue per rep,
// one row per seller or buyer, and the unique indexes there turn a second add
// of the same person into a no-op. In the /demo sample, or until 79 is applied
// (migrations here are applied by hand while the code deploys on merge), it is
// kept in memory for the tab instead, with the same no-duplicates rule.
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from './supabase';

export type QueueKind = 'seller' | 'buyer';
/** `dealId`: the deal a buyer is being called about, when they were queued from that deal (migration 536). */
export type QueueItem = { id: string; kind: QueueKind; recordId: number; dealId?: number | null };

export type CallQueue = {
  items: QueueItem[];
  /** Adds everyone not already queued; `already` counts the ones skipped. */
  /** `dealId` also moves anyone already queued onto that deal: the latest house is the one being pitched. */
  add: (kind: QueueKind, recordIds: number[], dealId?: number | null) => Promise<{ ok: boolean; added: number; already: number; message?: string }>;
  remove: (itemId: string) => Promise<void>;
  clear: () => Promise<{ ok: boolean; message?: string }>;
};

const isMissingTable = (err: { code?: string; message?: string } | null): boolean =>
  !!err && (err.code === '42P01' || err.code === 'PGRST205' || /call_queue_items/.test(err.message ?? ''));

const col = (kind: QueueKind) => (kind === 'seller' ? 'seller_id' : 'buyer_id');

export function useCallQueue(workspaceId: number | null, userId: string | null): CallQueue {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [store, setStore] = useState<'workspace' | 'memory'>('memory');
  const scope = `${workspaceId ?? ''}:${userId ?? ''}`;
  const [scopeKey, setScopeKey] = useState(scope);
  if (scopeKey !== scope) {
    setScopeKey(scope);
    setItems([]);
    setStore('memory');
  }
  const live = !!supabase && workspaceId != null && !!userId;

  const read = useCallback(async (): Promise<QueueItem[] | null> => {
    if (!live) return null;
    const { data, error } = await supabase!.from('call_queue_items')
      .select('id, seller_id, buyer_id, deal_id')
      .eq('workspace_id', workspaceId!).eq('user_id', userId!)
      .order('position').order('id');
    if (error) {
      if (!isMissingTable(error)) console.warn('call_queue_items', error.message);
      return null;
    }
    return (data ?? []).map((r) => ({
      id: String(r.id),
      kind: r.seller_id != null ? 'seller' as const : 'buyer' as const,
      recordId: Number(r.seller_id ?? r.buyer_id),
      dealId: r.deal_id ?? null,
    }));
  }, [live, workspaceId, userId]);

  useEffect(() => {
    let alive = true;
    void read().then((rows) => {
      if (!alive) return;
      setStore(rows ? 'workspace' : 'memory');
      setItems(rows ?? []);
    });
    return () => { alive = false; };
  }, [read]);

  const add = useCallback<CallQueue['add']>(async (kind, recordIds, dealId) => {
    const deal = dealId != null && Number.isFinite(dealId) ? dealId : null;
    const ids = [...new Set(recordIds.filter((n) => Number.isFinite(n)))];
    const notQueued = (list: QueueItem[]) => {
      const have = new Set(list.filter((i) => i.kind === kind).map((i) => i.recordId));
      return ids.filter((n) => !have.has(n));
    };
    let fresh = notQueued(items);
    if (store === 'workspace') {
      const queuedAlready = ids.filter((n) => !fresh.includes(n));
      if (deal !== null && queuedAlready.length) {
        await supabase!.from('call_queue_items').update({ deal_id: deal })
          .eq('workspace_id', workspaceId!).eq('user_id', userId!).in(col(kind), queuedAlready);
      }
      if (!fresh.length) {
        if (deal !== null) { const next = await read(); if (next) setItems(next); }
        return { ok: true, added: 0, already: ids.length };
      }
      // Ascending positions keep the selection's order; ignoreDuplicates lets a
      // row another tab queued in the meantime be skipped instead of failing all.
      const base = Date.now();
      const rows = fresh.map((n, i) => (kind === 'seller'
        ? { workspace_id: workspaceId!, seller_id: n, position: base + i, deal_id: deal }
        : { workspace_id: workspaceId!, buyer_id: n, position: base + i, deal_id: deal }));
      const { error } = await supabase!.from('call_queue_items')
        .upsert(rows, { onConflict: `user_id,${col(kind)}`, ignoreDuplicates: true });
      if (error) return { ok: false, added: 0, already: 0, message: error.message };
      const next = await read();
      if (next) setItems(next);
      return { ok: true, added: fresh.length, already: ids.length - fresh.length };
    }
    // In memory there is no unique index, so dedupe against the latest list,
    // not the `items` this callback closed over: two quick adds before a
    // render saw the same list and queued the same person twice.
    setItems((prev) => {
      fresh = notQueued(prev);
      const moved = deal === null ? prev : prev.map((i) => (i.kind === kind && ids.includes(i.recordId) ? { ...i, dealId: deal } : i));
      return fresh.length ? [...moved, ...fresh.map((n) => ({ id: `${kind}-${n}`, kind, recordId: n, dealId: deal }))] : moved;
    });
    return { ok: true, added: fresh.length, already: ids.length - fresh.length };
  }, [items, store, workspaceId, userId, read]);

  const remove = useCallback<CallQueue['remove']>(async (itemId) => {
    setItems((prev) => prev.filter((i) => i.id !== itemId));
    if (store === 'workspace') {
      const { error } = await supabase!.from('call_queue_items').delete().eq('id', Number(itemId));
      if (error) { const next = await read(); if (next) setItems(next); }
    }
  }, [store, read]);

  const clear = useCallback<CallQueue['clear']>(async () => {
    if (store === 'workspace') {
      const { error } = await supabase!.from('call_queue_items').delete()
        .eq('workspace_id', workspaceId!).eq('user_id', userId!);
      if (error) return { ok: false, message: error.message };
    }
    setItems([]);
    return { ok: true };
  }, [store, workspaceId, userId]);

  return useMemo(() => ({ items, add, remove, clear }), [items, add, remove, clear]);
}
