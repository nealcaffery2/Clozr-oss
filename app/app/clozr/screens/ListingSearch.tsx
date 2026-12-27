'use client';

// Listing Search: on-market listings on a map and as cards, filtered, picked
// and saved to a list that Offer Bot sends from.
//
// With no feed connected (the default) it searches what the workspace has on
// file: listings pasted or uploaded here or in Offer Bot. With a licensed feed
// switched on (_shared/offer-listings.ts) the same filters go to the feed and
// the results are stored only when a rep saves them to a list.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { CenteredDialog } from '@/components/ContractsHub';
import { Button } from '@/components/ds/Button';
import { Badge } from '@/components/ds/Text';
import { PinMap, type MapPin } from '@/components/maps/PinMap';
import { AddListings, usd } from '@/app/components/offer-bot/parts';
import { Plus, SlidersHorizontal } from '@/lib/icons';
import { offerApi, type ListingRow, type OfferData } from '@/lib/offer-bot';
import { filterCount, matchesFilters, toNumber, type ListingFilters, type ListingInput, type OfferListing } from '@/supabase/functions/_shared/offer-bot';
import '@/app/components/offer-bot/offer-bot.css';
import '@/app/components/offer-bot/listing-search.css';

/** A card: a listing on file (it has an id and a list) or a feed result not saved yet. */
type Hit = OfferListing & { key: string; id?: number; list_name?: string; source: string; source_id?: string | null };
type Sort = 'new' | 'price_asc' | 'price_desc' | 'dom_desc';
const HOME = { lat: 29.4252, lng: -98.4946 };
const ACCENT = '#0A8560';
const num = (v: string) => (v.trim() ? toNumber(v) : null);
const facts = (h: Hit) => [
  h.beds != null || h.baths != null ? `${h.beds ?? '?'} bd / ${h.baths ?? '?'} ba` : '', h.sqft ? `${h.sqft.toLocaleString('en-US')} sf` : '', h.property_type ?? '',
].filter(Boolean).join(' · ');

