// Property Search: off-market houses on a map, from RealEstateAPI's
// PropertySearch through the `property-search` edge function.
//
// The top bar holds the address or APN box, the count chips (each one a
// filter you can turn on), Filters and the saved search picker. The map on the
// left draws the area (a shape, a circle, or a county from the form) and the
// results as clusters, then price pins; the cards on the right are the same
// rows, with select, sort and Actions.
//
// Counts follow every change of the search. A page of properties is asked
// for with "Show properties" and each further page is its own press, so a
// county-wide search never pulls thousands of records by accident; a page
// already loaded in the last 24 hours comes from property_search_cache.
// Each card carries a 0 to 100 lead score from its stacked signals.
//
// A CSV or spreadsheet of addresses can be uploaded and matched to records, and
// My lists shows the lists this screen has filled.
//
// Bulk actions put results in People through the import's duplicate review
// (lib/property-search.ts), so nothing is created twice. Comps and calculators
// are COMPR's: the drawer opens its report, it does not rebuild them.
// The demo (no workspace) shows sample rows and writes nothing.
'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { useSession, sessionRole } from '@/lib/session';
import { heat } from '@/lib/heat';
import { useSavedViews } from '@/lib/saved-views';
import { downloadCsv } from '@/lib/csv-export';
import { autocomplete, type Suggestion } from '@/lib/property-search';
import { runCompr } from '@/lib/compr';
import { comprLeadIdFromUrl } from '@/lib/compr-embed';
import { comprReportHref, comprWaitHref, navigateComprWindow } from '@/lib/compr-window';
import { SaveToListDialog } from '@/components/SaveToListDialog';
import { parseTable } from '@/lib/parse-table';
import { bestSheet, isTextTable, readSpreadsheet, rowsToCsv } from '@/lib/sheet-file';
import type { TraceRecord } from '@/lib/bulk-skip-trace';
import {
  DEMO_CHIPS, DEMO_RESULTS, MATCH_BATCH, PS_PAGE_DEFAULT, TAX_DELINQUENT_YEARS, UPLOAD_MAX, addressesFromTable, compactCount, countSearch, filterCount, hasPlace, loadMyLists,
  matchAddresses, pageSearch, pushToPeople, resultsCsv, shortUsd, traceRecordOf, usd,
  type PeoplePush, type PsChips, type PsFilters, type PsResult, type PsSort, type PsSortKey,
} from '@/lib/property-search';
import { PinMap, type Drawn, type MapPin } from '@/components/maps/PinMap';
import { Button, IconButton } from '@/components/ds/Button';
import { ViewMenu } from '@/components/ViewControls';
import { FilterPanel } from '@/components/property-search/FilterPanel';
import { PropertyRecord, ScoreMark } from '@/components/property-search/PropertyRecord';
import { CenteredDialog } from '@/components/ContractsHub';
import { BulkSkipTrace } from '@/components/BulkSkipTrace';
import { ChevronDown, ChevronLeft, ChevronRight, Download, List, Map as MapIcon, MapPin as PinIcon, MoreHorizontal, Search, SlidersHorizontal, Tag, Upload, UserPlus, Users, X } from '@/lib/icons';
import '@/components/property-search/property-search.css';

const WRITE_ROLES = new Set(['owner', 'admin', 'acquisitions', 'dispositions', 'member']);
const HOME = { lat: 29.4241, lng: -98.4936 }; // San Antonio, where the map opens before a search.
const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, one: string, many = one + 's') => `${n(v)} ${v === 1 ? one : many}`;

type Config = { filters: PsFilters; sort: PsSort | null };

const CHIPS: { key: keyof PsChips; filter: keyof PsFilters; label: string }[] = [
  { key: 'absentee', filter: 'absentee', label: 'Absentee' },
  { key: 'vacant', filter: 'vacant', label: 'Vacant' },
  { key: 'high_equity', filter: 'high_equity', label: 'High equity' },
  { key: 'free_clear', filter: 'free_clear', label: 'Free and clear' },
  { key: 'tax_delinquent', filter: 'tax_delinquent', label: 'Tax delinquent' },
  { key: 'on_market', filter: 'on_market', label: 'On market' },
  { key: 'cash_buyers', filter: 'cash_buyer', label: 'Cash buyers' },
];

const SORTS: { value: string; label: string }[] = [
  { value: 'score', label: 'Lead score, high to low' },
  { value: '', label: 'As the records come' },
  { value: 'value:desc', label: 'Value, high to low' }, { value: 'value:asc', label: 'Value, low to high' },
  { value: 'equity:desc', label: 'Equity, high to low' },
  { value: 'years_owned:desc', label: 'Owned longest' },
  { value: 'sale_date:desc', label: 'Sold most recently' }, { value: 'sale_date:asc', label: 'Sold longest ago' },
  { value: 'year_built:asc', label: 'Oldest built' }, { value: 'year_built:desc', label: 'Newest built' },
  { value: 'sqft:desc', label: 'Largest house' }, { value: 'lot:desc', label: 'Largest lot' },
];

