// The Property Search filter panel: every filter RealEstateAPI's PropertySearch
// supports, grouped under a category rail, with a search box that finds a
// filter by name across the groups. The fields are data (FIELDS), so adding one
// is a line here and a line in _shared/property-search.ts.
//
// Left out on purpose, because the API has no search field for them: owner
// name, owner occupied, zoning, interest rate, loan type and off-market.
'use client';

import React, { useMemo, useState } from 'react';
import { CenteredDialog } from '@/components/ContractsHub';
import { Button } from '@/components/ds/Button';
import { Search } from '@/lib/icons';
import { PS_ENUMS, PS_TYPES, TAX_DELINQUENT_YEARS, type PsFilters } from '@/lib/property-search';

const TYPE_LABEL: Record<string, string> = { SFR: 'Single family', MFR: 'Multi-family', CONDO: 'Condo', MOBILE: 'Mobile home', LAND: 'Land', OTHER: 'Other' };
const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

type K = keyof PsFilters;
type Field =
  | { t: 'text'; k: 'county' | 'city' | 'state' | 'address'; label: string; max?: number; wide?: boolean; hint?: string }
  | { t: 'zips' }
  | { t: 'range'; min: K; max: K; label: string; step?: number; unit?: string }
  | { t: 'num'; k: K; label: string; step?: number }
  | { t: 'dates'; min: 'sale_date_min'; max: 'sale_date_max'; label: string }
  | { t: 'flag'; k: K; label: string }
  | { t: 'select'; k: K; label: string; options: [string, string][] }
  | { t: 'lot' };
const CATS = ['Location', 'Property', 'Owner', 'Distress', 'Market', 'Features', 'Mortgage', 'Details'] as const;
type Cat = (typeof CATS)[number];

