'use client';

// The deal page's blocks (desktop): the hero with
// the house and the toolbar, Key Numbers, Property Details beside Deal Info,
// the summary feed (Activity, Notes, Tasks, Files), and the right rail of
// Photos, Comps & Valuation and Files & Documents. SellerRecord.tsx lays
// them out; "View all" there swaps the summary feed for the full tabs and
// the composer.

import React, { useEffect, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { RepPicker } from '@/components/ds/RepPicker';
import { PropertyPhoto } from '@/components/PropertyPhoto';
import { CheckSquare, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink, MessageSquare, Pencil, Phone } from '@/lib/icons';
import { CopyButton } from '@/app/components/talkr/CopyPhone';
import { EditableName, factValue } from './PropertyCard';
import { MoreMenu, type MoreItem } from './MoreMenu';
import { ContractsBlock, FilesBlock } from './RecordBlocks';
import { SubmissionsPanel } from './SubmissionsPanel';
import { ActivityStream } from './ActivityStream';
import { Composer } from './Composer';
import { DialerTexts } from '@/app/components/talkr/DialerTexts';
import { AiAgentToggle } from '@/app/components/ai-agent/AiAgentToggle';
import { PortalListingAction } from './PortalListingAction';
import { dbId } from '@/lib/crm';

const has = (v: string | null | undefined) => !!v && !!v.trim() && v.trim() !== '—';

/** Every stage the record can move to, grouped the way the stage picker groups them. */
function stageGroups(V: ClozrView) {
  return V.stageSelect ? V.stageSelect.groups : [{ label: 'Stages', options: V.stageOptions.map((o) => o.label) }];
}

/** The stage as a select. `pill`: the hero's tinted chip; else Deal Info's boxed row with a dot. */
export function StageSelect({ V, pill, selectRef }: { V: ClozrView; pill?: boolean; selectRef?: React.Ref<HTMLSelectElement> }) {
  const move = (label: string) => V.stageOptions.find((o) => o.label === label)?.go();
  return (
    <span className={pill ? 'rec3-stage-pill' : 'rec3-box rec3-stage-box'} style={{ '--stage': V.P.stageColor } as React.CSSProperties}>
      {pill ? null : <span aria-hidden className="rec3-dot" />}
      <span className="rec3-select-text">{V.P.stage}</span>
      <ChevronDown size={pill ? 15 : 14} aria-hidden className="rec3-chev" />
      <select ref={selectRef} aria-label={`Stage: ${V.P.stage}. Move to a stage`} title={V.recordReadOnly || 'Move to a stage (S)'} value={V.P.stage}
        disabled={!!V.recordReadOnly} onChange={(e) => { if (e.target.value !== V.P.stage) move(e.target.value); }}>
        {stageGroups(V).some((g) => g.options.includes(V.P.stage)) ? null : <option value={V.P.stage}>{V.P.stage}</option>}
        {stageGroups(V).map((g) => (
          <optgroup key={g.label} label={g.label}>
            {g.options.map((o) => <option key={o} value={o}>{o}</option>)}
          </optgroup>
        ))}
      </select>
    </span>
  );
}

/** Photo, address, the house in one line, its source; the stage and the toolbar on the right. */
export function DealHero({ V, moreItems, onText, stageRef, filesOpen, onAddLink }: {
  V: ClozrView; moreItems: MoreItem[]; onText: () => void; stageRef?: React.Ref<HTMLSelectElement>;
  filesOpen: boolean; onAddLink: () => void;
}) {
  const f = (k: string) => factValue(V.propFacts, k);
  const beds = f('Beds'), baths = f('Baths');
  const facts = [
    V.P.cityLine.replace(/^[\s,]+|[\s,]+$/g, ''),
    beds !== '—' || baths !== '—' ? `${beds !== '—' ? beds : '?'} bed ${baths !== '—' ? baths : '?'} bath` : '',
    f('Sqft') !== '—' ? `${f('Sqft')} sqft` : '',
    f('Year') !== '—' ? `Built ${f('Year')}` : '',
    f('Type') !== '—' ? f('Type') : '',
  ].filter((x) => x && x !== ',');
  const photo = V.P.photos[0] || '';
  return (
    <div className="rec3-hero">
      <button type="button" className="rec3-thumb rec-press" onClick={() => (V.P.photos.length ? V.openPhotoShow(V.P.addr, V.P.photos, V.P.dealDbId) : V.P.lookups[0]?.go())}
        aria-label={V.P.photos.length ? `View photos of ${V.P.addr}` : `Open Street View of ${V.P.addr}`}>
        {V.ready ? <PropertyPhoto photo={photo} street={V.P.streetSafe || V.P.imgSafe} alt="" eager /> : null}
      </button>
      <div className="rec3-hero-text">
        <div className="rec3-hero-title">
          <h1 title={V.P.addr}>{V.P.addr}</h1>
          {V.canEditAddress ? (
            <button type="button" className="rec3-icon-btn rec-press" onClick={V.editAddress} aria-label={V.hasAddress ? 'Edit address' : 'Set address'} title={V.hasAddress ? 'Edit address' : 'Set address'}>
              <Pencil size={16} aria-hidden />
            </button>
          ) : null}
          {has(V.P.addr) ? <CopyButton value={V.P.merge.full_address || V.P.addr} label="Copy the full address" size={28} /> : null}
        </div>
        <div className="rec3-hero-facts">
          {facts.map((x, i) => <React.Fragment key={i}>{i ? <span aria-hidden className="rec3-sep">·</span> : null}<span>{x}</span></React.Fragment>)}
          {has(V.P.source) ? <span className="rec3-source">Source: {V.P.source}</span> : null}
        </div>
        {/* Who to reach, each one press to copy; and the partner's own portal on an institutional submission. */}
        <div className="rec3-hero-contact" data-testid="record-contact">
          <span className="rec3-contact-name"><EditableName as="span" V={V} style={{ font: 'inherit', letterSpacing: 'inherit' }} /></span>
          {has(V.P.phone) ? <span className="rec3-contact-chip"><button type="button" className="rec3-contact-link rec-press" onClick={V.callPerson} title="Call (C)">{V.P.phone}</button><CopyButton value={V.P.phone} label={`Copy ${V.P.phone}`} size={24} /></span> : null}
          {V.P.email.includes('@') ? <span className="rec3-contact-chip"><span className="rec3-contact-text" title={V.P.email}>{V.P.email}</span><CopyButton value={V.P.email} label={`Copy ${V.P.email}`} size={24} /></span> : null}
          <PortalListingAction portal={V.recordPortal} filesOpen={filesOpen} onAddLink={onAddLink} />
        </div>
      </div>
      <div className="rec3-actions" role="toolbar" aria-label={'Act on ' + V.P.addr}>
        <StageSelect V={V} pill selectRef={stageRef} />
        {V.can.dealSheet ? (
          <button type="button" data-testid="open-deal-sheet" className="rec3-btn rec-press" onClick={() => V.openDealSheet()} title="This deal's sheet">
            Deal sheet
          </button>
        ) : null}
        {V.comprLinked ? (
          <button type="button" data-testid="open-in-compr" className="rec3-btn rec-press" onClick={V.openCompr} title="The COMPR report in its own window">
            Open in COMPR <ExternalLink size={15} aria-hidden />
          </button>
        ) : (
          <button type="button" data-testid="run-compr" className="rec3-btn rec-press" onClick={V.runCompr} disabled={V.comprRunning} aria-busy={V.comprRunning || undefined}
            title="Underwrites this house in COMPR. ARV, rehab and MAO fill in.">
            {V.comprRunning ? 'Running COMPR…' : 'Run COMPR'} <ExternalLink size={15} aria-hidden />
          </button>
        )}
        <AiAgentToggle workspaceId={V.liveIds?.workspaceId} kind="seller" recordId={V.liveIds && V.P.id ? dbId(V.P.id) : null}
          recordName={V.P.name} canWrite={!!V.liveIds?.canWrite} />
        <button type="button" className="rec3-btn rec3-btn-call rec-press" onClick={V.callPerson} title="Call (C)">
          <Phone size={16} aria-hidden /> Call
        </button>
        <button type="button" className="rec3-btn rec-press" onClick={onText} title="Text (T)">
          <MessageSquare size={16} aria-hidden /> Text
        </button>
        <span className="rec3-more"><MoreMenu items={moreItems} /></span>
      </div>
    </div>
  );
}

function CardHead({ title, action }: { title: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rec3-card-head">
      <h2 className="rec3-title">{title}</h2>
      {action}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="rec3-row">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The house as label and value rows. Edit opens the Details tab, where every field edits in place. */
export function PropertyDetailsCard({ V, onEdit }: { V: ClozrView; onEdit: () => void }) {
  const f = (k: string) => factValue(V.propFacts, k);
  const addr = [V.P.addr, V.P.cityLine.replace(/^[\s,]+|[\s,]+$/g, '')].filter(has).join(', ');
  const plain = (v: string | null | undefined) => (has(v) ? v : '—');
  const copy = () => {
    void navigator.clipboard?.writeText(addr).then(() => V.showToast('Address copied'), () => V.showToast('Could not copy the address'));
  };
  return (
    <section aria-labelledby="rec3-prop-title" className="rec3-card" data-testid="property-details">
      <CardHead title={<span id="rec3-prop-title">Property Details</span>} action={<button type="button" className="rec3-link rec-press" aria-label="Edit property details" onClick={onEdit}>Edit</button>} />
      <dl className="rec3-list">
        <Row k="Address">
          <span className="rec3-addr">
            <span title={addr}>{addr || '—'}</span>
            {addr ? <button type="button" className="rec3-icon-btn rec3-icon-sm rec-press" onClick={copy} aria-label="Copy address" title="Copy address"><Copy size={14} aria-hidden /></button> : null}
          </span>
        </Row>
        <Row k="Beds / Baths">{f('Beds') === '—' && f('Baths') === '—' ? '—' : `${f('Beds')} / ${f('Baths')}`}</Row>
        <Row k="Square Feet"><span className="rec-money">{f('Sqft')}</span></Row>
        <Row k="Year Built"><span className="rec-money">{f('Year')}</span></Row>
        <Row k="Lot Size">{f('Lot')}</Row>
        <Row k="Property Type">{f('Type')}</Row>
        <Row k="APN"><span className="rec-money">{plain(V.P.apn)}</span></Row>
        <Row k="Occupancy">{plain(V.P.occupancy)}</Row>
        <Row k="Condition">{plain(V.P.condition)}</Row>
        <Row k="Motivation">{plain(V.P.motivation)}</Row>
      </dl>
    </section>
  );
}

/** "Submitted Oct 5, 2026" to "Sep 30, 2026 (5 days ago)". */
function submittedLine(recordDate: string | null | undefined) {
  if (!recordDate) return '—';
  const day = recordDate.replace(/^(Submitted|Added)\s+/, '');
  const t = Date.parse(day);
  if (!Number.isFinite(t)) return day;
  const days = Math.floor((Date.now() - t) / 86_400_000);
  return `${day} (${days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`})`;
}

/** Who the seller is, the stage, the deal type, who works it, when it came in and the next action. */
export function DealInfoCard({ V, onEdit }: { V: ClozrView; onEdit: () => void }) {
  return (
    <section aria-labelledby="rec3-deal-title" className="rec3-card" data-testid="deal-info">
      <CardHead title={<span id="rec3-deal-title">Deal Info</span>} action={<button type="button" className="rec3-link rec-press" aria-label="Edit deal info" onClick={onEdit}>Edit</button>} />
      <dl className="rec3-list rec3-info">
        <Row k="Seller"><span className="rec3-plain" title={V.P.name}><EditableName as="span" V={V} style={{ font: 'inherit', letterSpacing: 'inherit' }} /></span></Row>
        <Row k="Stage"><StageSelect V={V} /></Row>
        <Row k="Deal Type">
          {V.can.dealSheet ? (
            <button type="button" className="rec3-box rec-press" onClick={() => V.openDealSheet()} title="Set the deal type on the deal sheet">
              <span className="rec3-select-text">{V.P.dealType || 'Not set'}</span><ChevronDown size={14} aria-hidden className="rec3-chev" />
            </button>
          ) : <span className="rec3-plain">{V.P.dealType || 'Not set'}</span>}
        </Row>
        <Row k="Assigned To">
          <span className="rec3-picker">
            <RepPicker label="Assigned to" showLabel={false} team={V.team} roles={['acq']} value={V.P.assignedId || null} noneLabel="Unassigned"
              onChange={(id) => V.P.assignTo(id ?? '')} readOnlyReason={V.recordReadOnly} />
          </span>
        </Row>
        <Row k="Underwriter">
          <span className="rec3-picker">
            <RepPicker label="Underwriter" showLabel={false} team={V.team} roles={['underwriter']} value={V.P.underwriterId || null} noneLabel="Nobody"
              onChange={(id) => V.P.underwriterTo(id ?? '')} readOnlyReason={V.recordReadOnly} />
          </span>
        </Row>
        <Row k="Submitted"><span className="rec3-plain">{submittedLine(V.recordDate)}</span></Row>
        <Row k="Last Touch"><span className="rec3-plain">{has(V.lastTouch) ? V.lastTouch : '—'}</span></Row>
        <Row k="Next Action"><NextAction V={V} /></Row>
      </dl>
    </section>
  );
}

function NextAction({ V }: { V: ClozrView }) {
  const [menu, setMenu] = useState(false);
  const late = V.hasNextTask && V.nextTaskOverdue;
  if (!V.hasNextTask) {
    return (
      <div className="rec3-next" data-testid="next-action">
        <div className="rec3-next-title" style={{ color: 'var(--meta, #71717a)' }}>No task scheduled</div>
        <button type="button" className="rec3-btn rec-press" onClick={V.scheduleNext} style={{ marginTop: 10, height: 36 }}>Schedule next action</button>
      </div>
    );
  }
  return (
    <div className={'rec3-next' + (late ? ' rec3-next-late' : '')} data-testid="next-action">
      <div className="rec3-next-title">{V.nextTaskLabel}</div>
      <div className="rec3-next-meta">
        {late ? <span className="rec3-late">Overdue</span> : null}
        {late && V.nextTaskDue && !/overdue/i.test(V.nextTaskDue) ? ' · ' : null}
        {V.nextTaskDue && !/overdue/i.test(V.nextTaskDue) ? V.nextTaskDue : null}
        {V.nextTaskDue || late ? ' · ' : null}Assigned to {V.nextTaskAssignee}
      </div>
      {V.nextIsComprReport ? (
        <button type="button" className="rec3-btn rec-press" onClick={V.sendNextReport} style={{ marginTop: 10, width: '100%', height: 36 }}>Send report</button>
      ) : null}
      <div className="rec3-next-acts">
        <button type="button" className="rec3-ink rec-press" onClick={V.completeNext}>Mark Complete</button>
        <span style={{ position: 'relative', display: 'flex' }}>
          <button type="button" className="rec3-ink-alt rec-press" aria-label="More for this task" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
            <ChevronDown size={16} aria-hidden />
          </button>
          {menu ? (
            <>
              <div onClick={() => setMenu(false)} style={{ position: 'fixed', inset: 0, zIndex: 44 }} />
              <div role="menu" className="rec3-menu">
                <button type="button" role="menuitem" className="cz-menu-item" onClick={() => { setMenu(false); V.editNextTask(); }} title="Change the title, type, due time, owner or note; or delete it">Edit task</button>
                <button type="button" role="menuitem" className="cz-menu-item" onClick={() => { setMenu(false); V.rescheduleNext('tomorrow'); }}>Reschedule to tomorrow 9 AM</button>
                <button type="button" role="menuitem" className="cz-menu-item" onClick={() => { setMenu(false); V.scheduleNext(); }}>Schedule another task</button>
              </div>
            </>
          ) : null}
        </span>
      </div>
    </div>
  );
}


/** When a feed row happened, in full: "Oct 11, 2026, 1:02 AM". */

/** The centre card's tabs. Email, Activity and Notes are the record's own stream (filtered) with the composer under it. */
export type CenterTab = 'Email' | 'SMS' | 'Activity' | 'Notes' | 'Tasks' | 'Files' | 'Submissions' | 'Contracts';
const CENTER_TABS: CenterTab[] = ['Email', 'SMS', 'Activity', 'Notes', 'Tasks', 'Files', 'Submissions', 'Contracts'];
/** The stream filter (useClozr typeFilter reads personTab) and the composer channel for each stream tab. */
const STREAM: Partial<Record<CenterTab, { personTab: string; channel: 'Email' | 'Text' | 'Note' }>> = {
  Email: { personTab: 'Emails', channel: 'Email' },
  Activity: { personTab: 'Activity', channel: 'Text' },
  Notes: { personTab: 'Notes', channel: 'Note' },
};
/** The tab a record opens on: Email, unless another screen handed over texts, notes or a call. */
const centerOf = (personTab: string): CenterTab => (personTab === 'Texts' ? 'SMS' : personTab === 'Notes' ? 'Notes' : personTab === 'Calls' ? 'Activity' : 'Email');

/** Its children one beat after the card paints, so the record opens on the email box without waiting on a feed. */
function Later({ children }: { children: React.ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => { const t = setTimeout(() => setOn(true), 250); return () => clearTimeout(t); }, []);
  return on ? <>{children}</> : <p className="rec3-feed-empty" role="status">Loading…</p>;
}

/**
 * The centre of the deal page: Email (the record's emails with the email box,
 * the subject starting as the full address), SMS (the inbox's own thread and
 * composer for this number), Activity (the classic record's full timeline:
 * calls with recordings and insights, texts, emails, pins, notes, the
 * composer), Notes, Tasks, Files, Submissions (every form post that landed
 * on this person, with its answers) and Contracts. View all opens every tab
 * the classic record has.
 */
export function RecordCenter({ V, me, inputRef, onViewAll }: { V: ClozrView; me: string | null; inputRef: React.MutableRefObject<HTMLTextAreaElement | null>; onViewAll: () => void }) {
  const [tab, setTab] = useState<CenterTab>(() => centerOf(V.personTab));
  const sync = (t: CenterTab) => {
    const st = STREAM[t];
    if (!st) return;
    // The stream's filter reads personTab (useClozr typeFilter); Activity and Notes also set the composer's channel.
    if (V.personTab !== st.personTab) V.setPersonTab(st.personTab);
    if (t !== 'Email') V.composerTabs.find((c) => c.label === st.channel)?.go();
  };
  const pick = (t: CenterTab) => { setTab(t); sync(t); };
  // On open, the filter follows the tab the card starts on. Only the open tab is ever mounted: nothing else loads until it is clicked.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { sync(tab); }, []);
  const phone = V.P.phone && V.P.phone !== '—' ? V.P.phone : '';
  const stream = STREAM[tab];
  return (
    <section aria-label="Messages and activity" className="rec3-card rec3-feed">
      <div className="rec3-feed-head">
        <div role="tablist" aria-label="Record" className="rec3-tabs">
          {CENTER_TABS.map((t) => (
            <button key={t} type="button" role="tab" id={`rec3-tab-${t}`} aria-selected={tab === t} aria-controls="rec3-feed-panel" className="rec3-tab" onClick={() => pick(t)}>{t}</button>
          ))}
        </div>
        <button type="button" className="rec3-btn rec3-btn-sm rec-press" onClick={onViewAll} title="Every tab: calls, automations, history, details">
          All tabs <ExternalLink size={13} aria-hidden />
        </button>
      </div>
      <div role="tabpanel" id="rec3-feed-panel" aria-labelledby={`rec3-tab-${tab}`} className="rec3-center-body">
        {stream ? (
          <>
            {/* Email: the box first, so it is ready to write; Activity and Notes: the stream, the box under it. */}
            {tab === 'Email' ? <div className="rec2-composer"><Composer V={V} inputRef={inputRef} only="Email" /></div> : null}
            <div className="rec2-feed-scroll rec3-center-stream">
              <Later key={tab}><ActivityStream V={V} me={me} empty={tab === 'Email' ? 'No emails with them yet.' : tab === 'Notes' ? 'No notes yet.' : undefined} /></Later>
            </div>
            {tab !== 'Email' ? <div className="rec2-composer"><Composer V={V} inputRef={inputRef} /></div> : null}
          </>
        ) : tab === 'SMS' ? (
          phone ? (
            <div className="talkr-dialer rec3-center-sms"><DialerTexts V={V} phone={phone} fill textOnly /></div>
          ) : <p className="rec3-feed-empty">No phone number on this record to text.</p>
        ) : tab === 'Tasks' ? (
          <ul className="rec3-feed-list">
            {V.hasNextTask ? (
              <li className="rec3-feed-row">
                <span className="rec3-feed-icon" aria-hidden><CheckSquare size={16} /></span>
                <span className="rec3-feed-body"><span className="rec3-feed-title">{V.nextTaskLabel}</span><span className="rec3-feed-meta">{V.nextTaskDue} · {V.nextTaskAssignee}</span></span>
                <button type="button" className="rec3-link rec-press" onClick={V.editNextTask} aria-label={`Edit task: ${V.nextTaskLabel}`}>Edit</button>
              </li>
            ) : null}
            {V.personTasks.map((t, i) => (
              <li key={i} className="rec3-feed-row">
                <input type="checkbox" checked={t.done} onChange={t.toggle} aria-label={`Done: ${t.title}`} className="rec3-check" />
                <span className="rec3-feed-body"><span className="rec3-feed-title" style={t.done ? { textDecoration: 'line-through', color: 'var(--meta, #71717a)' } : undefined}>{t.title}</span>{t.due ? <span className="rec3-feed-meta">{t.due}</span> : null}</span>
                <button type="button" className="rec3-link rec-press" onClick={t.edit} aria-label={`Edit task: ${t.title}`}>Edit</button>
              </li>
            ))}
            {!V.hasNextTask && !V.personTasks.length ? <li className="rec3-feed-empty">No tasks on this record.</li> : null}
          </ul>
        ) : tab === 'Files' ? (
          <div style={{ padding: '4px 20px 20px' }}><FilesBlock V={V} hideTitle /></div>
        ) : tab === 'Submissions' ? (
          <SubmissionsPanel workspaceId={V.liveIds?.workspaceId ?? null} sellerId={V.liveIds?.sellerId ?? null}
            saved={[
              // What Details and the Submission tab draw as the form's answers and its notes (sellers.intake).
              ...(V.personFields || []).filter((f) => f.section === 'form' && has(f.v)).map((f) => ({ q: f.k, a: f.v })),
              ...(V.recordSubmission?.notes ? [{ q: 'Submission notes', a: V.recordSubmission.notes }] : []),
            ]} />
        ) : (
          <div style={{ padding: '4px 20px 20px' }}><ContractsBlock V={V} /></div>
        )}
      </div>
    </section>
  );
}

/** The cover photo and a strip of thumbnails, the last one counting the rest. */
export function PhotosCard({ V }: { V: ClozrView }) {
  const photos = V.P.photos;
  const show = (i: number) => V.openPhotoShow(V.P.addr, photos, V.P.dealDbId, i);
  const thumbs = photos.slice(1, 7);
  const extra = photos.length - 7;
  return (
    <section aria-labelledby="rec3-photos-title" className="rec3-card" data-testid="record-photos">
      <CardHead title={<span id="rec3-photos-title">Photos ({photos.length})</span>}
        action={photos.length ? <button type="button" className="rec3-link rec-press" onClick={() => show(0)}>View all</button> : <button type="button" className="rec3-link rec-press" onClick={V.openPhotos}>Add</button>} />
      <button type="button" className="rec3-cover rec-press" onClick={() => (photos.length ? show(0) : V.P.lookups[0]?.go())} aria-label={photos.length ? `View photos of ${V.P.addr}` : `Open Street View of ${V.P.addr}`}>
        {V.ready ? <PropertyPhoto photo={photos[0] || ''} street={V.P.streetSafe || V.P.imgSafe} alt={'Photo of ' + V.P.addr} eager /> : null}
      </button>
      {thumbs.length ? (
        <div className="rec3-thumbs">
          {thumbs.map((u, i) => {
            const last = i === thumbs.length - 1 && extra > 0;
            return (
              <button key={u + i} type="button" className="rec3-thumb-sm rec-press" onClick={() => show(i + 1)} aria-label={last ? `View ${extra + 1} more photos` : `View photo ${i + 2}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" loading="lazy" decoding="async" />
                {last ? <span className="rec3-thumb-more">+{extra + 1}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/** Three comps with their photos, then ARV, the average $/sqft and the rehab. */
export function CompsCard({ V }: { V: ClozrView }) {
  const o = V.offerCard;
  const used = (V.comps || []).filter((c) => c.included);
  const top = (used.length ? used : V.comps || []).slice(0, 3);
  const avgPpsf = used.length ? Math.round(used.reduce((n, c) => n + c.ppsf, 0) / used.length) : null;
  return (
    <section aria-labelledby="rec3-comps-title" className="rec3-card" data-testid="record-comps">
      <CardHead title={<span id="rec3-comps-title">Comps &amp; Valuation</span>}
        action={(
          <button type="button" className="rec3-link rec-press rec3-link-icon" onClick={V.comprLinked ? V.openCompr : V.runCompr} disabled={!V.comprLinked && V.comprRunning}>
            <ExternalLink size={15} aria-hidden /> {V.comprLinked ? 'Open in COMPR' : V.comprRunning ? 'Running COMPR…' : 'Run COMPR'}
          </button>
        )} />
      {top.length ? (
        <div className="rec3-comps">
          {top.map((c) => (
            <div key={c.id} className="rec3-comp" title={c.addr}>
              <div className="rec3-comp-img">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.img ? <img src={c.img} alt={'Comp at ' + c.addr} loading="lazy" decoding="async" /> : null}
              </div>
              <div className="rec3-comp-price rec-money">{c.priceF}</div>
              <div className="rec3-comp-meta rec-money">{c.distF} · {c.sqftF} sqft</div>
            </div>
          ))}
        </div>
      ) : (
        <p className="rec3-hint">{V.comprLinked ? 'The comps live in the COMPR report.' : 'COMPR has not run this house yet. One run pulls the comps and fills ARV, rehab and MAO.'}</p>
      )}
      <div className="rec3-vals">
        <div><div className="rec3-label">ARV</div><div className="rec3-val rec-money">{o.arvLabel}</div></div>
        <div><div className="rec3-label">Avg $/SF</div><div className="rec3-val rec-money">{avgPpsf != null ? '$' + avgPpsf : '—'}</div></div>
        <div><div className="rec3-label">Est. Rehab</div><div className="rec3-val rec-money">{o.rehabLabel}</div></div>
      </div>
    </section>
  );
}

/** Back to the list, then Previous and Next through it (the arrow keys do the same). */
export function RecordNav({ V, children }: { V: ClozrView; children: React.ReactNode }) {
  const [at, of] = V.recordListPos ? V.recordListPos.split(' of ').map(Number) : [0, 0];
  return (
    <div className="rec3-nav">
      {children}
      {V.recordListPos ? (
        <span className="rec3-nav-step" role="group" aria-label="Move through the list">
          <button type="button" className="rec3-btn rec3-btn-sm rec-press" onClick={() => V.moveOpenRecord(-1)} disabled={at <= 1} title="Previous in the list (Left arrow)" data-testid="record-prev">
            <ChevronLeft size={14} aria-hidden /> Previous
          </button>
          <button type="button" className="rec3-btn rec3-btn-sm rec-press" onClick={() => V.moveOpenRecord(1)} disabled={at >= of} title="Next in the list (Right arrow)" data-testid="record-next">
            Next <ChevronRight size={14} aria-hidden />
          </button>
        </span>
      ) : null}
    </div>
  );
}