/** Where the search is looking, in a few words. */
function placeLabel(f: PsFilters): string | null {
  if (f.polygon?.length) return 'Drawn area';
  if (f.lat != null && f.radius_mi) return `${f.radius_mi} mi circle`;
  if (f.address && f.radius_mi) return `${f.radius_mi} mi around ${f.address.split(',')[0]}`;
  const town = [f.city, f.county ? `${f.county} County` : null].filter(Boolean).join(', ');
  const where = [town, f.state].filter(Boolean).join(', ');
  return [where, f.zips?.length ? `ZIP ${f.zips.join(', ')}` : null].filter(Boolean).join(' · ') || null;
}

const facts = (r: PsResult) => [
  r.beds != null || r.baths != null ? `${r.beds ?? '?'} bd / ${r.baths ?? '?'} ba` : null,
  r.sqft ? `${n(r.sqft)} sqft` : null, r.year_built ? `Built ${r.year_built}` : null,
].filter(Boolean).join(' · ');

type Load =
  | { at: 'idle' }
  | { at: 'loading' }
  | { at: 'ready'; rows: PsResult[]; total: number; page: number; size: number; cached: boolean }
  | { at: 'error'; message: string };
const DEMO_LOAD: Load = { at: 'ready', rows: DEMO_RESULTS, total: DEMO_RESULTS.length, page: 0, size: PS_PAGE_DEFAULT, cached: true };

