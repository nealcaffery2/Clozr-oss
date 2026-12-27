'use client';

// The offer half of the property card (PropertyCard): offer made against
// asking, the underwriter's stage chips, and the offers-and-counters log.

import React, { useEffect, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { type OfferLine, listRecordOffers, logCounter, offerMoney } from '@/lib/offers';
import { PODIO_SUBMISSION_STAGES } from '@/lib/stages';
import { UNDERWRITE_DECLINED_STAGE } from '@/lib/underwrite-decline';
import { loadDealDecline } from '@/lib/underwrite-decline-write';
import { parseDollars } from '@/lib/money';
import { ghostBtn, label } from './ui';
import { InlineField } from '@/components/ds/InlineField';

type HistoryKey = { workspaceId: number; sellerId: number; dealId: number | null; canWrite: boolean };

/**
 * Every offer we made and every counter they came back with, newest first,
 * and a field to log their counter (migration 145 puts it on the timeline).
 */
export function OfferHistory({ h, refreshKey }: { h: HistoryKey; refreshKey: string }) {
  const [rows, setRows] = useState<OfferLine[] | null>(null);
  const [counter, setCounter] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void listRecordOffers(h.workspaceId, h.sellerId, h.dealId).then((r) => { if (live) setRows(r); });
    return () => { live = false; };
  }, [h.workspaceId, h.sellerId, h.dealId, refreshKey, tick]);
  async function save() {
    const typed = parseDollars(counter);
    if (typed.error) { setErr(typed.error); return; }
    const n = typed.value;
    if (!n) { setErr('Type their number.'); return; }
    setBusy(true); setErr(null);
    const r = await logCounter(h.workspaceId, { sellerId: h.sellerId, dealId: h.dealId, amount: n });
    setBusy(false);
    if (!r.ok) { setErr(r.message); return; }
    setCounter(''); setTick((t) => t + 1);
  }
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <div data-testid="offer-history" style={{ marginTop: '12px' }}>
      <div style={label}>Offers and counters</div>
      {rows === null ? <div style={{ fontSize: '12px', color: 'var(--meta, #71717a)', marginTop: '4px' }}>Loading…</div>
        : !rows.length ? <div style={{ fontSize: '12px', color: 'var(--meta, #71717a)', marginTop: '4px' }}>None yet.</div>
          : rows.map((o) => (
            <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px', padding: '3px 0' }}>
              <span style={{ color: o.direction === 'inbound' ? '#b45309' : 'var(--ink, #18181b)', fontWeight: 600 }}>
                {o.direction === 'inbound' ? 'Counter' : 'Offer'} <span className="rec-money">{offerMoney(o.amount)}</span>
              </span>
              <span style={{ color: 'var(--meta, #71717a)', whiteSpace: 'nowrap' }}>{o.direction === 'outbound' && o.status ? o.status + ' · ' : ''}{day(o.created_at)}</span>
            </div>
          ))}
      {h.canWrite ? (
        <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
          <input aria-label="Their counter" inputMode="decimal" placeholder="Their counter $" value={counter} onChange={(e) => setCounter(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }}
            style={{ flex: 1, minWidth: 0, height: '28px', padding: '0 8px', borderRadius: '8px', border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', fontSize: '12px' }} />
          <button type="button" className="dc2 rec-press" disabled={busy} onClick={() => void save()} style={{ ...ghostBtn, fontSize: '12px', padding: '0 10px', height: '28px' }}>{busy ? 'Saving…' : 'Log counter'}</button>
        </div>
      ) : null}
      {err ? <div style={{ fontSize: '11px', color: 'var(--tx-red, #b91c1c)', marginTop: '4px' }}>{err}</div> : null}
    </div>
  );
}

/**
 * Why underwriting passed, one line at the top of the offer box while the deal
 * sits at Underwrite Declined. The same reason UnderwriteDeclineCard shows and
 * edits further down (deals.underwrite_decline_reason).
 */
export function DeclineLine({ V }: { V: ClozrView }) {
  const ws = V.liveIds?.workspaceId ?? null;
  const dealId = V.liveIds?.dealId ?? null;
  const declined = V.P.stage === UNDERWRITE_DECLINED_STAGE;
  const [got, setGot] = useState<{ dealId: number; reason: string } | null>(null);
  useEffect(() => {
    if (ws == null || dealId == null || !declined) return;
    let on = true;
    const load = () => void loadDealDecline(ws, dealId).then((r) => { if (on && r) setGot({ dealId, reason: r.reason }); });
    load();
    // The decline dialog writes the deal a beat after the stage flips; read again then.
    const t = setTimeout(load, 2500);
    return () => { on = false; clearTimeout(t); };
  }, [ws, dealId, declined]);
  if (!declined || !got || got.dealId !== dealId || !got.reason) return null;
  return (
    <div data-testid="offer-decline-reason" title={got.reason}
      style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--tx-red, #b91c1c)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
      Declined: {got.reason}
    </div>
  );
}

