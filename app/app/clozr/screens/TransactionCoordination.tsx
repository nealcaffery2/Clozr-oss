// Generated from the Claude Design prototype "CLOZR CRM.dc.html".
// Inline styles are carried over verbatim; hover/focus styles live in clozr.css.
'use client';

import { textTone } from '@/lib/text-tone';
import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ds/Button';
import { Badge, type BadgeTone } from '@/components/ds/Text';
import {
  ActiveChips, BarInput, BarSelect, ChipRow, CommandBar, FilterGroup, FilterPanel, FiltersButton, SegCounts, SortHeader, ToggleChip,
  type ActiveChip, type SortDir,
} from '@/components/ds/FilterBar';
import './transaction-coordination.css';
import { BackLink } from '@/components/ds/BackLink';
import { ScreenHeader } from '@/components/ds/Screen';
import { SectionLabel } from '@/components/ds/Text';
import type { ClozrView } from '@/app/clozr/view';
import { DealTeam } from '@/components/DealTeam';
import { DealFiles } from '@/components/DealFiles';
import { LaneHeard } from '@/components/LaneHeard';
import { Mark } from '@/components/ds/mark';
import { ScheduleC } from '@/components/ScheduleC';
import { isTypingTarget } from '@/lib/people-keys';
import { useComposerText } from '@/app/clozr/composerStore';
import { DealSmartSummary } from '@/app/components/record/DealSmartSummary';
import { demoDealMemory } from '@/lib/deal-memory';
import { Camera, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Plus } from '@/lib/icons';

const arrowBtn = (on: boolean): React.CSSProperties => ({
  width: '32px', height: '32px', borderRadius: '8px', border: '1px solid var(--c-btn-line)',
  background: on ? 'var(--c-btn-bg)' : 'var(--canvas, #fafafa)', color: on ? 'var(--ink, #18181b)' : 'var(--line, #d4d4d8)',
  cursor: on ? 'pointer' : 'default', display: 'grid', placeItems: 'center', padding: 0, flex: 'none',
});


/** Levels arrive in capitals ("CRITICAL", "yellow"); they read in sentence case (DESIGN.md §1). */
const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);

