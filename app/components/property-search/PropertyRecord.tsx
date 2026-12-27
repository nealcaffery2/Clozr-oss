// The property record: what the search row says at once, and the county record
// (PropertyDetail, kept 30 days) as soon as it answers. Five tabs: Details,
// Value and mortgage, Tax and sales, Signals (each one tagged and explained),
// and Comps, which hands the house to COMPR instead of rebuilding its comps
// and calculators here.
'use client';

import React, { useEffect, useState } from 'react';
import { Drawer } from '@/components/ds/Drawer';
import { Button } from '@/components/ds/Button';
import { UserPlus } from '@/lib/icons';
import { heat } from '@/lib/heat';
import { isCountyOnly, leadScore, propertyDetail, shortDate, usd, type PsDetail, type PsResult, type PsSignal } from '@/lib/property-search';

const TABS = [['details', 'Details'], ['value', 'Value'], ['history', 'Tax and sales'], ['signals', 'Signals'], ['comps', 'Comps']] as const;
type Tab = (typeof TABS)[number][0];
const KIND: Record<PsSignal['kind'], string> = { motivation: 'Motivation', opportunity: 'Opportunity', context: 'Context' };
const n = (v: number) => v.toLocaleString('en-US');

/** The 0 to 100 lead score, in the heat colour for its band and always with the word. */
export function ScoreMark({ score, size = 'sm' }: { score: number; size?: 'sm' | 'lg' }) {
  const h = heat(score);
  return (
    <span className={`ps-score ps-score--${size}`} style={{ background: h.tint, color: h.text, boxShadow: `inset 0 0 0 1px ${h.stroke}` }} title={`Lead score ${score} of 100, ${h.label.toLowerCase()}`}>
      <b>{score}</b><span>{h.label}</span>
    </span>
  );
}

const row = (label: string, value: React.ReactNode) => (value == null || value === '' ? null : <React.Fragment key={label}><dt>{label}</dt><dd>{value}</dd></React.Fragment>);