export function PropertySearch({ V, headerLead }: { V: ClozrView; headerLead?: React.ReactNode }) {
  const sess = useSession();
  const workspaceId = sess.workspace?.id ?? null;
  const userId = sess.user?.id ?? null;
  const role = sessionRole(sess);
  const demo = sess.demo || !workspaceId;
  const canWrite = !demo && !!role && WRITE_ROLES.has(role);
  const mobile = !!V.isMobile;
  const toast = V.showToast;

  const [f, setF] = useState<PsFilters>({});
  const [sort, setSort] = useState<PsSort | null>(null);
  // What the last count call answered, and for which search; the chips read it against the search on screen.
  const [counted, setCounted] = useState<{ key: string; chips?: PsChips; message?: string } | null>(null);
  const [load, setLoad] = useState<Load>(() => (demo ? DEMO_LOAD : { at: 'idle' }));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const [tracing, setTracing] = useState<TraceRecord[] | null>(null);
  const [counts, setCounts] = useState(0);
  // Lead score order is a sort of the page in hand, so it never asks for the page again.
  const [byScore, setByScore] = useState(true);
  const [focus, setFocus] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [myLists, setMyLists] = useState(false);
  const [upload, setUpload] = useState<{ name: string; asked: number; matched: number; missed: string[] } | null>(null);
  const [matching, setMatching] = useState<{ name: string; done: number; total: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const placed = demo || hasPlace(f) || !!upload;

  const fetchPage = useCallback((query: PsFilters, order: PsSort | null, page: number) => {
    if (demo) { setLoad(DEMO_LOAD); return; }
    if (!workspaceId) return;
    setLoad({ at: 'loading' });
    void pageSearch(workspaceId, query, order, page, PS_PAGE_DEFAULT).then((r) => {
      setLoad(r.ok ? { at: 'ready', rows: r.data.results, total: r.data.total, page: r.data.page, size: r.data.size, cached: r.data.cached } : { at: 'error', message: r.message });
    });
  }, [demo, workspaceId]);

  // A changed search is a new list: nothing is loaded for it until it is asked for.
  // One property looked up by address is a single record, so that loads on the pick; the demo keeps its sample rows.
  const change = useCallback((next: PsFilters, nextSort: PsSort | null = sort) => {
    setF(next); setSort(nextSort); setPicked(new Set()); setOpenId(null); setFocus(null); setUpload(null);
    if (demo || next.reapi_id) fetchPage(next, nextSort, 0);
    else setLoad({ at: 'idle' });
  }, [sort, demo, fetchPage]);

  const apply = useCallback((c: Config | null) => change(c?.filters ?? {}, c?.sort ?? null), [change]);
  const sv = useSavedViews<Config>('property-search', workspaceId, userId, apply, { oncePerSession: true });
  const current: Config = useMemo(() => ({ filters: f, sort }), [f, sort]);
  const dirty = !!sv.active && JSON.stringify(sv.active.config) !== JSON.stringify(current);

  // Counts are free, so the chips follow the search. A single property looked up by address has none.
  const countKey = JSON.stringify([f, counts]);
  const countable = !demo && hasPlace(f) && !f.reapi_id && !!workspaceId;
  useEffect(() => {
    if (!countable || !workspaceId) return;
    let live = true;
    const t = setTimeout(() => {
      void countSearch(workspaceId, f).then((r) => { if (live) setCounted(r.ok ? { key: countKey, chips: r.data.chips } : { key: countKey, message: r.message }); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- countKey stands for f
  }, [countKey, countable, workspaceId]);
  const fresh = counted?.key === countKey;
  const chips: { at: 'idle' | 'loading' | 'ready' | 'error'; chips?: PsChips; message?: string } = demo ? { at: 'ready', chips: DEMO_CHIPS }
    : !countable ? { at: 'idle' }
    : !fresh ? { at: 'loading', chips: counted?.chips }
    : counted?.chips ? { at: 'ready', chips: counted.chips } : { at: 'error', message: counted?.message };

  const rows = useMemo(() => { const got = load.at === 'ready' ? load.rows : []; return byScore ? [...got].sort((a, b) => b.score - a.score) : got; }, [load, byScore]);
  const open = openId ? rows.find((r) => r.id === openId) ?? null : null;
  const total = load.at === 'ready' ? load.total : chips.chips?.total ?? null;
  const pickedRows = rows.filter((r) => picked.has(r.id));

  // ---- map ----
  const pins: MapPin[] = useMemo(() => rows.filter((r) => r.lat != null && r.lng != null).map((r) => ({
    id: r.id, lat: r.lat!, lng: r.lng!, color: heat(r.score).stroke, title: `${r.street}${r.value ? `, ${usd(r.value)}` : ''}`, label: shortUsd(r.value) ?? undefined,
  })), [rows]);
  const bounds = useMemo(() => {
    const pts: [number, number][] = [...(f.polygon ?? []), ...pins.map((p) => [p.lat, p.lng] as [number, number])];
    if (!pts.length || (f.lat != null && f.radius_mi) || focus) return null;
    const lats = pts.map((p) => p[0]); const lngs = pts.map((p) => p[1]);
    return { n: Math.max(...lats), s: Math.min(...lats), e: Math.max(...lngs), w: Math.min(...lngs) };
  }, [f.polygon, f.lat, f.radius_mi, pins, focus]);
  const circle = f.lat != null && f.lng != null && f.radius_mi ? { lat: f.lat, lng: f.lng } : null;
  const focused = focus ? rows.find((r) => r.id === focus && r.lat != null && r.lng != null) ?? null : null;
  const showOnMap = (id: string) => { setFocus(id); setOpenId(null); setView('map'); };
  const popup = (id: string) => {
    const r = rows.find((x) => x.id === id);
    if (!r) return null;
    return (
      <div className="ps-pop">
        <div className="ps-card-top"><span className="ps-addr">{r.street}</span><ScoreMark score={r.score} /></div>
        <div className="ps-facts">{usd(r.value) ?? 'No estimate'}{facts(r) ? ` · ${facts(r)}` : ''}</div>
        <div className="ps-owner">{r.owner_name ?? 'No owner on record'}</div>
        {r.badges.length ? <div className="ps-badges">{r.badges.slice(0, 4).map((b) => <span key={b} className="ps-badge">{b}</span>)}</div> : null}
        <div className="ps-drawer-actions" style={{ marginTop: 10 }}>
          <Button size={28} kind="solid" onClick={() => { setOpenId(r.id); setFocus(null); setView('list'); }}>Open record</Button>
          <Button size={28} onClick={() => toggle(r.id)}>{picked.has(r.id) ? 'Unselect' : 'Select'}</Button>
        </div>
      </div>
    );
  };
  const onDraw = (d: Drawn) => change(d.kind === 'polygon'
    ? { ...f, reapi_id: null, polygon: d.points, lat: null, lng: null, radius_mi: null }
    : { ...f, reapi_id: null, polygon: null, lat: d.lat, lng: d.lng, radius_mi: d.radiusMi });
  const clearArea = () => change({ ...f, polygon: null, lat: null, lng: null, radius_mi: null });
  const area = placeLabel(f);

  // ---- selection and bulk actions ----
  const toggle = (id: string) => setPicked((s) => { const next = new Set(s); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const said = (p: PeoplePush) => [
    p.created ? `${plural(p.created, 'record')} added to People` : null,
    p.existing ? `${n(p.existing)} already there` : null,
    p.noOwner ? `${n(p.noOwner)} had no owner on record` : null,
  ].filter(Boolean).join(', ') || 'Nothing to add';

  /** Results into People (no duplicates). Returns the push, or null when it could not run. */
  const push = async (list: PsResult[], what: string, tag?: string | null): Promise<PeoplePush | null> => {
    if (demo) { toast('The demo adds nothing. Sign in to a workspace to use it.'); return null; }
    if (!canWrite || !workspaceId) { toast('Your role cannot add records to People.', 'error'); return null; }
    setBusy(what); setMenu(false);
    try {
      const p = await pushToPeople(workspaceId, userId, list, tag);
      if (p.errors.length) toast(`${said(p)}. ${p.errors[0]}`, 'error');
      return p;
    } catch (e) {
      toast(`People did not take those records: ${(e as Error).message}`, 'error');
      return null;
    } finally { setBusy(null); }
  };
  const addPeople = async (list: PsResult[], tag?: string | null) => {
    const p = await push(list, 'people', tag);
    if (p && !p.errors.length) toast(tag ? `${said(p)}. ${plural(p.sellers.length, 'record')} on the list ${tag}.` : `${said(p)}.`, 'success');
  };
  const trace = async (list: PsResult[]) => {
    const p = await push(list, 'trace');
    if (!p) return;
    if (!p.sellers.length) return toast(`${said(p)}, so there is nobody to trace.`);
    setTracing(p.sellers.map((s) => traceRecordOf(s.result, s.sellerId)));
  };
  const exportCsv = (list: PsResult[]) => { downloadCsv(`property-search-${new Date().toISOString().slice(0, 10)}.csv`, resultsCsv(list)); setMenu(false); toast(`Exported ${plural(list.length, 'property', 'properties')}.`, 'success'); };

  /** COMPR runs on a People record, so the house becomes one first (or is found), then its report opens. */
  const openCompr = async (r: PsResult) => {
    if (demo || !canWrite || !workspaceId) return toast(demo ? 'The demo does not run COMPR.' : 'Your role cannot run COMPR.');
    navigateComprWindow(comprWaitHref({ address: r.address, photos: 0 }));
    const p = await push([r], 'compr');
    const sellerId = p?.sellers[0]?.sellerId;
    const fail = (why: string) => { navigateComprWindow(comprWaitHref({ address: r.address, photos: 0 }) + '&error=' + encodeURIComponent(why)); toast('COMPR: ' + why, 'error'); };
    if (!sellerId) return fail(p?.noOwner ? 'there is no owner on record, so there is no People record to run it on.' : 'the People record could not be made.');
    setBusy('compr');
    const run = await runCompr(workspaceId, sellerId);
    setBusy(null);
    const lead = run.ok ? comprLeadIdFromUrl(run.reportUrl) : null;
    if (!lead) return fail(run.ok ? 'it finished without a report link.' : run.message);
    navigateComprWindow(comprReportHref(lead));
  };

  /** An uploaded sheet of addresses, matched to records a hundred at a time. */
  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (demo || !workspaceId) return toast('The demo does not match lists. Sign in to a workspace to use it.');
    let addresses: string[] = [];
    try {
      const text = isTextTable(file.name, file.type) ? await file.text() : rowsToCsv(bestSheet(await readSpreadsheet(file.name, await file.arrayBuffer()))?.rows ?? []);
      addresses = addressesFromTable(parseTable(text));
    } catch { return toast(`${file.name} could not be read. Save it as CSV and try again.`, 'error'); }
    if (!addresses.length) return toast('No addresses found. The sheet needs an address column, with city, state and ZIP beside it or in the same cell.', 'error');
    const list = addresses.slice(0, UPLOAD_MAX);
    setF({}); setSort(null); setPicked(new Set()); setOpenId(null); setFocus(null); setUpload(null); setLoad({ at: 'loading' });
    setMatching({ name: file.name, done: 0, total: list.length });
    const found: PsResult[] = []; const missed: string[] = []; let stopped: string | null = null;
    for (let i = 0; i < list.length && !stopped; i += MATCH_BATCH) {
      const r = await matchAddresses(workspaceId, list.slice(i, i + MATCH_BATCH));
      if (!r.ok) { stopped = r.message; break; }
      for (const m of r.data.matches) { if (m.result) { if (!found.some((x) => x.id === m.result!.id)) found.push(m.result); } else missed.push(m.input); }
      stopped = r.data.stopped;
      setMatching({ name: file.name, done: Math.min(list.length, i + MATCH_BATCH), total: list.length });
    }
    setMatching(null);
    if (stopped && !found.length) { setLoad({ at: 'error', message: stopped }); return; }
    setUpload({ name: file.name, asked: list.length, matched: found.length, missed });
    setLoad({ at: 'ready', rows: found, total: found.length, page: 0, size: Math.max(1, found.length), cached: false });
    const extra = addresses.length > UPLOAD_MAX ? ` Only the first ${UPLOAD_MAX} of ${n(addresses.length)} were read.` : '';
    toast(stopped ? `Matched ${n(found.length)} before it stopped: ${stopped}` : `Matched ${n(found.length)} of ${plural(list.length, 'address', 'addresses')}.${extra}`, stopped ? 'error' : 'success');
  };

  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const away = (e: MouseEvent) => { if (!moreRef.current?.contains(e.target as Node)) setMore(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMore(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [more]);

  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [menu]);

  const active = filterCount(f);
  const pages = load.at === 'ready' ? Math.max(1, Math.ceil(Math.min(load.total, 2000) / load.size)) : 1;
  const sortValue = byScore ? 'score' : sort ? `${sort.key}:${sort.dir}` : '';

  return (
    <section className="ps-screen" aria-label="Property Search" data-screen-label="Property Search">
      <header className="ps-head">
        <div className="ps-head-row">
          {headerLead ?? <h1 className="ps-h1">Property Search</h1>}
          <AddressBox workspaceId={workspaceId} demo={demo} f={f} onProperty={(s) => change({ reapi_id: s.reapi_id })} onApn={(apn) => change({ ...f, reapi_id: null, apn })} toast={toast} />
          <div className="ps-head-actions">
            <div className="ps-switch" role="group" aria-label="Show">
              <Button kind={view === 'list' ? 'solid' : 'ghost'} aria-pressed={view === 'list'} onClick={() => setView('list')} icon={<List size={14} aria-hidden />}>List</Button>
              <Button kind={view === 'map' ? 'solid' : 'ghost'} aria-pressed={view === 'map'} onClick={() => setView('map')} icon={<MapIcon size={14} aria-hidden />}>Map</Button>
            </div>
            <Button onClick={() => setFiltersOpen(true)} icon={<SlidersHorizontal size={14} aria-hidden />} aria-haspopup="dialog">
              Filters{active ? <span className="ps-count" aria-label={`${active} on`}>{active}</span> : null}
            </Button>
            <ViewMenu sv={sv} current={current} dirty={dirty} onApply={apply} onToast={toast} pill={mobile} align="right" />
            <div className="ps-menu-wrap" ref={moreRef}>
              <IconButton label="More: upload a list, my lists" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((m) => !m)} icon={<MoreHorizontal size={15} aria-hidden />} />
              {more ? (
                <div className="ps-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => { setMore(false); fileRef.current?.click(); }}><Upload size={14} aria-hidden />Upload a list of addresses</button>
                  <button type="button" role="menuitem" onClick={() => { setMore(false); setMyLists(true); }}><Tag size={14} aria-hidden />My lists</button>
                </div>
              ) : null}
              <input ref={fileRef} type="file" hidden accept=".csv,.tsv,.txt,.xlsx,.xls" aria-label="Upload a list of addresses" onChange={(e) => void onFile(e)} />
            </div>
          </div>
        </div>

        <div className="ps-chips" role="group" aria-label="Counts in this search">
          {total != null && placed && !f.reapi_id && !upload ? <span className="ps-total" aria-live="polite">{n(total)} {total === 1 ? 'property' : 'properties'}</span> : null}
          {CHIPS.map((c) => {
            const on = f[c.filter] === true;
            const v = chips.chips?.[c.key];
            return (
              <button key={c.key} type="button" className="ps-chip" aria-pressed={on} disabled={!placed || !!f.reapi_id || !!upload}
                title={c.key === 'tax_delinquent' ? `A delinquent tax year in the last ${TAX_DELINQUENT_YEARS} years` : undefined}
                onClick={() => change({ ...f, [c.filter]: !on })}>
                {c.label}
                {chips.at === 'loading' && v == null ? <span className="ps-chip-skel" aria-hidden /> : v != null ? <b style={{ opacity: chips.at === 'loading' ? 0.5 : 1 }}>{compactCount(v)}</b> : null}
              </button>
            );
          })}
        </div>
        {chips.at === 'error' ? (
          <p className="ps-note" role="alert">Counts did not load: {chips.message}<Button size={28} onClick={() => setCounts((x) => x + 1)}>Try again</Button></p>
        ) : null}
      </header>

      <div className="ps-body" data-view={view}>
        <div className="ps-map">
          <PinMap center={focused ? { lat: focused.lat!, lng: focused.lng! } : circle ?? HOME} radiusMi={!focused && circle ? f.radius_mi : null} bounds={bounds} zoom={focused ? 17 : bounds ? 16 : 11} subject={false} pins={pins} height="100%"
            activeId={hover ?? focus ?? openId} selected={picked} onPin={setFocus} onHover={setHover} popup={popup} popupId={focus} onClosePopup={() => setFocus(null)}
            noun="properties" label="Map of properties in this search" onDraw={onDraw} area={f.polygon ?? null} imagery
            topLeft={upload ? <span className="ps-area" style={{ paddingRight: 12 }}>{upload.name}</span> : area && !f.reapi_id ? (
              <span className="ps-area">{area}
                {f.polygon?.length || circle ? <IconButton kind="ghost" size={28} label="Clear the drawn area" onClick={clearArea} icon={<X size={13} aria-hidden />} /> : null}
              </span>
            ) : undefined} />
        </div>

        <div className="ps-side">
          {load.at === 'ready' && rows.length ? (
            <div className="ps-side-head">
              <label className="ps-pick-all">
                <input type="checkbox" className="ps-check" checked={allPicked} ref={(el) => { if (el) el.indeterminate = picked.size > 0 && !allPicked; }} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.id)))} />
                {picked.size ? `${n(picked.size)} selected` : 'Select all'}
              </label>
              <div style={{ marginLeft: 'auto' }}>
                <label className="ps-label" htmlFor="ps-sort">Sort</label>
                <select id="ps-sort" name="sort" className="ps-select ps-sort" value={sortValue} disabled={!!f.reapi_id}
                  onChange={(e) => {
                    if (e.target.value === 'score') return setByScore(true);
                    setByScore(false);
                    const [k, d] = e.target.value.split(':');
                    const next = k ? { key: k as PsSortKey, dir: d as 'asc' | 'desc' } : null;
                    if (JSON.stringify(next) !== JSON.stringify(sort)) change(f, next);
                  }}>
                  {SORTS.filter((s) => s.value === 'score' || s.value === '' || (!demo && !upload)).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </div>
              <div className="ps-menu-wrap" ref={menuRef}>
                <Button kind="solid" disabled={!picked.size || !!busy} busy={!!busy} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} iconRight={<ChevronDown size={13} aria-hidden />}>
                  {busy ? 'Working…' : 'Actions'}
                </Button>
                {menu ? (
                  <div className="ps-menu" role="menu">
                    <button type="button" role="menuitem" onClick={() => void addPeople(pickedRows)}><UserPlus size={14} aria-hidden />Add to People</button>
                    <button type="button" role="menuitem" onClick={() => { setMenu(false); setListing(true); }}><Tag size={14} aria-hidden />Add to a list</button>
                    <button type="button" role="menuitem" onClick={() => void trace(pickedRows)}><Users size={14} aria-hidden />Skip trace</button>
                    <button type="button" role="menuitem" onClick={() => exportCsv(pickedRows)}><Download size={14} aria-hidden />Export CSV<small>{n(picked.size)}</small></button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {!placed ? (
            <StartPanel onCounty={(county, state) => change({ ...f, county, state })} onFilters={() => setFiltersOpen(true)} />
          ) : load.at === 'idle' ? (
            <div className="ps-state">
              <h2>{total != null ? `${n(total)} ${total === 1 ? 'property matches' : 'properties match'}` : chips.at === 'error' ? 'Ready to search' : 'Counting…'}</h2>
              <p>Properties load {PS_PAGE_DEFAULT} at a time, and each page is ordered best lead first. Narrow the search with the chips and Filters, then show them.</p>
              <Button kind="primary" disabled={total === 0} onClick={() => fetchPage(f, sort, 0)}>
                {total === 0 ? 'Nothing to show' : `Show ${total != null && total < PS_PAGE_DEFAULT ? n(total) : PS_PAGE_DEFAULT} properties`}
              </Button>
            </div>
          ) : load.at === 'loading' ? (
            <div className="ps-list" role="status" aria-label={matching ? `Matching ${matching.name}…` : 'Loading properties…'}>
              {matching ? <p className="ps-hint" style={{ margin: '0 2px 2px' }}>Matching {matching.name}: {n(matching.done)} of {n(matching.total)} addresses…</p> : null}
              {Array.from({ length: 6 }, (_, i) => <div key={i} className="ps-skel" />)}
            </div>
          ) : load.at === 'error' ? (
            <div className="ps-state" role="alert">
              <h2>The properties did not load</h2>
              <p>{load.message}</p>
              <Button kind="primary" onClick={() => fetchPage(f, sort, 0)}>Try again</Button>
            </div>
          ) : !rows.length ? (
            <div className="ps-state">
              <h2>{upload ? 'None of those addresses matched' : 'No properties match'}</h2>
              <p>{upload ? `${upload.name} had ${plural(upload.asked, 'address', 'addresses')}, and none is in the property data as written. Check that each row has a street number, city, state and ZIP.` : 'Nothing in this area fits every filter. Turn a chip off or widen a range in Filters.'}</p>
              {upload ? <Button kind="primary" onClick={() => fileRef.current?.click()}>Upload another list</Button> : <Button kind="primary" onClick={() => setFiltersOpen(true)}>Open Filters</Button>}
            </div>
          ) : (
            <>
              <ul className="ps-list" aria-label="Properties" style={{ listStyle: 'none', margin: 0 }}>
                {rows.map((r) => (
                  <li key={r.id} className="ps-card" data-on={r.id === openId || r.id === hover} data-picked={picked.has(r.id)} onMouseEnter={() => setHover(r.id)} onMouseLeave={() => setHover(null)}>
                    <input type="checkbox" className="ps-check" checked={picked.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${r.street}`} />
                    <div style={{ minWidth: 0 }}>
                      <div className="ps-card-top">
                        <button type="button" className="ps-card-open ps-addr" onClick={() => setOpenId(r.id)} aria-haspopup="dialog">{r.street}</button>
                        <span className="ps-value" title="Estimated value">{usd(r.value) ?? 'No estimate'}</span>
                        <ScoreMark score={r.score} />
                      </div>
                      <div className="ps-sub">{[r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</div>
                      <div className="ps-facts">{facts(r) || 'No building details on record'}</div>
                      <div className="ps-owner">{r.owner_name ?? 'No owner on record'}{r.owner_type ? <span> · {r.owner_type}</span> : null}</div>
                    </div>
                    <div className="ps-badges">
                      {r.badges.map((b) => <span key={b} className="ps-badge">{b}</span>)}
                      {r.lat != null && r.lng != null ? <button type="button" className="ps-show" onClick={() => showOnMap(r.id)}><PinIcon size={12} aria-hidden />Show on map</button> : null}
                    </div>
                  </li>
                ))}
              </ul>
              {upload ? (
                <div className="ps-foot">
                  <span>{n(upload.matched)} of {n(upload.asked)} addresses matched{upload.missed.length ? ` · ${n(upload.missed.length)} not found` : ''}</span>
                  {upload.missed.length ? <Button size={28} onClick={() => downloadCsv('addresses-not-found.csv', rowsToCsv([['Address'], ...upload.missed.map((a) => [a])]))} icon={<Download size={13} aria-hidden />}>Not found</Button> : null}
                </div>
              ) : !f.reapi_id ? (
                <div className="ps-foot">
                  <span>Page {n(load.page + 1)} of {n(pages)} · {n(load.total)} in all</span>
                  <Button size={28} disabled={load.page === 0} onClick={() => fetchPage(f, sort, load.page - 1)} icon={<ChevronLeft size={13} aria-hidden />}>Previous</Button>
                  <Button size={28} disabled={load.page + 1 >= pages || demo} onClick={() => fetchPage(f, sort, load.page + 1)} iconRight={<ChevronRight size={13} aria-hidden />}>Next {PS_PAGE_DEFAULT}</Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {filtersOpen ? <FilterPanel f={f} onClose={() => setFiltersOpen(false)} onApply={(next) => { change(next); setFiltersOpen(false); }} /> : null}
      {myLists ? <MyLists workspaceId={workspaceId} demo={demo} onClose={() => setMyLists(false)} onPeople={() => { setMyLists(false); V.goPeople(); }} /> : null}

      {open ? (
        <PropertyRecord key={open.id} r={open} mobile={mobile} workspaceId={workspaceId} demo={demo} busy={busy} canWrite={canWrite}
          onClose={() => setOpenId(null)} onCompr={() => void openCompr(open)} onPeople={() => void addPeople([open])} onTrace={() => void trace([open])}
          onAround={open.lat != null && open.lng != null ? () => change({ lat: open.lat, lng: open.lng, radius_mi: 0.5 }) : undefined}
          onShow={open.lat != null && open.lng != null ? () => showOnMap(open.id) : undefined} />
      ) : null}

      {listing ? (
        <SaveToListDialog count={picked.size} noun="property" nounPlural="properties" recordType="contact" workspaceId={workspaceId} userId={userId} onClose={() => setListing(false)}
          onAdd={(tag) => { setListing(false); void addPeople(pickedRows, tag); }} />
      ) : null}

      {tracing ? (
        <CenteredDialog title={`Skip trace · ${tracing.length === 1 ? tracing[0].name : plural(tracing.length, 'owner')}`} onClose={() => setTracing(null)} width={620} z={90}>
          <BulkSkipTrace kind="seller" records={tracing} workspaceId={workspaceId} canWrite={canWrite} userId={userId} toast={toast} onDone={() => undefined} onClose={() => setTracing(null)} />
        </CenteredDialog>
      ) : null}
    </section>
  );
}

// ---- the address or APN box -------------------------------------------------------------

function AddressBox({ workspaceId, demo, f, onProperty, onApn, toast }: {
  workspaceId: number | null; demo: boolean; f: PsFilters;
  onProperty: (s: Suggestion & { reapi_id: string }) => void; onApn: (apn: string) => void; toast: ClozrView['showToast'];
}) {
  const [q, setQ] = useState('');
  // What autocomplete last answered and for which text; shown only while it is still the text in the box.
  const [found, setFound] = useState<{ q: string; list: Suggestion[] } | null>(null);
  const [shut, setShut] = useState(false);
  const [at, setAt] = useState(0);
  const isApn = /^[\d][\d\-. ]{5,}$/.test(q.trim()) && !/[a-z]/i.test(q);
  const hits = !shut && !isApn && found?.q === q.trim() ? found.list : null;

  // RealEstateAPI's autocomplete is free; 250ms after the last key, and never for an APN.
  useEffect(() => {
    const text = q.trim();
    if (demo || !workspaceId || text.length < 4 || isApn) return;
    let live = true;
    const t = setTimeout(() => { void autocomplete(workspaceId, text).then((r) => { if (live) { setFound({ q: text, list: r.ok ? r.data.results.filter((s) => s.reapi_id) : [] }); setAt(0); } }); }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, demo, workspaceId, isApn]);

  const pick = (s: Suggestion) => { if (!s.reapi_id) return; setQ(s.title || s.address); setShut(true); onProperty(s as Suggestion & { reapi_id: string }); };
  const enter = () => {
    if (demo) return toast('The demo does not search. Sign in to a workspace to use it.');
    if (isApn) {
      if (!(f.zips?.length || (f.county && f.state))) return toast('An APN search needs a county or ZIP. Set one in Filters first.');
      return onApn(q.trim());
    }
    if (hits?.length) pick(hits[at] ?? hits[0]);
  };

  return (
    <div className="ps-find">
      <label className="ps-label" htmlFor="ps-find">Address or APN</label>
      <Search size={14} aria-hidden className="ps-find-icon" />
      <input id="ps-find" name="address_or_apn" className="ps-input" type="search" autoComplete="off" spellCheck={false} value={q} placeholder="123 Main St, San Antonio…"
        role="combobox" aria-expanded={!!hits?.length} aria-controls="ps-suggest" aria-autocomplete="list"
        onChange={(e) => { setQ(e.target.value); setShut(false); }} onBlur={() => setTimeout(() => setShut(true), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); enter(); }
          else if (e.key === 'ArrowDown' && hits?.length) { e.preventDefault(); setAt((i) => Math.min(hits.length - 1, i + 1)); }
          else if (e.key === 'ArrowUp' && hits?.length) { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
          else if (e.key === 'Escape') setShut(true);
        }} />
      {hits ? (
        <ul id="ps-suggest" className="ps-suggest" role="listbox" aria-label="Matching addresses">
          {hits.length ? hits.map((s, i) => (
            <li key={s.reapi_id} role="presentation">
              <button type="button" role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
                {s.address || s.title}<small>{[s.city, s.state, s.zip].filter(Boolean).join(', ')}</small>
              </button>
            </li>
          )) : <li style={{ padding: '8px 9px', fontSize: 12.5, color: 'var(--muted, #52525b)' }}>No address matches that yet. Keep typing the street and city.</li>}
        </ul>
      ) : null}
    </div>
  );
}

// ---- before a search: pick where to look -------------------------------------------------

function StartPanel({ onCounty, onFilters }: { onCounty: (county: string, state: string) => void; onFilters: () => void }) {
  const [county, setCounty] = useState('');
  const [state, setState] = useState('');
  const ok = county.trim().length > 1 && /^[A-Za-z]{2}$/.test(state.trim());
  return (
    <div className="ps-state">
      <h2>Pick where to look</h2>
      <p>Draw a shape or a circle on the map with the tools on its right edge, or search a whole county here.</p>
      <form className="ps-county" onSubmit={(e) => { e.preventDefault(); if (ok) onCounty(county.trim(), state.trim().toUpperCase()); }}>
        <div>
          <label className="ps-label" htmlFor="ps-start-county">County</label>
          <input id="ps-start-county" name="county" className="ps-input" value={county} onChange={(e) => setCounty(e.target.value)} autoComplete="off" placeholder="Bexar…" />
        </div>
        <div>
          <label className="ps-label" htmlFor="ps-start-state">State</label>
          <input id="ps-start-state" name="state" className="ps-input" value={state} onChange={(e) => setState(e.target.value.slice(0, 2))} autoComplete="off" maxLength={2} placeholder="TX" style={{ textTransform: 'uppercase' }} />
        </div>
        <Button kind="primary" type="submit" disabled={!ok}>Count this county</Button>
      </form>
      <Button kind="ghost" size={28} onClick={onFilters}>Search by city or ZIP instead</Button>
    </div>
  );
}

// ---- my lists ----------------------------------------------------------------------------

/** The lists this screen has filled: each is a tag on People records it made. */
function MyLists({ workspaceId, demo, onClose, onPeople }: { workspaceId: number | null; demo: boolean; onClose: () => void; onPeople: () => void }) {
  const [lists, setLists] = useState<{ tag: string; count: number }[] | null | 'failed'>(demo || !workspaceId ? [] : null);
  useEffect(() => {
    if (demo || !workspaceId) return;
    let live = true;
    void loadMyLists(workspaceId).then((l) => { if (live) setLists(l ?? 'failed'); });
    return () => { live = false; };
  }, [demo, workspaceId]);
  return (
    <CenteredDialog title="My lists" onClose={onClose} width={440} z={90}>
      <div className="ps-dialog ps-screen">
        {lists === null ? <p className="ps-hint" role="status" style={{ margin: 0 }}>Loading your lists…</p>
          : lists === 'failed' ? <p className="ps-note" role="alert">Your lists did not load. Close this and open it again.</p>
          : !lists.length ? <p className="ps-hint" style={{ margin: 0 }}>No lists yet. Select properties, open Actions and choose Add to a list. The list is a tag on those People records.</p>
          : (
            <ul className="ps-mylists">
              {lists.map((l) => <li key={l.tag}><span>{l.tag}</span><b>{plural(l.count, 'record')}</b></li>)}
            </ul>
          )}
        <p className="ps-hint" style={{ margin: 0 }}>Each list is a tag in People. Filter People by the tag to work it, text it or dial it.</p>
        <div className="ps-dialog-foot">
          <Button type="button" onClick={onClose}>Close</Button>
          <Button kind="primary" type="button" onClick={onPeople}>Open People</Button>
        </div>
      </div>
    </CenteredDialog>
  );
}