const FIELDS: Record<Cat, Field[]> = {
  Location: [
    { t: 'text', k: 'county', label: 'County' }, { t: 'text', k: 'state', label: 'State', max: 2 },
    { t: 'text', k: 'city', label: 'City' }, { t: 'zips' },
    { t: 'text', k: 'address', label: 'Around an address', wide: true, max: 200, hint: 'A full address with city, state and ZIP. Set the radius below.' },
    { t: 'num', k: 'radius_mi', label: 'Radius (miles)', step: 0.25 },
  ],
  Property: [
    { t: 'select', k: 'property_type', label: 'Property type', options: PS_TYPES.map((x) => [x, TYPE_LABEL[x]]) },
    { t: 'range', min: 'beds_min', max: 'beds_max', label: 'Beds' }, { t: 'range', min: 'baths_min', max: 'baths_max', label: 'Baths' },
    { t: 'range', min: 'sqft_min', max: 'sqft_max', label: 'Sqft', step: 50 }, { t: 'lot' },
    { t: 'range', min: 'year_min', max: 'year_max', label: 'Year built' },
    { t: 'range', min: 'value_min', max: 'value_max', label: 'Estimated value ($)', step: 5000 },
    { t: 'range', min: 'sale_price_min', max: 'sale_price_max', label: 'Last sale price ($)', step: 5000 },
    { t: 'dates', min: 'sale_date_min', max: 'sale_date_max', label: 'Last sale date' },
  ],
  Owner: [
    { t: 'select', k: 'owner_type', label: 'Owner type', options: [['individual', 'Individual'], ['corporate', 'Company or LLC'], ['trust', 'Trust'], ['bank', 'Bank owned']] },
    { t: 'range', min: 'years_owned_min', max: 'years_owned_max', label: 'Years owned' },
    { t: 'flag', k: 'absentee', label: 'Absentee owner' }, { t: 'flag', k: 'in_state_owner', label: 'Owner mails in the same state' },
    { t: 'flag', k: 'out_of_state_owner', label: 'Owner mails out of state' },
  ],
  Distress: [
    { t: 'flag', k: 'pre_foreclosure', label: 'Pre-foreclosure notice' }, { t: 'flag', k: 'foreclosure', label: 'In foreclosure' },
    { t: 'flag', k: 'auction', label: 'Auction date set' }, { t: 'flag', k: 'vacant', label: 'Vacant' },
    { t: 'flag', k: 'tax_delinquent', label: `Tax delinquent in the last ${TAX_DELINQUENT_YEARS} years` },
    { t: 'flag', k: 'death', label: 'Owner deceased' }, { t: 'flag', k: 'inherited', label: 'Inherited' },
    { t: 'flag', k: 'judgment', label: 'Judgment on record' }, { t: 'flag', k: 'quit_claim', label: 'Last transfer was a quit claim' },
  ],
  Market: [
    { t: 'flag', k: 'on_market', label: 'On market now' }, { t: 'flag', k: 'mls_pending', label: 'Sale pending' },
    { t: 'flag', k: 'mls_cancelled', label: 'Failed listing' }, { t: 'flag', k: 'mls_sold', label: 'Sold through the MLS' },
    { t: 'flag', k: 'price_reduced', label: 'Price reduced' }, { t: 'flag', k: 'cash_buyer', label: 'Bought with cash' },
    { t: 'flag', k: 'investor_buyer', label: 'Bought by an investor' },
  ],
  Features: [
    { t: 'range', min: 'stories_min', max: 'stories_max', label: 'Stories' }, { t: 'range', min: 'units_min', max: 'units_max', label: 'Units' },
    { t: 'flag', k: 'hoa', label: 'Has an HOA' }, { t: 'flag', k: 'pool', label: 'Pool' }, { t: 'flag', k: 'garage', label: 'Garage' },
    { t: 'flag', k: 'basement', label: 'Basement' }, { t: 'flag', k: 'attic', label: 'Attic' }, { t: 'flag', k: 'deck', label: 'Deck' }, { t: 'flag', k: 'patio', label: 'Patio' },
  ],
  Mortgage: [
    { t: 'num', k: 'equity_pct_min', label: 'Equity, at least (%)', step: 5 },
    { t: 'range', min: 'open_loans_min', max: 'open_loans_max', label: 'Open loans' },
    { t: 'range', min: 'mortgage_min', max: 'mortgage_max', label: 'Open mortgage balance ($)', step: 5000 },
    { t: 'range', min: 'payment_min', max: 'payment_max', label: 'Estimated monthly payment ($)', step: 100 },
    { t: 'flag', k: 'high_equity', label: 'High equity (40% or more)' }, { t: 'flag', k: 'free_clear', label: 'Free and clear' },
    { t: 'flag', k: 'adjustable_rate', label: 'Adjustable rate loan' }, { t: 'flag', k: 'assumable', label: 'Assumable loan' },
    { t: 'flag', k: 'private_lender', label: 'Private lender' },
  ],
  Details: [
    { t: 'select', k: 'building_condition', label: 'Building condition', options: PS_ENUMS.building_condition.map((x) => [x, title(x)]) },
    { t: 'select', k: 'sewage', label: 'Sewer', options: PS_ENUMS.sewage.map((x) => [x, x === 'Yes' ? 'Yes, type unknown' : x]) },
    { t: 'select', k: 'water_source', label: 'Water', options: PS_ENUMS.water_source.map((x) => [x, x]) },
    { t: 'flag', k: 'flood_zone', label: 'In a flood zone' },
  ],
};
const labelOf = (f: Field) => (f.t === 'zips' ? 'ZIP codes' : f.t === 'lot' ? 'Lot size' : f.label);
const keysOf = (f: Field): K[] => (f.t === 'zips' ? ['zips'] : f.t === 'lot' ? ['lot_min', 'lot_max'] : f.t === 'range' || f.t === 'dates' ? [f.min, f.max] : [f.k]);
const isSet = (d: PsFilters, k: K) => { const v = d[k]; return Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== '' && v !== false; };
const ACRE = 43560;