// The closing checklist's filters. Everything is derived from what an item
// carries (name, party, date text, done, blocker level); nothing new is stored.
type TcItem = ClozrView['tcItems'][number];
type Seg = 'all' | 'open' | 'done';
type SortKey = 'item' | 'party' | 'due' | 'status';
type Flag = 'critical' | 'warning';
type Dated = 'any' | 'dated' | 'none';
const isOverdue = (it: TcItem) => !it.done && /overdue/i.test(it.date);
const isBlocking = (it: TcItem) => !it.done && !!it.blocker;
const noDate = (it: TcItem) => !it.date || /^(n\/a|none|clear|—|-)/i.test(it.date.trim());
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// ponytail: the date text has no year ("Sept 22", "D7"), so a file running Dec into Jan sorts Jan first; sort on an ISO date once items carry one.
function dueKey(it: TcItem, i: number) {
  if (/overdue/i.test(it.date)) return -1;
  const m = /([a-z]{3})[a-z]*\.?\s+(\d{1,2})\b/i.exec(it.date);
  if (m && MONTHS.includes(m[1].toLowerCase())) return 1000 + MONTHS.indexOf(m[1].toLowerCase()) * 32 + Number(m[2]);
  const d = /^D(\d+)/.exec(it.date.trim());
  if (d) return 1000 + Number(d[1]);
  return 100000 + i;
}
function statusOf(it: TcItem): { label: string; tone: BadgeTone; rank: number } {
  if (it.done) return { label: 'Done', tone: 'ok', rank: 4 };
  if (isOverdue(it)) return { label: 'Overdue', tone: 'danger', rank: 0 };
  if (it.blocker === 'critical') return { label: 'Critical', tone: 'danger', rank: 1 };
  if (it.blocker === 'warning') return { label: 'Warning', tone: 'warn', rank: 2 };
  return { label: 'Open', tone: 'neutral', rank: 3 };
}
export function TransactionCoordination({ V }: { V: ClozrView }) {
  // The note line's contents (composerStore): a keystroke used to rebuild the whole view model.
  const composerText = useComposerText();
  const [orderReq, setOrderReq] = useState(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
      if (!horizontal && !vertical) return;
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      if (isTypingTarget(e.target as HTMLElement)) return;
      if (document.querySelector('[role="dialog"], [role="menu"], [aria-modal="true"]')) return;
      e.preventDefault();
      if (horizontal) V.stepTc('deal', e.key === 'ArrowRight' ? 1 : -1);
      else V.stepTc('stage', e.key === 'ArrowDown' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [V]);

  const nav = V.tcNav;
  // /demo: the sample summary, with the TC's question (double close or assignment, $7,500 or $5,000) in it.
  const [demoTc] = useState(() => demoDealMemory({ dealId: 0, address: V.TP.addr }));
  const place = nav ? `${nav.index + 1} of ${nav.count} · ${nav.stage}` : V.TP.addr;

  const [q, setQ] = useState('');
  const [party, setParty] = useState('all');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [blockingOnly, setBlockingOnly] = useState(false);
  const [flags, setFlags] = useState<Flag[]>([]);
  const [dated, setDated] = useState<Dated>('any');
  const [seg, setSeg] = useState<Seg>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir } | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  // Stepping to another file (arrows or V.stepTc) starts its checklist unfiltered, so a party from the last file never empties this one.
  const fileKey = V.tcFile?.dealId ?? V.TP.addr;
  const [seenFile, setSeenFile] = useState(fileKey);
  if (seenFile !== fileKey) {
    setSeenFile(fileKey);
    setQ(''); setParty('all'); setOverdueOnly(false); setBlockingOnly(false); setFlags([]); setDated('any'); setSeg('all'); setSort(null);
  }

  const items = (V.tcItems || []).map((it, i) => ({ it, i }));
  type Row = (typeof items)[number];
  const parties = [...new Set(items.map((r) => r.it.owner).filter(Boolean))];
  const term = q.trim().toLowerCase();
  const base = items.filter(({ it }) =>
    (!term || `${it.k} ${it.owner} ${it.date}`.toLowerCase().includes(term))
    && (party === 'all' || it.owner === party)
    && (!overdueOnly || isOverdue(it))
    && (!blockingOnly || isBlocking(it))
    && (!flags.length || flags.includes(it.blocker as Flag))
    && (dated === 'any' || (dated === 'none') === noDate(it)));
  const openN = base.filter((r) => !r.it.done).length;
  const shownRaw = base.filter((r) => seg === 'all' || (seg === 'done') === r.it.done);
  const cmp: Record<SortKey, (a: Row, b: Row) => number> = {
    item: (a, b) => a.it.k.localeCompare(b.it.k),
    party: (a, b) => a.it.owner.localeCompare(b.it.owner),
    due: (a, b) => dueKey(a.it, a.i) - dueKey(b.it, b.i),
    status: (a, b) => statusOf(a.it).rank - statusOf(b.it).rank,
  };
  const shown = sort ? [...shownRaw].sort((a, b) => (cmp[sort.key](a, b) || a.i - b.i) * (sort.dir === 'ascending' ? 1 : -1)) : shownRaw;
  const sortBy = (key: SortKey) => setSort((s) => (s?.key !== key ? { key, dir: 'ascending' } : s.dir === 'ascending' ? { key, dir: 'descending' } : null));
  const dirOf = (key: SortKey) => (sort?.key === key ? sort.dir : null);
  const toggleFlag = (f: Flag) => setFlags((fs) => (fs.includes(f) ? fs.filter((x) => x !== f) : [...fs, f]));
  const panelCount = flags.length + (dated !== 'any' ? 1 : 0);
  const clearAll = () => { setQ(''); setParty('all'); setOverdueOnly(false); setBlockingOnly(false); setFlags([]); setDated('any'); };
  const active: ActiveChip[] = [
    ...(term ? [{ key: 'q', label: `Find: ${q.trim()}`, name: 'the find', onRemove: () => setQ('') }] : []),
    ...(party !== 'all' ? [{ key: 'party', label: party, name: `party ${party}`, onRemove: () => setParty('all') }] : []),
    ...(overdueOnly ? [{ key: 'overdue', label: 'Overdue', name: 'Overdue', onRemove: () => setOverdueOnly(false) }] : []),
    ...(blockingOnly ? [{ key: 'blocking', label: 'Blocking', name: 'Blocking', onRemove: () => setBlockingOnly(false) }] : []),
    ...flags.map((f) => ({ key: 'flag-' + f, label: sentence(f), name: `${f} flag`, onRemove: () => toggleFlag(f) })),
    ...(dated !== 'any' ? [{ key: 'dated', label: dated === 'dated' ? 'Has a date' : 'No date needed', name: 'the date filter', onRemove: () => setDated('any') }] : []),
  ];
  // Steps number in the order they show, so a file without a transaction does not skip a number.
  let step = 0;
  const next = () => ++step;
  const isMobile = !!V.isMobile;

  const bar = (
    <div style={{ display: 'grid', gap: '8px', minWidth: 0 }}>
      <CommandBar label="Filter the closing checklist">
        <BarInput label="Find a checklist item or party" value={q} onChange={setQ} placeholder="Find a checklist item, party or date…" />
        {parties.length > 1 ? (
          <BarSelect label="Party" value={party} onChange={setParty}
            options={[{ value: 'all', label: 'All' }, ...parties.map((p) => ({ value: p, label: p }))]} />
        ) : null}
        <FiltersButton open={panelOpen} count={panelCount} controls="tc-filters" onToggle={() => setPanelOpen((o) => !o)} />
        <Button kind="primary" onClick={V.laneTc} icon={<Mark label="Lane" size={14} />}>Ask Lane</Button>
      </CommandBar>
      <FilterPanel id="tc-filters" open={panelOpen} onDone={() => setPanelOpen(false)} onReset={panelCount ? () => { setFlags([]); setDated('any'); } : undefined}>
        <FilterGroup label="Flag">
          <ToggleChip on={flags.includes('critical')} onClick={() => toggleFlag('critical')} count={items.filter((r) => r.it.blocker === 'critical').length}>Critical</ToggleChip>
          <ToggleChip on={flags.includes('warning')} onClick={() => toggleFlag('warning')} count={items.filter((r) => r.it.blocker === 'warning').length}>Warning</ToggleChip>
        </FilterGroup>
        <FilterGroup label="Date">
          <ToggleChip on={dated === 'dated'} onClick={() => setDated((d) => (d === 'dated' ? 'any' : 'dated'))} count={items.filter((r) => !noDate(r.it)).length}>Has a date</ToggleChip>
          <ToggleChip on={dated === 'none'} onClick={() => setDated((d) => (d === 'none' ? 'any' : 'none'))} count={items.filter((r) => noDate(r.it)).length}>No date needed</ToggleChip>
        </FilterGroup>
      </FilterPanel>
      <ChipRow label="Quick filters">
        <ToggleChip on={overdueOnly} onClick={() => setOverdueOnly((o) => !o)} count={items.filter((r) => isOverdue(r.it)).length}>Overdue</ToggleChip>
        <ToggleChip on={blockingOnly} onClick={() => setBlockingOnly((o) => !o)} count={items.filter((r) => isBlocking(r.it)).length}>Blocking</ToggleChip>
        <ActiveChips chips={active} onClear={clearAll} />
      </ChipRow>
    </div>
  );
  return (
    <section data-screen-label="Transaction coordination" style={{flex: "1", minWidth: "0", display: "flex", flexDirection: "column"}}>
      {/* The address is the title, once; the old breadcrumb and the hero both repeated it. */}
      <ScreenHeader before={<span data-testid="tc-back" style={{flex: "none"}}><BackLink to={V.tcBackLink} /></span>} title={V.TP.addr} meta="Transaction coordination" actions={<>
          <div role="group" aria-label="Move between deals" style={{display: "inline-flex", alignItems: "center", gap: "4px"}}>
            <button type="button" data-testid="tc-prev-stage" aria-label="Previous stage" disabled={!nav?.canPrevStage} onClick={() => V.stepTc('stage', -1)} style={arrowBtn(!!nav?.canPrevStage)}>
              <ChevronUp aria-hidden size={14} />
            </button>
            <button type="button" data-testid="tc-prev-deal" aria-label="Previous deal in this stage" disabled={!nav?.canPrevDeal} onClick={() => V.stepTc('deal', -1)} style={arrowBtn(!!nav?.canPrevDeal)}>
              <ChevronLeft aria-hidden size={14} />
            </button>
            <span data-testid="tc-place" style={{fontSize: "12px", color: "var(--muted, #52525b)", fontVariantNumeric: "tabular-nums", padding: "0 6px", whiteSpace: "nowrap"}}>{place}</span>
            <button type="button" data-testid="tc-next-deal" aria-label="Next deal in this stage" disabled={!nav?.canNextDeal} onClick={() => V.stepTc('deal', 1)} style={arrowBtn(!!nav?.canNextDeal)}>
              <ChevronRight aria-hidden size={14} />
            </button>
            <button type="button" data-testid="tc-next-stage" aria-label="Next stage" disabled={!nav?.canNextStage} onClick={() => V.stepTc('stage', 1)} style={arrowBtn(!!nav?.canNextStage)}>
              <ChevronDown aria-hidden size={14} />
            </button>
          </div>
          {V.tcFile?.dealId && V.tcFile.canWrite ? (
          <Button size={28} data-testid="header-order-photos" onClick={() => setOrderReq((n) => n + 1)} icon={<Camera aria-hidden size={14} />}
            title="Order iVueit photos of this house. A local Vuer shoots it and the photos land under Files & photos.">
            Order Photos
          </Button>
        ) : null}
      </>} />
      <div style={{background: "var(--surface, #fff)", borderBottom: "1px solid var(--divider, #e4e4e7)", padding: "12px var(--gutter) 14px"}}>
        <div style={{display: "flex", alignItems: "center", gap: "18px", flexWrap: "wrap"}}>
          <div style={{position: "relative", width: "64px", height: "64px", borderRadius: "50%", background: V.tcRing, display: "grid", placeItems: "center", flex: "none"}}>
            <div style={{width: "52px", height: "52px", borderRadius: "50%", background: "var(--surface, #fff)", display: "grid", placeItems: "center", fontSize: "13px", fontWeight: "700"}}>
              {V.tcPct}
            </div>
          </div>
          <div style={{minWidth: "0"}}>
            <div style={{fontSize: "12.5px", color: "var(--muted, #52525b)"}}>
              {V.TP.cityLine} · seller{' '}
              <button onClick={V.TP.open} style={{background: "none", border: "0", padding: "0", color: "var(--tx-mint, #0a8560)", cursor: "pointer", fontSize: "12.5px"}}>
                {V.TP.seller}
              </button>
              {' '}· buyer {V.TP.buyer} · title {V.TP.title}
            </div>
            <div style={{fontSize: "12.5px", color: "var(--muted, #52525b)", marginTop: "4px"}}>
              {V.tcDoneCount} of {V.tcTotal} items complete
            </div>
          </div>
          <div style={{flex: "1"}}></div>
          <div style={{display: "flex", gap: V.isMobile ? "16px" : "24px", flexWrap: "wrap", minWidth: V.isMobile ? "100%" : "0"}}>
            <div>
              <SectionLabel>Closing</SectionLabel>
              <div style={FIGURE}>
                {V.TP.close}
              </div>
            </div>
            <div>
              <SectionLabel>Countdown</SectionLabel>
              <div style={{...FIGURE, color: "var(--tx-amber, #b45309)"}}>
                {V.TP.daysLeft}
              </div>
            </div>
            <div>
              <SectionLabel>A to B</SectionLabel>
              <div style={FIGURE}>
                {V.TP.contract}
              </div>
            </div>
            <div>
              <SectionLabel>B to C</SectionLabel>
              <div style={FIGURE}>
                {V.TP.buyerPrice}
              </div>
            </div>
            <div>
              <SectionLabel>Assignment fee</SectionLabel>
              <div style={{...FIGURE, color: "var(--tx-green, #15803d)"}}>
                {V.TP.assignment}
              </div>
            </div>
          </div>
        </div>
      </div>
      {isMobile ? null : <div style={{ padding: '10px var(--gutter)', borderBottom: '1px solid var(--divider, #e4e4e7)', background: 'var(--page, #f2f4f8)' }}>{bar}</div>}
      {/* On a desk the right edge keeps clear of the help dock's column (DESIGN.md §4), so the checklist's dates never sit under it. */}
      <div style={{flex: "1", minHeight: "0", overflow: "auto", padding: isMobile ? "12px var(--gutter) 40px" : "16px calc(var(--gutter) + 64px) 40px var(--gutter)"}}>
        {isMobile ? <div style={{ marginBottom: '14px' }}>{bar}</div> : null}
        {/* The file A to Z, the order a transaction runs in: what stands in the way,
            today's moves, the contract-to-close checklist, who is on it and what
            they owe, then the documents and everything said on the deal. */}
        {/* The deal's Smart Summary: what the contracts, the deal sheet and the mail disagree on, before the checklist. */}
        {V.tcFile?.dealId ? (
          <DealSmartSummary key={V.tcFile.dealId} workspaceId={V.tcFile.workspaceId} dealId={V.tcFile.dealId} />
        ) : !V.isLiveData ? (
          <DealSmartSummary key="demo" workspaceId={null} dealId={null} demo={demoTc} />
        ) : null}
        <TcStep n={next()} title="Where it stands" note="Anything blocking the close comes first.">
        <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "10px"}}>
          {(V.tcBlockers || []).map((b, b__i) => (
            <React.Fragment key={b__i}>
            <div style={{display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: "12px", alignItems: "start", padding: "12px 14px", borderRadius: "10px", background: b.bg, minWidth: 0, overflowWrap: "anywhere"}}>
              <span style={{display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px", fontWeight: "600", color: textTone(b.color), marginTop: "2px"}}>
                <Mark label={b.level} />
                {sentence(b.level)}
              </span>
              <span>
                <span style={{display: "block", fontWeight: "600", fontSize: "13px", color: "var(--ink, #18181b)"}}>
                  {b.text}
                </span>
                <span style={{display: "block", fontSize: "12.5px", color: "var(--muted, #52525b)", marginTop: "2px"}}>
                  {b.who}
                </span>
              </span>
            </div>
            </React.Fragment>
          ))}
        </div>
          {(V.tcBlockers || []).length ? null : <div style={{fontSize: "12.5px", color: "var(--meta, #71717a)"}}>Nothing is blocking this file.</div>}
        </TcStep>
        {V.tcFile?.txId || V.tcDrive ? (
        <TcStep n={next()} title="Today" note="What Lane heard and needs a yes on, what is due and what slipped.">
        {V.tcFile?.txId ? (
          <LaneHeard transactionId={V.tcFile.txId} workspaceId={V.tcFile.workspaceId} me={V.tcFile.me} canWrite={V.tcFile.canWrite}
            onChanged={V.reloadCrm} onToast={V.showToast} />
        ) : null}
        {(V.tcDrive) ? (
          <div style={{background: "var(--surface, #fff)", border: "1px solid var(--divider, #e4e4e7)", borderRadius: "12px", padding: "14px 16px", marginBottom: "14px"}}>
            <div style={{display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap"}}>
              <span aria-hidden style={{display: "inline-flex", color: "var(--c-lane)"}}><Mark label="Lane" size={14} /></span>
              <span className="t-title">Lane today</span>
              <span style={{fontSize: "11px", fontWeight: "600", padding: "3px 8px", borderRadius: "6px", color: textTone(V.tcDrive.color), background: V.tcDrive.bg}}>
                {sentence(V.tcDrive.statusLabel)}
              </span>
              <span style={{fontSize: "12.5px", color: "var(--muted, #52525b)"}}>
                {V.tcDrive.track} · <b style={{color: "var(--ink, #18181b)"}}>{V.tcDrive.dayMarker}</b>
                {V.tcDrive.daysToClose !== null ? ` · closes in ${V.tcDrive.daysToClose} day${V.tcDrive.daysToClose === 1 ? '' : 's'}` : ' · no close date on the file'}
                {' · next: '}{V.tcDrive.nextLabel}
              </span>
              <div style={{flex: "1"}}></div>
              <button className="dc2" onClick={V.tcDrive.askSweep} style={{height: "28px", padding: "0 10px", borderRadius: "7px", border: "1px solid var(--c-btn-line)", background: "var(--c-btn-bg)", fontSize: "12px", cursor: "pointer", color: "var(--ink, #18181b)"}}>
                Morning Sweep
              </button>
              <button className="dc2" onClick={V.tcDrive.askPost} style={{height: "28px", padding: "0 10px", borderRadius: "7px", border: "1px solid var(--c-btn-line)", background: "var(--c-btn-bg)", fontSize: "12px", cursor: "pointer", color: "var(--ink, #18181b)"}}>
                Status Post
              </button>
            </div>
            {(V.tcDrive.hasTriggers) ? (
              <div style={{display: "grid", gap: "6px", marginTop: "12px"}}>
                {(V.tcDrive.triggers || []).map((t, t__i) => (
                  <div key={t__i} style={{display: "grid", gridTemplateColumns: "auto 1fr", gap: "10px", alignItems: "start", padding: "9px 12px", borderRadius: "9px", background: t.bg}}>
                    <span style={{display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11.5px", fontWeight: "600", color: textTone(t.color), marginTop: "2px"}}>
                      <Mark label={t.level} />
                      {sentence(t.level)}
                    </span>
                    <span>
                      <span style={{display: "block", fontWeight: "600", fontSize: "13px", color: "var(--ink, #18181b)"}}>{t.signal}</span>
                      <span style={{display: "block", fontSize: "12.5px", color: "var(--muted, #52525b)", marginTop: "2px"}}>{t.action}{t.escalate ? ` Escalate: ${t.escalate}.` : ''}</span>
                      <span style={{display: "block", fontSize: "11.5px", color: "var(--meta, #71717a)", marginTop: "3px"}}>{t.ref}</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            <div style={{display: "grid", gridTemplateColumns: V.isMobile ? "1fr" : "repeat(3, minmax(0,1fr))", gap: "14px", marginTop: "12px"}}>
              <div>
                <div style={{fontSize: "11.5px", color: "var(--meta, #71717a)", fontWeight: "600"}}>Past its day</div>
                {(V.tcDrive.hasOverdue) ? (V.tcDrive.overdue || []).map((t, t__i) => (
                  <div key={t__i} style={{fontSize: "12.5px", marginTop: "6px", display: "flex", gap: "8px"}}>
                    <span style={{color: t.critical ? "var(--tx-orange, #c2410c)" : "var(--meta, #71717a)", fontWeight: "600", flex: "none", width: "44px"}}>{t.day}</span>
                    <span style={{color: "var(--ink, #18181b)"}}>{t.task} <span style={{color: "var(--meta, #71717a)"}}>· {t.owner}</span></span>
                  </div>
                )) : <div style={{fontSize: "12.5px", color: "var(--meta, #71717a)", marginTop: "6px"}}>Nothing slipped.</div>}
              </div>
              <div>
                <div style={{fontSize: "11.5px", color: "var(--meta, #71717a)", fontWeight: "600"}}>Due today</div>
                {(V.tcDrive.hasDueToday) ? (V.tcDrive.dueToday || []).map((t, t__i) => (
                  <div key={t__i} style={{fontSize: "12.5px", marginTop: "6px", display: "flex", gap: "8px"}}>
                    <span style={{color: t.critical ? "var(--tx-orange, #c2410c)" : "var(--meta, #71717a)", fontWeight: "600", flex: "none", width: "44px"}}>{t.day}</span>
                    <span style={{color: "var(--ink, #18181b)"}}>{t.task} <span style={{color: "var(--meta, #71717a)"}}>· {t.owner}</span></span>
                  </div>
                )) : <div style={{fontSize: "12.5px", color: "var(--meta, #71717a)", marginTop: "6px"}}>Cadence only.</div>}
              </div>
              <div>
                <div style={{fontSize: "11.5px", color: "var(--meta, #71717a)", fontWeight: "600"}}>Clocks running</div>
                {(V.tcDrive.hasSlas) ? (V.tcDrive.slas || []).map((s, s__i) => (
                  <div key={s__i} style={{fontSize: "12.5px", marginTop: "6px"}}>
                    <span style={{fontWeight: "600", color: "var(--ink, #18181b)"}}>{s.item}</span>
                    <span style={{display: "block", fontSize: "11.5px", color: "var(--meta, #71717a)"}}>{s.clock}</span>
                  </div>
                )) : <div style={{fontSize: "12.5px", color: "var(--meta, #71717a)", marginTop: "6px"}}>No vendor clock open.</div>}
              </div>
            </div>
          </div>
        ) : null}
        </TcStep>
        ) : null}
        <TcStep n={next()} title="Contract to close" note="The checklist, top to bottom. Click an item to tick it off.">
          <div style={{background: "var(--surface, #fff)", border: "1px solid var(--divider, #e4e4e7)", borderRadius: "12px", overflow: "hidden"}}>
            <div style={{display: "flex", alignItems: "center", gap: "8px 12px", flexWrap: "wrap", padding: "10px 16px", borderBottom: "1px solid var(--divider-2, #f0f0f1)"}}>
              <span style={{fontWeight: "600", fontSize: "13.5px"}}>Closing checklist</span>
              <span role="status" style={{fontSize: "12px", color: "var(--muted, #52525b)", fontVariantNumeric: "tabular-nums"}}>
                {shown.length === items.length ? '' : `${shown.length} of `}{items.length} {items.length === 1 ? 'item' : 'items'}
              </span>
              <div style={{flex: "1"}}></div>
              {items.length ? (
                <SegCounts label="Status" value={seg} onChange={setSeg} items={[
                  { key: 'all', label: 'All', count: base.length },
                  { key: 'open', label: 'Open', count: openN },
                  { key: 'done', label: 'Done', count: base.length - openN },
                ]} />
              ) : null}
            </div>
            {items.length ? (
              <table className="tc-cl">
                <thead>
                  <tr>
                    <SortHeader label="Item" dir={dirOf('item')} onSort={() => sortBy('item')} />
                    {isMobile ? null : <SortHeader label="Party" dir={dirOf('party')} onSort={() => sortBy('party')} style={{ width: '22%' }} />}
                    <SortHeader label="Due" dir={dirOf('due')} onSort={() => sortBy('due')} style={{ width: isMobile ? '36%' : '18%' }} />
                    {isMobile ? null : <SortHeader label="Status" dir={dirOf('status')} onSort={() => sortBy('status')} style={{ width: '112px' }} />}
                  </tr>
                </thead>
                <tbody>
                  {shown.map(({ it, i }) => {
                    const st = statusOf(it);
                    // The whole row ticks the item, as before; the checkbox button is the keyboard path (its click bubbles to the row).
                    return (
                      <tr key={i} className="dc4" onClick={it.toggle}>
                        <td>
                          <button type="button" role="checkbox" aria-checked={it.done} className="tc-cl__tick">
                            <span className="tc-cl__box" style={{background: it.bg, border: `1.5px solid ${it.border}`}}>
                              <Check aria-hidden size={11} color="var(--on-dark, #fff)" />
                            </span>
                            <span style={{minWidth: 0}}>
                              <span style={{display: "block", fontSize: "13px", fontWeight: "500", color: it.textColor, textDecoration: it.deco}}>{it.k}</span>
                              {isMobile ? <span style={{display: "block", fontSize: "11.5px", color: "var(--meta, #71717a)"}}>{it.owner}</span> : null}
                            </span>
                          </button>
                        </td>
                        {isMobile ? null : <td className="tc-cl__meta">{it.owner}</td>}
                        <td className="tc-cl__meta">
                          <span style={{display: "inline-flex", alignItems: "center", gap: "6px"}}>
                            <span style={{ color: it.blockerColor, display: 'inline-flex' }}><Mark label="due" /></span>
                            {it.date}
                          </span>
                        </td>
                        {isMobile ? null : <td><Badge tone={st.tone}>{st.label}</Badge></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : null}
            {items.length && !shown.length ? (
              <div style={{padding: "16px", fontSize: "12.5px", color: "var(--muted, #52525b)", display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap"}}>
                No checklist items match these filters.
                <button type="button" className="ds-fb-link" onClick={() => { clearAll(); setSeg('all'); }}>Show All Items</button>
              </div>
            ) : null}
            {items.length ? null : (
              <div style={{padding: "18px 16px", fontSize: "12.5px", color: "var(--meta, #71717a)"}}>
                No contract-to-close checklist on this file yet. Open the deal under contract and the checklist lands here.
              </div>
            )}
          </div>
        </TcStep>
        {V.tcFile?.txId ? (
          <TcStep n={next()} title="Title commitment" note="Schedule C, item by item: green cleared, yellow working, red blocking.">
            <ScheduleC txId={V.tcFile.txId} canWrite={V.tcFile.canWrite} readOnlyReason="Read-only seat" />
          </TcStep>
        ) : null}
        <div style={{display: "grid", gridTemplateColumns: V.isMobile ? "1fr" : "minmax(0,1fr) minmax(0,1fr)", gap: "14px", alignItems: "start"}}>
        <TcStep n={next()} title="People on the deal" note="Seller, buyer, title, agents and our team. Click a name to open their record.">
            <div style={{background: "var(--surface, #fff)", border: "1px solid var(--divider, #e4e4e7)", borderRadius: "12px", padding: "14px 16px"}}>
              {V.tcFile?.dealId ? (
                // Live: the deal team is the one list of who is on this deal, editable, with call / text / email.
                <DealTeam bare dealId={V.tcFile.dealId} onCall={V.callParty} onOpenSeller={(id) => V.openPerson('s' + id)} onOpenBuyer={(id) => V.openBuyerRecord('b' + id)} onOpenVendor={V.openVendorContact} onChanged={V.reloadCrm} />
              ) : (
                <>
                <div style={{fontSize: "11.5px", color: "var(--meta, #71717a)", fontWeight: "600"}}>
                  Parties
                </div>
                {(V.tcParties || []).map((p, p__i) => (
                  <div key={p__i} style={{display: "grid", gridTemplateColumns: "90px 1fr", gap: "10px", padding: "7px 0", borderBottom: "1px solid var(--divider-2, #f0f0f1)", fontSize: "12.5px"}}>
                    <span style={{color: "var(--meta, #71717a)"}}>{p.k}</span>
                    <span style={{fontWeight: "500"}}>{p.v}</span>
                  </div>
                ))}
                </>
              )}
            </div>
        </TcStep>
        <TcStep n={next()} title="Tasks" note="What is still owed on this file.">
            <div style={{background: "var(--surface, #fff)", border: "1px solid var(--divider, #e4e4e7)", borderRadius: "12px", padding: "12px 16px"}}>
              <div style={{display: "flex", alignItems: "center", justifyContent: "space-between"}}>
                <span style={{fontWeight: "600", fontSize: "14px"}}>Open tasks</span>
                <Button size={28} onClick={V.addTcTask} icon={<Plus aria-hidden size={13} />}>Add Task</Button>
              </div>
              {(V.tcTasks || []).map((t) => (
                <label key={t.id} style={{display: "grid", gridTemplateColumns: "16px 1fr auto", gap: "8px", padding: "8px 0", borderBottom: "1px solid var(--divider-2, #f0f0f1)", cursor: "pointer", alignItems: "start"}}>
                  <input type="checkbox" checked={!!t.done} onChange={t.toggle} style={{width: "14px", height: "14px", accentColor: "var(--tx-mint, #0a8560)", marginTop: "2px"}} />
                  <span style={{fontSize: "12.5px", fontWeight: "500", color: t.done ? "var(--meta, #71717a)" : "var(--ink, #18181b)", textDecoration: t.done ? "line-through" : "none"}}>{t.title}</span>
                  <span style={{fontSize: "11.5px", color: "var(--meta, #71717a)", whiteSpace: "nowrap"}}>{t.due}</span>
                </label>
              ))}
              {(V.tcTasks || []).length ? null : <div style={{fontSize: "12.5px", color: "var(--meta, #71717a)", padding: "8px 0"}}>No open tasks on this file.</div>}
            </div>
        </TcStep>
        </div>
        <TcStep n={next()} title="Documents" note="Contracts, addenda, title and closing papers.">
            {V.tcFile?.dealId ? (
              <div>
                <DealFiles
                  workspaceId={V.tcFile.workspaceId}
                  dealId={V.tcFile.dealId}
                  canWrite={V.tcFile.canWrite}
                  onToast={V.showToast}
                  onOpenPhotos={(title, urls, start) => V.openPhotoShow(title, urls, V.tcFile!.dealId, start)}
                  orderRequest={orderReq}
                />
              </div>
            ) : null}
        </TcStep>
        <TcStep n={next()} title="Transaction history" note="Calls, texts, email and notes on this deal, newest first.">
            <div style={{background: "var(--surface, #fff)", border: "1px solid var(--divider, #e4e4e7)", borderRadius: "12px", overflow: "hidden"}}>
              <div style={{padding: "12px 16px", borderBottom: "1px solid var(--divider-2, #f0f0f1)"}}>
                <div style={{fontWeight: "600", fontSize: "14px"}}>Transaction activity</div>
                {(V.tcFeedFilters || []).length ? (
                  <div style={{display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "8px"}}>
                    {V.tcFeedFilters.map((f) => (
                      <button key={f.label} onClick={f.go} style={{height: "24px", padding: "0 8px", borderRadius: "999px", border: `1px solid ${f.on ? "#0A8560" : "var(--divider, #e4e4e7)"}`, background: f.on ? "var(--mint-dim, #e7f8f1)" : "var(--surface, #fff)", color: f.on ? "var(--tx-mint, #0a8560)" : "var(--muted, #52525b)", fontSize: "11.5px", fontWeight: f.on ? "600" : "500", cursor: "pointer"}}>
                        {f.label} <span style={{color: "var(--meta, #71717a)"}}>{f.count}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              {(V.tcFeed || []).map((f, f__i) => (
                <React.Fragment key={f__i}>
                <div style={{display: "grid", gridTemplateColumns: "28px 1fr", gap: "10px", padding: "10px 16px", borderBottom: "1px solid var(--divider-2, #f0f0f1)"}}>
                  <span style={{width: "28px", height: "28px", borderRadius: "7px", background: "var(--surface-2, #f4f4f5)", display: "grid", placeItems: "center", fontSize: "11px", fontWeight: "700", color: "var(--muted, #52525b)"}}>
                    {f.initials}
                  </span>
                  <span style={{minWidth: "0"}}>
                    <span style={{display: "flex", alignItems: "center", gap: "8px"}}>
                      <span style={{fontWeight: "600", fontSize: "12.5px"}}>
                        {f.who}
                      </span>
                      <span style={{fontSize: "11.5px", fontWeight: "600", color: textTone(f.roleColor)}}>
                        {f.role}
                      </span>
                      <span style={{flex: "1"}}></span>
                      <span style={{fontSize: "11px", color: "var(--meta, #71717a)", whiteSpace: "nowrap"}}>
                        {f.time}
                      </span>
                    </span>
                    <span style={{display: "block", fontSize: "12.5px", color: "var(--ink-2, #27272a)", marginTop: "2px", lineHeight: "1.45", whiteSpace: "pre-line", overflowWrap: "anywhere"}}>
                      {f.text}
                    </span>
                  </span>
                </div>
                </React.Fragment>
              ))}
              {V.tcFeed.length ? null : <div style={{padding: "14px 16px", fontSize: "12.5px", color: "var(--meta, #71717a)", borderBottom: "1px solid var(--divider-2, #f0f0f1)"}}>No transaction activity yet.</div>}
              <div style={{padding: "10px 16px", display: "flex", gap: "6px", alignItems: "flex-end"}}>
                <label style={{flex: "1", display: "flex", flexDirection: "column", gap: "4px", minWidth: 0}}>
                  <span style={{fontSize: "11.5px", fontWeight: 500, color: "var(--meta, #71717a)"}}>Note on this deal&rsquo;s file</span>
                  <input className="dc21" value={composerText} onChange={V.setBuyerMsg} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); V.sendTcMsg(); } }} style={{height: "32px", padding: "0 10px", border: "1px solid var(--divider, #e4e4e7)", borderRadius: "8px", fontSize: "12.5px", outline: "0", background: "var(--canvas, #fafafa)"}} />
                </label>
                <Button kind="solid" onClick={V.sendTcMsg}>Save Note</Button>
              </div>
            </div>
        </TcStep>
      </div>
    </section>
  );
}

/** One numbered step of the closing file. */
function TcStep({ n, title, note, children }: { n: number; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} style={{ marginBottom: '18px', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '4px 10px', margin: '0 0 8px 2px' }}>
        <span aria-hidden style={{ width: '22px', height: '22px', borderRadius: '999px', background: 'var(--page-deep, #e9edf3)', color: 'var(--ink-3, #3f3f46)', fontSize: '11.5px', fontWeight: 650, fontVariantNumeric: 'tabular-nums', display: 'inline-grid', placeItems: 'center', flex: 'none', alignSelf: 'center' }}>{n}</span>
        <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 650, letterSpacing: '-0.01em', color: 'var(--ink, #18181b)' }}>{title}</h2>
        {note ? <span style={{ fontSize: '12.5px', color: 'var(--muted, #52525b)' }}>{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** The deal's headline numbers: the figure role (DESIGN.md §3). */
const FIGURE: React.CSSProperties = { fontSize: 'var(--fs-figure)', fontWeight: 650, letterSpacing: '-0.02em', lineHeight: 1.15, marginTop: '3px', fontVariantNumeric: 'tabular-nums' };