export function PropertyRecord({ r, mobile, workspaceId, demo, busy, canWrite, onClose, onCompr, onPeople, onTrace, onAround, onShow }: {
  r: PsResult; mobile: boolean; workspaceId: number | null; demo: boolean; busy: string | null; canWrite: boolean;
  onClose: () => void; onCompr: () => void; onPeople: () => void; onTrace: () => void; onAround?: () => void; onShow?: () => void;
}) {
  const [tab, setTab] = useState<Tab>('details');
  // A card built from the county's row alone has no RealEstateAPI record to load.
  const bare = demo || !workspaceId || isCountyOnly(r.id);
  const [full, setFull] = useState<{ at: 'loading' | 'none' } | { at: 'error'; message: string } | { at: 'ready'; detail: PsDetail }>(bare ? { at: 'none' } : { at: 'loading' });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (bare || !workspaceId) return;
    let live = true;
    void propertyDetail(workspaceId, r.id).then((x) => { if (live) setFull(x.ok ? { at: 'ready', detail: x.data.detail } : { at: 'error', message: x.message }); });
    return () => { live = false; };
  }, [bare, workspaceId, r.id, tries]);

  const d = full.at === 'ready' ? full.detail : null;
  const off = !canWrite || !!busy;
  // The county's own tax signal is on the card, not in the API record: keep it when the record loads.
  const county = r.signals.find((x) => x.label === 'Tax sale scheduled');
  const signals = d ? (county ? [...d.signals.filter((x) => x.key !== 'tax'), county] : d.signals) : r.signals;
  const score = d ? (county ? leadScore(signals) : d.score) : r.score;
  const pending = full.at === 'loading' ? <p className="ps-hint" role="status">Loading the county record…</p>
    : full.at === 'error' ? <p className="ps-note" role="alert">The county record did not load: {full.message}<Button size={28} onClick={() => { setFull({ at: 'loading' }); setTries((t) => t + 1); }}>Try again</Button></p>
    : full.at === 'none' ? <p className="ps-hint">The demo shows what the search row carries. The county record loads in a workspace.</p> : null;
  const onKey = (e: React.KeyboardEvent) => {
    const i = TABS.findIndex(([k]) => k === tab);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1;
    if (next < 0 || next >= TABS.length) return;
    e.preventDefault(); setTab(TABS[next][0]);
    document.getElementById(`ps-tab-${TABS[next][0]}`)?.focus();
  };

  return (
    <Drawer label={`Property record, ${r.street}`} title={r.street} meta={[r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')} mobile={mobile} onClose={onClose} className="ps-drawer">
      <div className="ps-rec-top">
        <div style={{ minWidth: 0 }}>
          <div className="ps-figure">{usd(d?.value.estimated ?? r.value) ?? 'No estimate'}</div>
          <div className="ps-sub">Estimated value</div>
        </div>
        <ScoreMark score={score} size="lg" />
      </div>
      <div className="ps-drawer-actions" style={{ margin: '0 16px 12px' }}>
        <Button kind="primary" disabled={off} onClick={onPeople} icon={<UserPlus size={14} aria-hidden />}>Add to People</Button>
        <Button disabled={off} onClick={onTrace}>Skip trace</Button>
        {onShow ? <Button onClick={onShow}>Show on map</Button> : null}
      </div>
      {!canWrite ? <p className="ps-hint" style={{ margin: '0 16px 10px' }}>{demo ? 'The demo shows sample rows and writes nothing.' : 'Your role can look, but cannot add records or run COMPR.'}</p> : null}

      <div className="ps-tabs" role="tablist" aria-label="Property record" onKeyDown={onKey}>
        {TABS.map(([k, label]) => (
          <button key={k} id={`ps-tab-${k}`} type="button" role="tab" aria-selected={tab === k} aria-controls="ps-tabpanel" tabIndex={tab === k ? 0 : -1} className="ps-tab" onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      <div className="ps-drawer-body" id="ps-tabpanel" role="tabpanel" aria-labelledby={`ps-tab-${tab}`} tabIndex={0}>
        {tab === 'details' ? (
          <>
            <section className="ps-block">
              <h3>Owner</h3>
              <dl className="ps-rows">
                {row('Name', d?.owner.company ?? (d?.owner.names.length ? d.owner.names.join(' & ') : r.owner_name) ?? 'No owner on record')}
                {row('Type', r.owner_type)}
                {row('Mailing address', d?.owner.mailing ?? r.mailing ?? 'Same as the property, or not on record')}
                {row('Lives there', d?.owner.occupied == null ? null : d.owner.occupied ? 'Yes' : 'No')}
                {row('Owned for', d?.owner.months_owned ? `${(d.owner.months_owned / 12).toFixed(1)} years` : r.years_owned ? `${r.years_owned} years` : null)}
              </dl>
            </section>
            <section className="ps-block">
              <h3>Characteristics</h3>
              <dl className="ps-rows">
                {row('Beds / baths', r.beds != null || r.baths != null ? `${r.beds ?? '?'} / ${r.baths ?? '?'}` : null)}
                {row('House', r.sqft ? `${n(r.sqft)} sqft` : null)}
                {row('Lot', d?.lot_acres ? `${d.lot_acres} acres` : r.lot_sqft ? `${n(r.lot_sqft)} sqft` : null)}
                {row('Built', r.year_built ? String(r.year_built) : null)}
                {row('Type', r.property_use ?? r.property_type)}
                {d?.traits.filter((t) => t.label !== 'Use').map((t) => row(t.label, t.value))}
              </dl>
              {!d ? pending : null}
            </section>
            <section className="ps-block">
              <h3>Location</h3>
              <dl className="ps-rows">
                {row('Address', r.address)}
                {row('County', r.county)}
                {row('Subdivision', d?.subdivision)}
                {row('APN', d?.apn)}
                {row('Zoning', d?.zoning)}
                {row('Flood zone', d ? d.flood_zone ?? 'Not in one' : null)}
                {row('Legal', d?.legal)}
              </dl>
              {onAround ? <div className="ps-drawer-actions"><Button onClick={onAround}>Search within half a mile</Button></div> : null}
            </section>
          </>
        ) : tab === 'value' ? (
          <>
            <section className="ps-block">
              <h3>Value</h3>
              <dl className="ps-rows">
                {row('Estimated value', usd(d?.value.estimated ?? r.value) ?? 'No estimate')}
                {row('Estimated equity', (d?.value.equity ?? r.est_equity) != null ? `${usd(d?.value.equity ?? r.est_equity)}${(d?.value.equity_pct ?? r.equity_pct) != null ? ` (${d?.value.equity_pct ?? r.equity_pct}%)` : ''}` : null)}
                {row('Assessed value', usd(d?.tax.assessed ?? r.assessed_value))}
                {row('Market value on the roll', usd(d?.tax.market))}
              </dl>
            </section>
            <section className="ps-block">
              <h3>Mortgage</h3>
              <dl className="ps-rows">
                {row('Open balance', usd(d?.mortgage.balance ?? r.mortgage_balance) ?? (r.signals.some((x) => x.key === 'free_clear') ? 'None on record' : 'Not on record'))}
                {row('Open loans', d ? String(d.mortgage.open.length) : null)}
              </dl>
              {d?.mortgage.open.map((m, i) => (
                <div key={i} className="ps-loan">
                  {usd(m.amount) ?? 'Amount not recorded'}{m.lender ? ` from ${m.lender}` : ''}
                  <span>{[m.position, m.loan_type, m.rate ? `${m.rate}% ${m.rate_type ?? ''}`.trim() : null, shortDate(m.date)].filter(Boolean).join(' · ')}</span>
                </div>
              ))}
              {!d ? pending : null}
            </section>
          </>
        ) : tab === 'history' ? (
          <>
            <section className="ps-block">
              <h3>Tax</h3>
              {d ? (
                <dl className="ps-rows">
                  {row('Tax bill', d.tax.amount ? `${usd(d.tax.amount)}${d.tax.year ? ` (${d.tax.year})` : ''}` : 'Not on record')}
                  {row('Delinquent year', d.tax.delinquent_year ? String(d.tax.delinquent_year) : 'None on record')}
                  {row('Tax lien', d.tax.lien ? 'Yes' : 'None on record')}
                  {row('Land / improvements', d.tax.assessed_land || d.tax.assessed_improvement ? `${usd(d.tax.assessed_land) ?? '?'} / ${usd(d.tax.assessed_improvement) ?? '?'}` : null)}
                </dl>
              ) : pending}
            </section>
            <section className="ps-block">
              <h3>Sales</h3>
              {d?.sales.length ? d.sales.map((s, i) => (
                <div key={i} className="ps-loan">
                  {shortDate(s.date) ?? 'Date not recorded'} · {usd(s.price) ?? 'price not recorded'}
                  <span>{[s.seller && s.buyer ? `${s.seller} to ${s.buyer}` : s.buyer ?? s.seller, s.document].filter(Boolean).join(' · ')}</span>
                </div>
              )) : (
                <dl className="ps-rows">
                  {row('Last sale', shortDate(d?.last_sale?.date ?? r.last_sale_date) ?? 'No sale on record')}
                  {row('Price', usd(d?.last_sale?.price ?? r.last_sale_price))}
                  {row('How it was bought', d?.last_sale?.method)}
                </dl>
              )}
            </section>
          </>
        ) : tab === 'signals' ? (
          <section className="ps-block">
            <h3>Lead score {score} of 100</h3>
            <p className="ps-hint" style={{ margin: '0 0 10px' }}>The strongest motivation counts in full, each other one counts half, and the opportunity signals are added on top.</p>
            {signals.length ? signals.map((s) => (
              <div key={s.key} className="ps-signal">
                <div><b>{s.label}</b><span className="ps-kind" data-kind={s.kind}>{KIND[s.kind]}</span>{s.points ? <span className="ps-pts">{s.points} pts</span> : null}</div>
                <p>{s.reason}</p>
              </div>
            )) : <p className="ps-hint" style={{ margin: 0 }}>Nothing on record marks this owner as motivated.</p>}
            {!d && full.at !== 'none' ? pending : null}
          </section>
        ) : (
          <section className="ps-block">
            <h3>Comps and calculator</h3>
            <p className="ps-hint" style={{ margin: '0 0 12px' }}>COMPR pulls the comps, the ARV and the offer math for this house and opens its report beside CLOZR. It runs on a People record, so the owner is added to People first if they are not there.</p>
            <Button kind="primary" disabled={off} busy={busy === 'compr'} onClick={onCompr}>{busy === 'compr' ? 'Running COMPR…' : 'Open in COMPR'}</Button>
            {!r.owner_name ? <p className="ps-hint">There is no owner on record for this house, so there is no People record to run it on yet.</p> : null}
          </section>
        )}
      </div>
    </Drawer>
  );
}
