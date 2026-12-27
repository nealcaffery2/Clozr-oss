'use client';

// Offer Bot: priced offers to listing agents from a saved list.
//
// The Listings tab is the send table: pick the PDF template and the cover
// email, type a price on each row, preview either, send one or send every
// priced row. Templates are the Contracts PDF templates and the message
// templates the rest of CLOZR uses; the signing profile and the log are this
// screen's own. lib/offer-bot.ts is the data; the offer-bot function sends.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { Button, IconButton } from '@/components/ds/Button';
import { useConfirm } from '@/components/ds/Confirm';
import { Empty, EmptyState } from '@/components/ds/Empty';
import { ScreenHeader } from '@/components/ds/Screen';
import { SkeletonRows } from '@/components/ds/Skeleton';
import { Badge } from '@/components/ds/Text';
import { TemplateLibrary } from '@/components/TemplateLibrary';
import { TemplatesManager } from '@/app/components/templates/TemplatesManager';
import { useTemplates } from '@/app/components/templates/useTemplates';
import { AddListings, EmailPreview, LogTab, PdfPreview, SigningProfileTab, usd } from '@/app/components/offer-bot/parts';
import { Eye, Mail, Plus, Send, Trash2 } from '@/lib/icons';
import { offerApi, type ListingRow, type OfferData } from '@/lib/offer-bot';
import { useSession } from '@/lib/session';
import { emailFields, pctOfList, renderOfferEmail, skipReason, SKIP_LABEL, toNumber } from '@/supabase/functions/_shared/offer-bot';
import '@/app/components/offer-bot/offer-bot.css';

const TABS = ['Listings', 'Offer templates', 'Email templates', 'Signing profile', 'Log'] as const;
type Tab = (typeof TABS)[number];
type Preview = { kind: 'pdf' | 'email'; row: ListingRow } | null;

