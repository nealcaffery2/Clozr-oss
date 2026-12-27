'use client';

/**
 * A vendor list grouped the way the team looks for someone: a title company,
 * then each of its offices, with the main point of contact first and starred;
 * photographers and notaries by state, then town, so "who covers Knoxville"
 * is one glance. Selection, call and the bulk bar are the same rows the flat
 * table uses (V.vendorRows), so nothing here is a second source of truth.
 */

import React, { useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { TypeChip } from '@/components/TypeChip';
import { openReach, reachClick } from '@/app/components/record/reach';
import { OrgChart } from '@/components/OrgChart';
import { supabase } from '@/lib/supabase';

type SubRow = {
  deal_id: number; role: string;
  deals: {
    seller_id: number | null; submitted_at: string | null; created_at: string; asking_price: number | null; offer_amount: number | null;
    stage: string | null; lead_stage: string | null; archived_at: string | null;
    properties: { line1: string | null; city: string | null; state: string | null } | null;
  } | null;
};
const SUB_PAGE = 25;
const usd = (n: number | null) => (n == null ? null : '$' + Math.round(Number(n)).toLocaleString('en-US'));
const day = (s: string) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * Every deal this company's people are on (deal_parties.vendor_id), newest
 * first: the wholesaler's or partner's submissions, the realtor's listings.
 * Loads on open, 25 at a time (Offerpad alone is on thousands).
 */
function CompanySubmissions({ V, vendorIds }: { V: ClozrView; vendorIds: number[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<SubRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  // Party rows read so far (the next page's offset); rows can be fewer after the de-dupe.
  const [fetched, setFetched] = useState(0);
  async function load(from: number) {
    if (!supabase || !vendorIds.length) return;
    setBusy(true);
    const { data, count, error } = await supabase.from('deal_parties')
      .select('deal_id, role, deals!inner(seller_id, submitted_at, created_at, asking_price, offer_amount, stage, lead_stage, archived_at, properties(line1, city, state))', { count: 'exact' })
      .in('vendor_id', vendorIds).order('deal_id', { ascending: false }).range(from, from + SUB_PAGE - 1);
    setBusy(false);
    if (error) { setTotal(0); return; }
    setTotal(count ?? 0);
    setFetched(from + (data ?? []).length);
    setRows((cur) => {
      const all = from ? [...cur, ...((data ?? []) as unknown as SubRow[])] : ((data ?? []) as unknown as SubRow[]);
      // One deal can list the same company twice (wholesaler and listing agent).
      const seen = new Set<number>();
      return all.filter((r) => (seen.has(r.deal_id) ? false : (seen.add(r.deal_id), true)));
    });
  }
  const toggle = () => { const next = !open; setOpen(next); if (next && total == null) void load(0); };
  return (
    <div style={{ padding: '4px 14px 6px', borderTop: '1px solid var(--divider-2, #f0f0f1)' }}>
      <button type="button" onClick={toggle} aria-expanded={open} data-testid="company-submissions"
        style={{ ...link, fontSize: '12px', fontWeight: 650, padding: '6px 0' }}>
        {open ? '▾' : '▸'} Submissions{total != null ? ` (${total.toLocaleString()})` : ''}
      </button>
      {open ? (
        <div>
          {rows.map((r) => {
            const d = r.deals;
            const p = d?.properties;
            const addr = p?.line1 ? [p.line1, p.city, p.state].filter(Boolean).join(', ') : `Deal ${r.deal_id}`;
            const when = d ? day(d.submitted_at || d.created_at) : '';
            const status = d?.archived_at ? 'Archived' : d?.lead_stage || d?.stage || '';
            const meta = [when, d?.asking_price != null ? `asks ${usd(d.asking_price)}` : null, d?.offer_amount != null ? `we offered ${usd(d.offer_amount)}` : null,
              r.role !== 'wholesaler' ? r.role.replace(/_/g, ' ') : null].filter(Boolean).join(' · ');
            const go = () => (d?.seller_id ? V.openPersonDeal('s' + d.seller_id, 'd' + r.deal_id) : V.openLandedDeal(r.deal_id, null));
            return (
              <div key={r.deal_id} style={{ padding: '6px 0', borderBottom: '1px solid var(--surface-2, #f4f4f5)', fontSize: '12.5px' }}>
                <span style={{ display: 'flex', gap: '8px', alignItems: 'baseline' }}>
                  <button type="button" onClick={go} title="Open this submission"
                    style={{ ...link, fontSize: '12.5px', fontWeight: 600, color: 'var(--ink, #18181b)', textAlign: 'left', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{addr}</button>
                  {status ? <span style={{ fontSize: '11px', fontWeight: 600, color: d?.archived_at ? 'var(--meta, #71717a)' : 'var(--tx-mint, #0a8560)', whiteSpace: 'nowrap' }}>{status}</span> : null}
                </span>
                {meta ? <span style={{ display: 'block', fontSize: '11.5px', color: 'var(--meta, #71717a)' }}>{meta}</span> : null}
              </div>
            );
          })}
          {busy ? <div style={{ ...cap, fontWeight: 500, padding: '6px 0' }}>Loading…</div> : null}
          {!busy && total === 0 ? <div style={{ ...cap, fontWeight: 500, padding: '6px 0' }}>No submissions from this company yet.</div> : null}
          {!busy && total != null && fetched < total ? (
            <button type="button" onClick={() => void load(fetched)} style={{ ...link, fontSize: '12px', padding: '6px 0' }}>
              Show {Math.min(SUB_PAGE, total - fetched)} more
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const cap: React.CSSProperties = { fontSize: '11.5px', color: 'var(--meta, #71717a)', fontWeight: 600 };
const link: React.CSSProperties = { background: 'none', border: 0, padding: 0, fontSize: '12px', cursor: 'pointer', color: 'var(--tx-mint, #0a8560)', fontWeight: 500 };

/** A vendor's deal-submission link and site, as links that open in a new tab (not text in the notes). */
export function VendorLinks({ v }: { v: { submitUrl?: string; website?: string } }) {
  if (!v.submitUrl && !v.website) return null;
  const link = { fontSize: '11.5px', fontWeight: 600, color: 'var(--tx-mint, #0a8560)', textDecoration: 'none', whiteSpace: 'nowrap' as const };
  return (
    <span style={{ display: 'flex', gap: '12px', marginTop: '2px' }}>
      {v.submitUrl ? <a href={v.submitUrl} target="_blank" rel="noopener noreferrer" style={link}>Submit a deal ↗</a> : null}
      {v.website ? <a href={v.website} target="_blank" rel="noopener noreferrer" style={{ ...link, color: 'var(--muted, #52525b)' }}>Website ↗</a> : null}
    </span>
  );
}

export function VendorGroups({ V }: { V: ClozrView }) {
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  // Companies shown as an org chart instead of the list (per card, this visit).
  const [chart, setChart] = useState<Record<string, boolean>>({});
  const groups = V.vendorGroups ?? [];
  if (!groups.length) {
    return <div style={{ padding: '28px 20px', fontSize: '13px', color: 'var(--meta, #71717a)' }}>Nobody matches these filters.</div>;
  }
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--canvas, #fafafa)', padding: V.isMobile ? '10px 10px calc(96px + env(safe-area-inset-bottom, 0px))' : '14px 16px 60px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: V.isMobile ? '1fr' : 'repeat(auto-fill, minmax(380px, 1fr))', gap: '12px', alignItems: 'start' }}>
        {groups.map((g) => {
          const isClosed = !!closed[g.key];
          return (
            <section key={g.key} style={{ background: 'var(--surface, #fff)', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '12px', overflow: 'hidden' }}>
              <button onClick={() => setClosed((c) => ({ ...c, [g.key]: !c[g.key] }))} aria-expanded={!isClosed}
                style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%', textAlign: 'left', padding: '12px 14px', border: 0, background: 'none', cursor: 'pointer', borderBottom: isClosed ? 0 : '1px solid var(--divider-2, #f0f0f1)' }}>
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span style={{ display: 'block', fontWeight: 700, fontSize: '14px', color: 'var(--ink, #18181b)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.title}</span>
                  <span style={{ display: 'block', fontSize: '11.5px', color: 'var(--meta, #71717a)', marginTop: '1px' }}>{g.sub}</span>
                </span>
                {!g.hasMain && !V.vendorGroupsByPlace ? <span style={{ fontSize: '10.5px', fontWeight: 600, color: 'var(--tx-amber, #b45309)', whiteSpace: 'nowrap' }}>No main contact</span> : null}
                <span style={{ fontSize: '11px', color: 'var(--meta, #71717a)' }}>{isClosed ? '▸' : '▾'}</span>
              </button>
              {!isClosed && !V.vendorGroupsByPlace && g.locations.flatMap((l) => l.rows).length > 1 ? (
                <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 14px 0' }}>
                  <button type="button" onClick={() => setChart((c) => ({ ...c, [g.key]: !c[g.key] }))} aria-pressed={!!chart[g.key]}
                    style={{ ...link, fontSize: '11.5px', fontWeight: 650 }}>
                    {chart[g.key] ? 'Show as list' : 'Show org chart'}
                  </button>
                </div>
              ) : null}
              {!isClosed && chart[g.key] && !V.vendorGroupsByPlace ? (
                <div style={{ padding: '0 14px 14px' }}>
                  <OrgChart label={g.title} people={g.locations.flatMap((loc) => loc.rows).map((r) => {
                    const who = r.contact === '—' ? r.name : r.contact;
                    const email = r.email !== '—' ? r.email.split(/[;,]/)[0].trim() : null;
                    const phone = r.phone !== '—' ? r.phone : null;
                    return {
                      key: r.id, name: who, title: r.title || null, main: r.mainPoc,
                      // No record page for a vendor: a click reaches them (email first, else a text).
                      onOpen: email || phone ? () => openReach(email ? 'email' : 'text', { name: who, email, phone }) : undefined,
                      hint: email ? `Email ${who}` : phone ? `Text ${who}` : `${who}: no phone or email`,
                    };
                  })} />
                </div>
              ) : null}
              {isClosed || (chart[g.key] && !V.vendorGroupsByPlace) ? null : g.locations.map((loc) => (
                <div key={loc.key} style={{ padding: '8px 14px 4px' }}>
                  {/* An unknown place is not a heading on every card; Set location on the row covers it. */}
                  {loc.label.startsWith('No ') ? null : <div style={{ ...cap, color: loc.label.startsWith('Town not') ? 'var(--tx-amber, #b45309)' : 'var(--meta, #71717a)' }}>{loc.label}</div>}
                  {loc.rows.map((r) => (
                    <div key={r.id} className="vg-row" style={{ display: 'grid', gridTemplateColumns: '18px 22px minmax(0,1fr)', gap: '6px', alignItems: 'start', padding: '8px 0', borderBottom: '1px solid var(--surface-2, #f4f4f5)', background: r.checked ? 'var(--mint-dim, #e7f8f1)' : 'transparent' }}>
                      <input type="checkbox" checked={!!r.checked} onChange={r.toggle} aria-label={`Select ${r.contact}`} style={{ width: '14px', height: '14px', accentColor: 'var(--tx-mint, #0a8560)', marginTop: '2px', cursor: 'pointer' }} />
                      <button onClick={r.setMainPoc} title={r.mainPoc ? 'Main point of contact here — click to clear' : 'Make the main point of contact here'}
                        style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: '15px', lineHeight: 1, color: r.mainPoc ? 'var(--tx-amber, #b45309)' : 'var(--line, #d4d4d8)' }}>
                        {r.mainPoc ? '★' : '☆'}
                      </button>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <button type="button" className="dc12" onClick={r.open} title="Open this vendor" style={{ ...link, fontWeight: 600, fontSize: '13px', color: 'var(--ink, #18181b)' }}>{r.contact === '—' ? r.name : r.contact}</button>
                          {r.title ? <span style={{ fontSize: '11.5px', color: 'var(--muted, #52525b)' }}>{r.title}</span> : null}
                          {r.mainPoc ? <span style={{ fontSize: '11.5px', fontWeight: 700, color: 'var(--tx-amber, #b45309)' }}>Main POC</span> : null}
                          {V.vendorGroupsByPlace || r.contact === '—' || r.name === g.title ? null : <span style={{ fontSize: '11.5px', color: 'var(--meta, #71717a)' }}>{r.name}</span>}
                          {V.vendorShowType ? <TypeChip kind={r.kind} /> : null}
                        </span>
                        <span style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', marginTop: '3px', fontSize: '12px' }}>
                          {r.phone !== '—' ? <button className="dc12 clozr-contact" onClick={r.call} style={{ ...link, color: undefined }}>{r.phone}</button> : null}
                          {r.email !== '—' ? <a className="clozr-contact" href={`mailto:${r.email.split(/[;,]/)[0].trim()}`} onClick={(e) => reachClick(e, 'email', { name: r.contact === '—' ? r.name : r.contact, email: r.email.split(/[;,]/)[0].trim(), phone: r.phone !== '—' ? r.phone : null })} style={{ color: 'inherit', textDecoration: 'none', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.email}</a> : null}
                          {r.phone === '—' && r.email === '—' ? <span style={{ color: 'var(--meta, #71717a)' }}>No phone or email</span> : null}
                        </span>
                        {r.markets && r.markets !== r.state ? <span style={{ display: 'block', fontSize: '11px', color: 'var(--meta, #71717a)', marginTop: '2px' }}>Serves {r.markets}</span> : null}
                        <VendorLinks v={r} />
                        <span className="vg-edit" style={{ display: 'flex', gap: '12px', marginTop: '3px' }}>
                          <button onClick={r.editLocation} style={{ ...link, fontSize: '11px', color: 'var(--meta, #71717a)' }}>{r.location ? 'Change location' : 'Set location'}</button>
                          <button onClick={r.editTitle} style={{ ...link, fontSize: '11px', color: 'var(--meta, #71717a)' }}>{r.title ? 'Change title' : 'Set title'}</button>
                          <button onClick={r.editName} style={{ ...link, fontSize: '11px', color: 'var(--meta, #71717a)' }}>{r.contact === '—' ? 'Add name' : 'Edit name'}</button>
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              {isClosed || V.vendorGroupsByPlace ? null : (
                // Keyed by its people so a filter change that alters the card starts the list over.
                (() => { const ids = g.locations.flatMap((l) => l.rows).map((r) => Number(String(r.id).replace(/^v/, ''))).filter(Boolean); return <CompanySubmissions key={ids.join(',')} V={V} vendorIds={ids} />; })()
              )}
              {isClosed || V.vendorGroupsByPlace ? null : (
                <div style={{ padding: '6px 14px 10px' }}>
                  <button type="button" onClick={g.addPerson} style={{ ...link, fontSize: '12px', fontWeight: 650 }}>+ Add person at {g.title}</button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