export function FilterPanel({ f, onClose, onApply }: { f: PsFilters; onClose: () => void; onApply: (f: PsFilters) => void }) {
  const [d, setD] = useState<PsFilters>(f);
  const [zips, setZips] = useState((f.zips ?? []).join(', '));
  const [cat, setCat] = useState<Cat>('Location');
  const [find, setFind] = useState('');
  const [acres, setAcres] = useState(false);
  const set = (k: K, v: unknown) => setD((x) => ({ ...x, [k]: v }));
  const centred = d.lat != null && d.lng != null;
  const q = find.trim().toLowerCase();
  const shown = useMemo(() => (q
    ? CATS.flatMap((c) => FIELDS[c].filter((x) => labelOf(x).toLowerCase().includes(q)).map((x) => ({ c, x })))
    : FIELDS[cat].map((x) => ({ c: cat, x }))), [q, cat]);
  const live = { ...d, zips: zips.split(/[\s,]+/).filter((z) => /^\d{5}$/.test(z)) };
  const onIn = (c: Cat) => FIELDS[c].reduce((t, x) => t + (keysOf(x).some((k) => isSet(live, k)) ? 1 : 0), 0);
  const needState = !!(d.county || d.city) && !/^[A-Za-z]{2}$/.test((d.state ?? '').trim()) && !live.zips.length;
  const needRadius = !!d.address && !d.radius_mi;
  const done = () => onApply({ ...live, state: d.state ? d.state.trim().toUpperCase() : null, reapi_id: null });

  const numIn = (k: K, label: string, o: { step?: number; hide?: boolean; scale?: number; disabled?: boolean } = {}) => {
    const raw = d[k] as number | null | undefined;
    const scale = o.scale ?? 1;
    return (
      <div>
        <label className={o.hide ? 'ps-sr' : 'ps-label'} htmlFor={`ps-f-${k}`}>{label}</label>
        <input id={`ps-f-${k}`} name={k} className="ps-input" type="number" inputMode="decimal" min={0} step={o.step ?? 1} disabled={o.disabled} autoComplete="off"
          value={raw == null ? '' : Math.round((raw / scale) * 100) / 100} onChange={(e) => set(k, e.target.value === '' ? null : Math.round(Number(e.target.value) * scale))} />
      </div>
    );
  };
  const pair = (label: string, min: K, max: K, o: { step?: number; scale?: number; extra?: React.ReactNode } = {}) => (
    <fieldset className="ps-range">
      <legend className="ps-label">{label}{o.extra}</legend>
      {numIn(min, `${label}, at least`, { ...o, hide: true })}
      <span aria-hidden="true">to</span>
      {numIn(max, `${label}, at most`, { ...o, hide: true })}
    </fieldset>
  );
  const draw = (x: Field) => {
    switch (x.t) {
      case 'text': return (
        <div className={x.wide ? 'ps-wide' : undefined}>
          <label className="ps-label" htmlFor={`ps-f-${x.k}`}>{x.label}</label>
          <input id={`ps-f-${x.k}`} name={x.k} className="ps-input" autoComplete="off" maxLength={x.max ?? 80} value={d[x.k] ?? ''} onChange={(e) => set(x.k, e.target.value || null)}
            style={x.k === 'state' ? { textTransform: 'uppercase' } : undefined} />
          {x.hint ? <p className="ps-hint">{x.hint}</p> : null}
        </div>
      );
      case 'zips': return (
        <div>
          <label className="ps-label" htmlFor="ps-f-zips">ZIP codes</label>
          <input id="ps-f-zips" name="zips" className="ps-input" inputMode="numeric" autoComplete="off" value={zips} onChange={(e) => setZips(e.target.value)} placeholder="78210, 78212…" />
        </div>
      );
      case 'num': return x.k === 'radius_mi'
        ? <div>{numIn('radius_mi', x.label, { step: x.step, disabled: !centred && !d.address })}<p className="ps-hint">{centred ? 'Measured from the circle on the map.' : 'Needs an address above, or a circle drawn on the map.'}</p></div>
        : numIn(x.k, x.label, { step: x.step });
      case 'range': return pair(x.label, x.min, x.max, { step: x.step });
      case 'lot': return pair('Lot size', 'lot_min', 'lot_max', {
        step: acres ? 0.05 : 500, scale: acres ? ACRE : 1,
        extra: (
          <span className="ps-unit" role="group" aria-label="Lot size unit">
            <button type="button" aria-pressed={!acres} onClick={() => setAcres(false)}>sqft</button>
            <button type="button" aria-pressed={acres} onClick={() => setAcres(true)}>acres</button>
          </span>
        ),
      });
      case 'dates': return (
        <fieldset className="ps-range">
          <legend className="ps-label">{x.label}</legend>
          <div><label className="ps-sr" htmlFor={`ps-f-${x.min}`}>Sold on or after</label><input id={`ps-f-${x.min}`} name={x.min} className="ps-input" type="date" value={d[x.min] ?? ''} onChange={(e) => set(x.min, e.target.value || null)} /></div>
          <span aria-hidden="true">to</span>
          <div><label className="ps-sr" htmlFor={`ps-f-${x.max}`}>Sold on or before</label><input id={`ps-f-${x.max}`} name={x.max} className="ps-input" type="date" value={d[x.max] ?? ''} onChange={(e) => set(x.max, e.target.value || null)} /></div>
        </fieldset>
      );
      case 'flag': return <label className="ps-toggle"><input type="checkbox" name={x.k} className="ps-check" checked={d[x.k] === true} onChange={(e) => set(x.k, e.target.checked)} />{x.label}</label>;
      case 'select': return (
        <div>
          <label className="ps-label" htmlFor={`ps-f-${x.k}`}>{x.label}</label>
          <select id={`ps-f-${x.k}`} name={x.k} className="ps-select" value={(d[x.k] as string | null) ?? ''} onChange={(e) => set(x.k, e.target.value || null)}>
            <option value="">Any</option>
            {x.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      );
    }
  };

  return (
    <CenteredDialog title="Filters" onClose={onClose} width={860} z={90}>
      <form className="ps-fp ps-screen" onSubmit={(e) => { e.preventDefault(); if (!needState && !needRadius) done(); }}>
        <div className="ps-fp-rail">
          <div className="ps-find" style={{ flex: 'none', maxWidth: 'none' }}>
            <label className="ps-label" htmlFor="ps-fp-find">Find a filter</label>
            <Search size={14} aria-hidden className="ps-find-icon" />
            <input id="ps-fp-find" name="find_filter" className="ps-input" type="search" autoComplete="off" value={find} onChange={(e) => setFind(e.target.value)} placeholder="pool, equity, vacant…" />
          </div>
          <div className="ps-fp-cats" role="tablist" aria-label="Filter groups" aria-orientation="vertical">
            {CATS.map((c) => {
              const count = onIn(c);
              return (
                <button key={c} type="button" role="tab" aria-selected={!q && c === cat} className="ps-fp-cat" onClick={() => { setCat(c); setFind(''); }}>
                  {c}{count ? <span className="ps-count">{count}</span> : null}
                </button>
              );
            })}
          </div>
        </div>
        <div className="ps-fp-body" role="tabpanel" aria-label={q ? `Filters matching ${find}` : cat}>
          {shown.length ? (
            <div className="ps-fp-grid">
              {shown.map(({ c, x }) => (
                <div key={c + keysOf(x).join()} className={x.t === 'flag' ? 'ps-fp-flag' : x.t === 'text' && x.wide ? 'ps-wide' : undefined}>
                  {draw(x)}
                  {q ? <p className="ps-hint" style={{ marginTop: 2 }}>In {c}</p> : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="ps-hint" style={{ margin: '24px 0' }}>No filter is called “{find}”. Owner name, owner occupied, zoning and interest rate are not searchable in the property data.</p>
          )}
          {needState ? <p className="ps-hint" role="alert" style={{ color: 'var(--tx-red, #b91c1c)' }}>Add the two-letter state for that county or city (Location).</p> : null}
          {needRadius ? <p className="ps-hint" role="alert" style={{ color: 'var(--tx-red, #b91c1c)' }}>Add a radius for that address (Location).</p> : null}
        </div>
        <div className="ps-fp-foot">
          <Button type="button" onClick={() => { setD({ polygon: f.polygon, lat: f.lat, lng: f.lng, radius_mi: f.lat != null ? f.radius_mi : null }); setZips(''); }}>Reset all</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={needState || needRadius}>Apply filters</Button>
        </div>
      </form>
    </CenteredDialog>
  );
}