export function ListingSearch({ V, headerLead }: { V: ClozrView; headerLead?: React.ReactNode }) {
  const workspaceId = V.liveIds?.workspaceId ?? null;
  const api = useMemo(() => offerApi(workspaceId, V.liveIds?.userId ?? null), [workspaceId, V.liveIds?.userId]);
  const toast = V.showToast;

  const [data, setData] = useState<OfferData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<ListingFilters>({ status: 'active' });
  const [near, setNear] = useState('');
  const [locating, setLocating] = useState(false);
  const [open, setOpen] = useState(false);
  const [sort, setSort] = useState<Sort>('new');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState<{ name: string; busy: boolean } | null>(null);
  const [found, setFound] = useState<{ at: 'idle' | 'loading' | 'ready'; rows: ListingInput[]; message?: string }>({ at: 'idle', rows: [] });

  const load = useCallback(async () => {
    const r = await api.load();
    if (r.ok) { setData(r.data); setError(null); } else setError(r.message);
    return r.ok ? r.data : null;
  }, [api]);
  useEffect(() => {
    const t = setTimeout(() => void load().then(async (d) => {
      // Pasted rows carry no coordinates: place a first batch so the map is not empty.
      const bare = (d?.listings ?? []).filter((l) => l.lat == null).slice(0, 25).map((l) => l.id);
      if (!bare.length) return;
      const placed = await api.geocode(bare);
      if (placed.length) setData((cur) => (cur ? { ...cur, listings: cur.listings.map((l) => { const p = placed.find((x) => x.id === l.id); return p ? { ...l, lat: p.lat, lng: p.lng } : l; }) } : cur));
    }), 0);
    return () => clearTimeout(t);
  }, [load, api]);

  const feed = !!data && data.status.source !== 'manual';
  const lists = useMemo(() => Array.from(new Set((data?.listings ?? []).map((l) => l.list_name))), [data]);
  const hits: Hit[] = useMemo(() => {
    const base: Hit[] = feed
      ? found.rows.map((r, i) => ({ ...r, key: `f${r.source_id ?? i}` }))
      : (data?.listings ?? []).filter((l) => matchesFilters(l, f)).map((l: ListingRow) => ({ ...l, key: String(l.id) }));
    const by: Record<Sort, (a: Hit, b: Hit) => number> = {
      new: () => 0,
      price_asc: (a, b) => (a.list_price ?? Infinity) - (b.list_price ?? Infinity),
      price_desc: (a, b) => (b.list_price ?? -1) - (a.list_price ?? -1),
      dom_desc: (a, b) => (b.days_on_market ?? -1) - (a.days_on_market ?? -1),
    };
    return sort === 'new' ? base : [...base].sort(by[sort]);
  }, [feed, found.rows, data, f, sort]);

  const pins: MapPin[] = useMemo(() => hits.filter((h) => h.lat != null && h.lng != null)
    .map((h) => ({ id: h.key, lat: h.lat!, lng: h.lng!, color: ACCENT, title: `${h.address}${h.list_price ? `, ${usd(h.list_price)}` : ''}` })), [hits]);
  const bounds = useMemo(() => {
    if (!pins.length || (f.radius_mi && f.center)) return null;
    const lat = pins.map((p) => p.lat), lng = pins.map((p) => p.lng);
    const pad = 0.01;
    return { n: Math.max(...lat) + pad, s: Math.min(...lat) - pad, e: Math.max(...lng) + pad, w: Math.min(...lng) - pad };
  }, [pins, f.radius_mi, f.center]);
  const shownKeys = useMemo(() => new Set(hits.map((h) => h.key)), [hits]);
  const chosen = hits.filter((h) => picked.has(h.key));
  const allPicked = hits.length > 0 && chosen.length === hits.length;
  const unplaced = hits.length - pins.length;
  const active = filterCount(f);

  const set = (patch: Partial<ListingFilters>) => setF((cur) => ({ ...cur, ...patch }));
  const toggle = (key: string) => setPicked((cur) => { const next = new Set(cur); if (!next.delete(key)) next.add(key); return next; });
  const locate = async () => {
    if (!near.trim()) return set({ center: null });
    setLocating(true);
    const r = await api.locate(near.trim());
    setLocating(false);
    if (r.ok) set({ center: { lat: r.data.lat, lng: r.data.lng }, radius_mi: f.radius_mi || 5 }); else toast(r.message, 'error');
  };
  const search = async () => {
    setFound({ at: 'loading', rows: [] });
    const r = await api.search(f);
    setFound(r.ok ? { at: 'ready', rows: r.data } : { at: 'ready', rows: [], message: r.message });
    setPicked(new Set());
  };
  const save = async () => {
    if (!saving) return;
    const name = saving.name.trim();
    if (!name) return;
    setSaving({ name, busy: true });
    const onFile = chosen.filter((h) => h.id != null).map((h) => h.id!);
    const fresh = chosen.filter((h) => h.id == null).map((h) => { const rest: Partial<Hit> = { ...h }; delete rest.key; return rest as ListingInput; });
    const moved = onFile.length ? await api.moveTo(onFile, name) : { ok: true as const };
    const added = fresh.length ? await api.add(fresh, name) : { ok: true as const };
    setSaving(null);
    if (!moved.ok || !added.ok) return toast(!moved.ok ? moved.message : !added.ok ? added.message : '', 'error');
    toast(`${chosen.length} listing${chosen.length === 1 ? '' : 's'} saved to ${name}. Open Offer Bot to price and send.`);
    setPicked(new Set());
    void load();
  };

  const field = (label: string, node: React.ReactNode, wide = false) => <label className={'ls-f' + (wide ? ' ls-f-wide' : '')}><span>{label}</span>{node}</label>;
  const numField = (label: string, key: keyof ListingFilters, placeholder: string) => (
    <input className="ls-input" inputMode="decimal" autoComplete="off" aria-label={label} placeholder={placeholder}
      defaultValue={f[key] != null ? String(f[key]) : ''} onBlur={(e) => set({ [key]: num(e.target.value) })} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );

  return (
    <section className="ls" aria-label="Listing Search" data-screen-label="Listing Search">
      <header className="ls-head">
        <div className="ls-head-row">
          {headerLead ?? <h1 className="ls-h1">Listing Search</h1>}
          <span className="ls-meta" role="status">{data ? `${hits.length.toLocaleString('en-US')} listing${hits.length === 1 ? '' : 's'}${feed ? '' : ' on file'}` : ''}</span>
          <div className="ls-actions">
            <div className="ls-switch" role="group" aria-label="Show">
              <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>List</button>
              <button type="button" aria-pressed={view === 'map'} onClick={() => setView('map')}>Map</button>
            </div>
            <Button icon={<SlidersHorizontal size={14} aria-hidden />} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              Filters{active ? <span className="ls-count" aria-label={`${active} on`}>{active}</span> : null}
            </Button>
            <Button icon={<Plus size={14} aria-hidden />} onClick={() => setAdding(true)} disabled={!data}>Add listings</Button>
          </div>
        </div>
        {open ? (
          <div className="ls-filters" role="group" aria-label="Filters" key={active === 0 ? 'cleared' : 'set'}>
            {field('Status', <select className="ls-select" value={f.status ?? ''} onChange={(e) => set({ status: e.target.value })}><option value="active">Active</option><option value="pending">Pending</option><option value="">Any status</option></select>)}
            {field('City', <input className="ls-input" value={f.city ?? ''} onChange={(e) => set({ city: e.target.value })} autoComplete="off" />)}
            {field('State', <input className="ls-input" value={f.state ?? ''} onChange={(e) => set({ state: e.target.value })} maxLength={2} autoComplete="off" />)}
            {field('Zip', <input className="ls-input" value={f.zip ?? ''} onChange={(e) => set({ zip: e.target.value })} inputMode="numeric" maxLength={5} autoComplete="off" />)}
            {field('Within a radius of this address', <input className="ls-input" value={near} onChange={(e) => setNear(e.target.value)} onBlur={() => { if (near.trim() || f.center) void locate(); }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} placeholder="912 Sample Oak Rd, San Antonio TX…" autoComplete="off" aria-busy={locating} />, true)}
            {field('Radius, miles', <select className="ls-select" value={f.radius_mi ?? 5} onChange={(e) => set({ radius_mi: Number(e.target.value) })} disabled={!f.center}>{[1, 2, 5, 10, 25, 50].map((m) => <option key={m} value={m}>{m}</option>)}</select>)}
            <div className="ls-f"><span>Days on market</span><div className="ls-pair">{numField('Days on market, at least', 'dom_min', 'Min')}{numField('Days on market, at most', 'dom_max', 'Max')}</div></div>
            <div className="ls-f ls-f-wide"><span>List price</span><div className="ls-pair">{numField('List price, at least', 'price_min', 'Min')}{numField('List price, at most', 'price_max', 'Max')}</div></div>
            {field('Beds, at least', <select className="ls-select" value={f.beds_min ?? ''} onChange={(e) => set({ beds_min: num(e.target.value) })}><option value="">Any</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}+</option>)}</select>)}
            {field('Baths, at least', <select className="ls-select" value={f.baths_min ?? ''} onChange={(e) => set({ baths_min: num(e.target.value) })}><option value="">Any</option>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}+</option>)}</select>)}
            {field('Type', <select className="ls-select" value={f.property_type ?? ''} onChange={(e) => set({ property_type: e.target.value })}><option value="">Any type</option>{['Single family', 'Condo', 'Townhouse', 'Multi', 'Land', 'Mobile'].map((t) => <option key={t} value={t}>{t}</option>)}</select>)}
            <div className="ls-f" style={{ flexDirection: 'row', gap: 8 }}>
              {feed ? <Button kind="primary" busy={found.at === 'loading'} disabled={found.at === 'loading'} onClick={() => void search()}>{found.at === 'loading' ? 'Searching…' : 'Search'}</Button> : null}
              <Button onClick={() => { setF({ status: '' }); setNear(''); }} disabled={!active}>Clear</Button>
            </div>
          </div>
        ) : null}
        {error ? <p className="ls-note" data-tone="danger" role="alert">{error}<Button size={28} onClick={() => void load()}>Try again</Button></p> : null}
        {found.message ? <p className="ls-note" data-tone="danger" role="alert">{found.message}</p> : null}
      </header>

      <div className="ls-body" data-view={view}>
        <div className="ls-map">
          <PinMap center={f.center ?? HOME} radiusMi={f.center ? f.radius_mi ?? 5 : null} bounds={bounds} zoom={11} subject={false} pins={pins} height="100%"
            activeId={hover} selected={picked} onPin={(id) => { toggle(id); setView('list'); }} onHover={setHover} noun="listings" label="Map of listings in this search" />
        </div>
        <div className="ls-side">
          {!data && !error ? (
            <div className="ls-state" role="status"><p>Loading listings…</p></div>
          ) : feed && found.at !== 'ready' ? (
            <div className="ls-state"><h2>{found.at === 'loading' ? 'Searching…' : 'Search the listing feed'}</h2><p>Open Filters, enter a zip, a city and state, or an address and radius, then Search. Results stay here until you save them to a list.</p>
              {found.at === 'idle' ? <Button kind="primary" onClick={() => setOpen(true)}>Open filters</Button> : null}</div>
          ) : !hits.length ? (
            <div className="ls-state">
              <h2>{data?.listings.length || feed ? 'No listings match' : 'No listings on file yet'}</h2>
              <p>{data?.listings.length || feed ? 'Loosen a filter, or clear them all.' : 'No listing feed is connected, so Listing Search works on what you add: paste addresses with the listing agent, or upload a CSV.'}</p>
              {data?.listings.length || feed ? <Button onClick={() => { setF({ status: '' }); setNear(''); }}>Clear filters</Button> : <Button kind="primary" onClick={() => setAdding(true)}>Add listings</Button>}
            </div>
          ) : (
            <>
              <div className="ls-side-head">
                <label className="ls-pick-all">
                  <input type="checkbox" className="ls-check" checked={allPicked} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && !allPicked; }}
                    onChange={() => setPicked(allPicked ? new Set() : new Set(shownKeys))} />
                  {chosen.length ? `${chosen.length} selected` : 'Select all'}
                </label>
                <select className="ls-select ls-sort" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                  <option value="new">Newest first</option><option value="price_asc">Price, low to high</option><option value="price_desc">Price, high to low</option><option value="dom_desc">Longest on market</option>
                </select>
                <Button kind="primary" disabled={!chosen.length} onClick={() => setSaving({ name: lists[0] ?? 'Offers', busy: false })}>Save to list</Button>
              </div>
              <ul className="ls-list" aria-label="Listings">
                {hits.map((h) => (
                  <li key={h.key} className="ls-card" data-on={h.key === hover} data-picked={picked.has(h.key)} onMouseEnter={() => setHover(h.key)} onMouseLeave={() => setHover(null)}>
                    <input type="checkbox" className="ls-check" id={`ls-${h.key}`} checked={picked.has(h.key)} onChange={() => toggle(h.key)} aria-label={`Select ${h.address}`} />
                    <div className="ls-card-main">
                      {/* A listing photo comes from the feed's own CDN at whatever size it is; the box is fixed here. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {h.photo_url ? <img className="ls-photo" src={h.photo_url} alt="" width={84} height={64} loading="lazy" /> : null}
                      <div className="ls-top">
                        <label className="ls-addr" htmlFor={`ls-${h.key}`} title={h.address}>{h.address}</label>
                        <span className="ls-price">{usd(h.list_price) || 'No price'}</span>
                      </div>
                      <div className="ls-sub">{[h.city, [h.state, h.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || 'No city on file'}{h.days_on_market != null ? ` · ${h.days_on_market} days on market` : ''}</div>
                      <div className="ls-facts">{facts(h) || 'No building details on file'}</div>
                      <div className="ls-agent" title={h.agent_email ?? undefined}>{[h.brokerage, h.agent_name].filter(Boolean).join(' · ') || 'No brokerage or agent on file'}</div>
                      <div className="ls-badges">
                        {h.list_name ? <Badge>{h.list_name}</Badge> : null}
                        {(h.listing_status ?? 'active') !== 'active' ? <Badge tone="info">{h.listing_status}</Badge> : null}
                        {!h.agent_email ? <Badge tone="warn">No agent email</Badge> : null}
                        {h.lat == null ? <Badge title="The address was not matched to a point">Not on the map</Badge> : null}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="ls-foot">
                <span>{pins.length} of {hits.length} on the map{unplaced ? `, ${unplaced} with no matched address` : ''}</span>
                <span>{feed ? 'From the listing feed' : 'Added by your team'}</span>
              </div>
            </>
          )}
        </div>
      </div>

      {adding && data ? (
        <AddListings api={api} lists={lists} defaultList={lists[0] ?? 'Offers'} onClose={() => setAdding(false)}
          onAdded={(n, name, skipped) => { setAdding(false); toast(`${n} listing${n === 1 ? '' : 's'} added to ${name}.${skipped ? ` ${skipped} line${skipped === 1 ? '' : 's'} had no address.` : ''}`); void load(); }} />
      ) : null}
      {saving ? (
        <CenteredDialog title={`Save ${chosen.length} listing${chosen.length === 1 ? '' : 's'} to a list`} onClose={() => setSaving(null)} width={440}>
          <form className="ls-save" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <label className="ob-field"><span>List</span>
              <input className="ob-input" list="ls-lists" value={saving.name} onChange={(e) => setSaving({ ...saving, name: e.target.value })} maxLength={80} autoComplete="off" />
              <datalist id="ls-lists">{lists.map((l) => <option key={l} value={l} />)}</datalist>
            </label>
            <p className="ob-help">Pick a list or type a new name. Offer Bot sends from a list: one price per row, then one offer per listing agent.</p>
            <div className="ob-row" style={{ justifyContent: 'flex-end' }}>
              <Button onClick={() => setSaving(null)}>Cancel</Button>
              <Button kind="primary" type="submit" busy={saving.busy} disabled={saving.busy || !saving.name.trim()}>{saving.busy ? 'Saving…' : 'Save to list'}</Button>
            </div>
          </form>
        </CenteredDialog>
      ) : null}
    </section>
  );
}