/** The price a rep types: kept as text while they type, saved when they leave the box. */
function PriceCell({ row, onSave }: { row: ListingRow; onSave: (price: number | null) => void }) {
  const shown = row.offer_price != null ? row.offer_price.toLocaleString('en-US') : '';
  const [text, setText] = useState(shown);
  const commit = () => {
    const n = text.trim() ? toNumber(text) : null;
    if (text.trim() && (n == null || n <= 0)) return setText(shown);
    if (n !== (row.offer_price ?? null)) onSave(n);
  };
  return (
    <input className="ob-input ob-price" value={text} inputMode="decimal" autoComplete="off" placeholder="185,000…"
      aria-label={`Offer price for ${row.address}`} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

export function OfferBot({ V }: { V: ClozrView }) {
  const s = useSession();
  const workspaceId = V.liveIds?.workspaceId ?? null;
  const userId = V.liveIds?.userId ?? null;
  const api = useMemo(() => offerApi(workspaceId, userId), [workspaceId, userId]);
  const mail = useTemplates(workspaceId);
  const { confirm } = useConfirm();
  const toast = V.showToast;

  const [tab, setTab] = useState<Tab>('Listings');
  const [data, setData] = useState<OfferData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [list, setList] = useState<string | null>(null);
  // The last offer PDF and cover email picked, kept in this browser per workspace. Storage can throw (private window).
  const pickKey = (k: string) => `clozr:offer-bot:${workspaceId ?? 'demo'}:${k}`;
  const lastPick = (k: string): number | null => { try { return Number(localStorage.getItem(pickKey(k))) || null; } catch { return null; } };
  const keepPick = (k: string, id: number) => { try { localStorage.setItem(pickKey(k), String(id)); } catch { /* not kept */ } };
  const [templateId, setTemplateId] = useState<number | null>(() => lastPick('pdf'));
  const [emailId, setEmailId] = useState<number | null>(() => lastPick('email'));
  const [adding, setAdding] = useState(false);
  const [preview, setPreview] = useState<Preview>(null);
  const [sending, setSending] = useState<{ done: number; of: number } | null>(null);
  const [busyRow, setBusyRow] = useState<number | null>(null);
  const [pct, setPct] = useState('');

  const load = useCallback(async () => {
    const r = await api.load();
    if (r.ok) { setData(r.data); setError(null); } else setError(r.message);
  }, [api]);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const emails = useMemo(() => mail.templates.filter((t) => t.channel === 'email')
    .sort((a, b) => Number(/offer/i.test(b.category ?? '')) - Number(/offer/i.test(a.category ?? '')) || a.name.localeCompare(b.name)), [mail.templates]);
  const lists = useMemo(() => Array.from(new Set((data?.listings ?? []).map((l) => l.list_name))), [data]);
  const curList = list && lists.includes(list) ? list : lists[0] ?? null;
  const rows = (data?.listings ?? []).filter((l) => l.list_name === curList);
  const template = data?.templates.find((t) => t.id === templateId) ?? data?.templates.find((t) => t.kind === 'offer' || t.kind === 'psa') ?? data?.templates[0] ?? null;
  const email = emails.find((t) => t.id === emailId) ?? emails[0] ?? null;
  const ready = rows.filter((r) => r.status !== 'sent' && !skipReason(r));
  const left = data ? Math.max(0, data.status.cap - data.status.used) : 0;
  const rep = { name: s.profile?.full_name ?? null, email: s.user?.email ?? null, phone: s.profile?.phone ?? null };
  const patch = (id: number, p: Partial<ListingRow>) => setData((d) => (d ? { ...d, listings: d.listings.map((l) => (l.id === id ? { ...l, ...p } : l)) } : d));

  const setPrice = async (row: ListingRow, price: number | null) => {
    patch(row.id, { offer_price: price });
    const r = await api.setPrice(row.id, price);
    if (!r.ok) { patch(row.id, { offer_price: row.offer_price }); toast(r.message, 'error'); }
  };
  const remove = async (row: ListingRow) => {
    if (!await confirm({ title: `Remove ${row.address}?`, body: 'The listing leaves this list. Offers already sent stay in the log.', confirmLabel: 'Remove', tone: 'danger' })) return;
    const r = await api.remove(row.id);
    if (r.ok) setData((d) => (d ? { ...d, listings: d.listings.filter((l) => l.id !== row.id) } : d)); else toast(r.message, 'error');
  };
  /** Every unsent row with a list price gets the same share of it. */
  const fillPct = async () => {
    const share = toNumber(pct);
    if (share == null || share <= 0 || share > 150) return toast('Enter a percent of list price between 1 and 150.', 'error');
    const targets = rows.filter((r) => r.status !== 'sent' && pctOfList(r.list_price, share) != null);
    if (!targets.length) return toast('No unsent row on this list has a list price to work from.', 'error');
    const typed = targets.filter((r) => r.offer_price != null).length;
    if (!await confirm({ title: `Set ${targets.length} offer price${targets.length === 1 ? '' : 's'} to ${share}% of list?`, body: `Rounded to the nearest $500. ${typed ? `${typed} price${typed === 1 ? '' : 's'} already typed will be replaced. ` : ''}Rows already sent or with no list price are left alone.`, confirmLabel: 'Set prices' })) return;
    await Promise.all(targets.map((r) => setPrice(r, pctOfList(r.list_price, share))));
    toast(`${targets.length} price${targets.length === 1 ? '' : 's'} set to ${share}% of list.`);
  };
  /** What stops any send, before a row is tried. */
  const blocker = !template ? 'Add a PDF offer template first.' : !email ? 'Add an email template first.' : !data?.profile?.signature_png ? 'Save your signing profile first.' : null;

  const sendOne = async (row: ListingRow) => {
    if (blocker) return toast(blocker, 'error');
    if (!await confirm({ title: `${row.status === 'sent' ? 'Send again' : 'Send offer'} to ${row.agent_name || row.agent_email}?`, body: `${usd(row.offer_price)} on ${row.address}, from your Gmail to ${row.agent_email}, with the filled PDF attached.`, confirmLabel: 'Send offer' })) return;
    setBusyRow(row.id);
    const r = await api.send(row.id, template!.id, email!.id);
    setBusyRow(null);
    toast(r.ok ? `Offer sent to ${row.agent_email}.` : `Not sent: ${r.message}`, r.ok ? undefined : 'error');
    void load();
  };
  const sendAll = async () => {
    if (blocker) return toast(blocker, 'error');
    const batch = ready.slice(0, left);
    const skipped = rows.filter((r) => r.status !== 'sent' && skipReason(r));
    const noPrice = skipped.filter((r) => skipReason(r) === 'no_price').length;
    const notes = [
      skipped.length ? `${skipped.length} skipped (${[noPrice ? `${noPrice} with no price` : '', skipped.length - noPrice ? `${skipped.length - noPrice} with no agent email` : ''].filter(Boolean).join(', ')}).` : '',
      ready.length > batch.length ? `${ready.length - batch.length} held for tomorrow by the daily cap of ${data!.status.cap}.` : '',
    ].filter(Boolean).join(' ');
    if (!await confirm({ title: `Send ${batch.length} offer${batch.length === 1 ? '' : 's'}?`, body: `Each goes from your Gmail to the listing agent with its own filled PDF. ${notes}`.trim(), confirmLabel: `Send ${batch.length}` })) return;
    let sent = 0, failedCount = 0, stop: string | null = null;
    // One at a time: the mailbox guard spaces sends, and the cap is counted per send.
    for (let i = 0; i < batch.length && !stop; i++) {
      setSending({ done: i, of: batch.length });
      const r = await api.send(batch[i].id, template!.id, email!.id);
      if (r.ok) { sent++; patch(batch[i].id, { status: 'sent', last_sent_at: new Date().toISOString() }); }
      else { failedCount++; if (r.code === 'cap' || r.code === 'no_profile' || r.code === 'needs_reauth') stop = r.message; else patch(batch[i].id, { status: 'failed' }); }
    }
    setSending(null);
    toast(`${sent} sent${failedCount ? `, ${failedCount} failed` : ''}.${stop ? ` Stopped: ${stop}` : failedCount ? ' The log has the reason for each.' : ''}`, failedCount ? 'error' : undefined);
    void load();
  };

  const count = data ? `${data.listings.length.toLocaleString('en-US')} listing${data.listings.length === 1 ? '' : 's'}` : undefined;
  const header = (
    <ScreenHeader title="Offer Bot" meta={count} data-screen-label="Offer Bot"
      actions={tab === 'Listings' && data ? <Button icon={<Plus size={14} aria-hidden />} onClick={() => setAdding(true)}>Add listings</Button> : null}>
      <div data-tabs role="tablist" aria-label="Offer Bot" className="ob-tabs">
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className="ob-tab" onClick={() => setTab(t)}>
            {t}{t === 'Log' && data?.sends.length ? <span className="ob-tab-n">{data.sends.length}</span> : null}
          </button>
        ))}
      </div>
    </ScreenHeader>
  );

  const listings = !data ? null : !data.listings.length ? (
    <EmptyState title="No listings yet" hint="Paste addresses with the listing agent's email, or upload a CSV. Each list is a batch of offers." action={{ label: 'Add listings', onClick: () => setAdding(true) }} />
  ) : (
    <>
      <div className="ob-bar">
        <label className="ob-field"><span>List</span>
          <select className="ob-select" value={curList ?? ''} onChange={(e) => setList(e.target.value)}>{lists.map((l) => <option key={l} value={l}>{l}</option>)}</select>
        </label>
        <label className="ob-field"><span>Offer PDF</span>
          <select className="ob-select" value={template?.id ?? ''} onChange={(e) => { const id = Number(e.target.value); setTemplateId(id); keepPick('pdf', id); }} disabled={!data.templates.length}>
            {data.templates.length ? data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>) : <option value="">No PDF templates</option>}
          </select>
        </label>
        <label className="ob-field"><span>Cover email</span>
          <select className="ob-select" value={email?.id ?? ''} onChange={(e) => { const id = Number(e.target.value); setEmailId(id); keepPick('email', id); }} disabled={!emails.length}>
            {emails.length ? emails.map((t) => <option key={t.id} value={t.id}>{t.name}</option>) : <option value="">No email templates</option>}
          </select>
        </label>
        <div className="ob-field"><label htmlFor="ob-pct" className="ob-label">Percent of list</label>
          <div className="ob-row" style={{ flexWrap: 'nowrap', gap: 6 }}>
            <input id="ob-pct" className="ob-input" style={{ width: 64 }} value={pct} onChange={(e) => setPct(e.target.value)} inputMode="decimal" autoComplete="off" placeholder="80…"
              onKeyDown={(e) => { if (e.key === 'Enter') void fillPct(); }} />
            <Button onClick={() => void fillPct()} disabled={!pct.trim() || !!sending}>Fill prices</Button>
          </div>
        </div>
        <span className="ob-grow" />
        <span className="ob-cap" role="status">{sending ? <>Sending <b>{sending.done + 1}</b> of <b>{sending.of}</b>…</> : <><b>{data.status.used}</b> of <b>{data.status.cap}</b> sent in the last 24 hours</>}</span>
        <Button kind="primary" icon={<Send size={14} aria-hidden />} busy={!!sending} disabled={!!sending || !ready.length || !left} onClick={() => void sendAll()}
          title={!ready.length ? 'No unsent row has both a price and an agent email' : !left ? 'Daily cap reached' : undefined}>
          {sending ? 'Sending…' : `Send ${Math.min(ready.length, left)} priced`}
        </Button>
      </div>
      {blocker ? (
        <div className="ob-note" role="status">
          <span>{blocker}</span>
          <Button size={28} onClick={() => setTab(!template ? 'Offer templates' : !email ? 'Email templates' : 'Signing profile')}>{!template ? 'Open offer templates' : !email ? 'Open email templates' : 'Open signing profile'}</Button>
        </div>
      ) : null}
      <table className="ob-table">
        <thead><tr><th>Property</th><th className="ob-num">List price</th><th className="ob-num">Days</th><th>Listing agent</th><th className="ob-num">Offer price</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const skip = skipReason(r);
            return (
              <tr key={r.id}>
                <td><span className="ob-name">{r.address}</span><span className="ob-sub">{[r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')}</span></td>
                <td data-label="List price" className="ob-num">{usd(r.list_price) || <span className="ob-sub">None</span>}</td>
                <td data-label="Days on market" className="ob-num">{r.days_on_market ?? <span className="ob-sub">None</span>}</td>
                <td data-label="Listing agent"><span className="ob-clip" style={{ display: 'block' }} title={r.agent_email ?? undefined}>{r.agent_name || (r.agent_email ? '' : <span className="ob-missing">No agent</span>)}<span className={'ob-sub' + (r.agent_email ? '' : ' ob-missing')}>{r.agent_email || 'No agent email'}</span></span></td>
                <td data-label="Offer price" className="ob-num"><PriceCell key={`${r.id}:${r.offer_price ?? ''}`} row={r} onSave={(p) => void setPrice(r, p)} /></td>
                <td data-label="Status">
                  {r.status === 'sent' ? <Badge tone="ok" title={r.last_sent_at ? new Date(r.last_sent_at).toLocaleString('en-US') : undefined}>Sent</Badge>
                    : r.status === 'failed' ? <Badge tone="danger" title="The log has the reason">Failed</Badge>
                    : skip ? <Badge tone="warn">{SKIP_LABEL[skip]}</Badge> : <Badge>Ready</Badge>}
                </td>
                <td className="ob-acts">
                  <IconButton label={`Preview the offer PDF for ${r.address}`} title="Preview PDF" icon={<Eye size={14} aria-hidden />} disabled={!template} onClick={() => setPreview({ kind: 'pdf', row: r })} />
                  <IconButton label={`Preview the email for ${r.address}`} title="Preview email" icon={<Mail size={14} aria-hidden />} disabled={!email} onClick={() => setPreview({ kind: 'email', row: r })} />
                  <Button size={28} busy={busyRow === r.id} disabled={!!skip || !!sending || busyRow != null || !left} onClick={() => void sendOne(r)}>{busyRow === r.id ? 'Sending…' : r.status === 'sent' ? 'Send again' : 'Send'}</Button>
                  <IconButton label={`Remove ${r.address}`} title="Remove" icon={<Trash2 size={14} aria-hidden />} onClick={() => void remove(r)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );

  const signedOut = <EmptyState title="Sign in to manage templates" hint="Templates belong to a workspace. This is the sample workspace." />;
  return (
    <section className="ob">
      {header}
      <div className="ob-body">
        {error && !data ? <Empty title="" failed onRetry={() => void load()} />
          : !data ? <SkeletonRows count={6} label="Loading Offer Bot" face={false} />
          : tab === 'Listings' ? <>{error ? <div className="ob-note" data-tone="danger" role="alert">{error}</div> : null}{listings}</>
          : tab === 'Offer templates' ? (workspaceId == null ? signedOut : (
            <div className="ob-pane" style={{ maxWidth: 'none' }}>
              <p className="ob-help" style={{ marginBottom: 12 }}>Upload the offer as a PDF, place the fields and bind them to listing data: Listing address, List price, Offer amount, Earnest money, Buying entity. Signature and initials boxes on the buyer are stamped from your signing profile.</p>
              <TemplateLibrary workspaceId={workspaceId} onToast={toast} initialKind="offer" />
            </div>
          ))
          : tab === 'Email templates' ? (workspaceId == null ? signedOut : (
            <TemplatesManager embedded data={mail} userId={userId} isAdmin={s.workspace?.role === 'owner' || s.workspace?.role === 'admin'} talkrAuthed={false} initialChannel="email"
              ctx={{ workspaceId, rep: { rep_name: rep.name ?? '', rep_email: rep.email ?? '', rep_phone: rep.phone ?? '' }, testTo: null, toast }} onClose={() => setTab('Listings')} />
          ))
          : tab === 'Signing profile' ? <SigningProfileTab api={api} profile={data.profile} fallbackName={rep.name ?? ''} toast={toast} onSaved={(p) => setData((d) => (d ? { ...d, profile: p } : d))} />
          : <LogTab api={api} sends={data.sends} />}
      </div>
      {adding && data ? (
        <AddListings api={api} lists={lists} defaultList={curList ?? 'Offers'} onClose={() => setAdding(false)}
          onAdded={(n, name, skipped) => { setAdding(false); setList(name); toast(`${n} listing${n === 1 ? '' : 's'} added to ${name}.${skipped ? ` ${skipped} line${skipped === 1 ? '' : 's'} had no address.` : ''}`); void load(); }} />
      ) : null}
      {preview?.kind === 'pdf' && template && data ? (
        <PdfPreview title={`${template.name}: ${preview.row.address}`} onClose={() => setPreview(null)} load={() => api.preview(template, preview.row, data.profile, data.company)} />
      ) : null}
      {preview?.kind === 'email' && email && data ? (
        <EmailPreview to={preview.row.agent_email ?? null} attachment={`Offer - ${preview.row.address}.pdf`} onClose={() => setPreview(null)}
          mail={renderOfferEmail(email, emailFields(preview.row, data.profile ?? {}, rep, data.company))} />
      ) : null}
    </section>
  );
}