/**
 * The underwriter's fast path: the Podio submission stages as one-press
 * chips, right under the low/high band they set, so pricing a house and
 * moving it on happen in one place.
 */
export function UnderwriterStages({ V }: { V: ClozrView }) {
  const current = V.P.stage;
  const move = (stage: string) => {
    if (stage === current) return;
    V.stageOptions.find((o) => o.label === stage)?.go();
  };
  return (
    <div data-testid="offer-stage-chips" role="group" aria-label="Underwriting stage" style={{ marginTop: '12px' }}>
      <div style={label}>Underwriting stage</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '6px' }}>
        {PODIO_SUBMISSION_STAGES.map((stage) => {
          const on = stage === current;
          return (
            <button
              key={stage}
              type="button"
              className="dc13 rec-press rec-chip"
              aria-pressed={on}
              title={on ? `${stage} (current)` : `Move to ${stage}`}
              onClick={() => move(stage)}
              style={{
                height: '28px', padding: '0 10px', borderRadius: '8px', border: 0,
                background: on ? 'var(--ink, #18181b)' : 'var(--surface, #fff)',
                boxShadow: on ? 'none' : 'var(--shadow-ring)',
                fontSize: '12px', cursor: 'pointer',
                color: on ? 'var(--surface, #fff)' : 'var(--ink-3, #3f3f46)', fontWeight: on ? 600 : 500,
                maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              }}
            >
              {stage}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const dollars = (v: string | null | undefined) => {
  const n = Number(String(v ?? '').replace(/[^0-9.]/g, ''));
  return v && /\d/.test(v) && Number.isFinite(n) && n > 0 ? n : null;
};
const short = (n: number) => (n >= 1000 ? '$' + Math.round(n / 1000).toLocaleString('en-US') + 'k' : '$' + n.toLocaleString('en-US'));

/**
 * What we offered next to what they asked for (the submission's asking
 * price), side by side, with the gap between them. Asking is editable here.
 */
export function OfferVsAsking({ V }: { V: ClozrView }) {
  const offer = V.offerCard.sent;
  const asking = V.P.asking && V.P.asking !== '—' ? V.P.asking : '—';
  const canEdit = !!V.liveIds?.canWrite || !V.liveIds;
  const o = dollars(offer);
  const a = dollars(asking);
  const gap = o != null && a != null ? o - a : null;
  const big: React.CSSProperties = { fontSize: '18px', fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.2, marginTop: '2px', whiteSpace: 'nowrap' };
  return (
    <div data-testid="offer-vs-asking">
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
        <div data-testid="offer-made">
          <div style={label}>Offer made</div>
          <div className="rec-money" style={{ ...big, color: offer ? 'var(--ink, #18181b)' : 'var(--meta, #71717a)' }}>{offer || 'None yet'}</div>
        </div>
        <div data-testid="offer-asking" style={{ paddingLeft: '12px', borderLeft: '1px solid var(--divider-2, #f0f0f1)' }}>
          <div style={label}>Asking</div>
          <div className="rec-money" style={{ ...big, color: a == null ? 'var(--meta, #71717a)' : 'var(--ink, #18181b)' }}>
            <InlineField recordId={V.P.id} field="offer-card:asking_price" label="Asking price" type="money" value={a}
              readOnly={canEdit ? false : 'Read-only: you can’t edit this record'} placeholder="Add asking"
              onSave={(v) => V.saveSellerField('asking_price', v)} />
          </div>
        </div>
      </div>
      {gap != null ? (
        <div data-testid="offer-gap" className="rec-money" style={{ marginTop: '6px', color: gap < 0 ? 'var(--tx-amber, #b45309)' : '#0A8560', fontSize: '12px', fontWeight: 600 }}>
          {gap === 0 ? 'Offer matches asking' : `${short(Math.abs(gap))} ${gap < 0 ? 'under' : 'over'} asking · ${Math.round((o! / a!) * 100)}% of ask`}
        </div>
      ) : null}
    </div>
  );
}
