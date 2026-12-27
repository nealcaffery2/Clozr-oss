'use client';

// Offer Bot's smaller pieces: adding listings, the signing profile, the log.

import React, { useEffect, useMemo, useState } from 'react';
import { CenteredDialog } from '@/components/ContractsHub';
import { Button } from '@/components/ds/Button';
import { EmptyState } from '@/components/ds/Empty';
import { Badge } from '@/components/ds/Text';
import { HANDS, handToPng, type HandId } from '@/app/sign/AdoptSignature';
import { parseListings, toNumber, validEmail, type ListingInput } from '@/supabase/functions/_shared/offer-bot';
import type { OfferApi, ProfileRow, SendRow } from '@/lib/offer-bot';

export const usd = (n: number | null | undefined) => (n == null ? '' : `$${Math.round(n).toLocaleString('en-US')}`);
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// The same four hands the signing page offers, from the same files (app/sign/signing.css.ts).
const SCRIPT_FONTS = "@import url('https://fonts.googleapis.com/css2?family=Caveat:wght@600&family=Dancing+Script:wght@600&family=Great+Vibes&family=Homemade+Apple&display=swap');";

// ---------------------------------------------------------------- add listings
export function AddListings({ api, lists, defaultList, onAdded, onClose }: {
  api: OfferApi; lists: string[]; defaultList: string;
  onAdded: (count: number, listName: string, skipped: number) => void; onClose: () => void;
}) {
  const [mode, setMode] = useState<'one' | 'paste'>('one');
  const [listName, setListName] = useState(defaultList);
  const [one, setOne] = useState({ address: '', city: '', state: '', zip: '', list_price: '', days_on_market: '', agent_name: '', agent_email: '', legal_description: '' });
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const parsed = useMemo(() => parseListings(text, 'csv'), [text]);
  const set = (k: keyof typeof one) => (e: React.ChangeEvent<HTMLInputElement>) => setOne((o) => ({ ...o, [k]: e.target.value }));

  const save = async () => {
    const name = listName.trim() || 'Offers';
    setErr(null);
    let rows: ListingInput[];
    if (mode === 'one') {
      if (one.address.trim().length < 3) return setErr('Enter the property address.');
      if (one.agent_email.trim() && !validEmail(one.agent_email)) return setErr('That agent email is not an email address.');
      const s = (v: string) => v.trim() || null;
      rows = [{ source: 'manual', address: one.address.trim(), city: s(one.city), state: s(one.state), zip: s(one.zip), list_price: toNumber(one.list_price), days_on_market: toNumber(one.days_on_market), agent_name: s(one.agent_name), agent_email: s(one.agent_email), legal_description: s(one.legal_description) }];
    } else {
      rows = parsed.rows;
      if (!rows.length) return setErr('No rows with an address were found. Each line needs an address; add the agent email after it.');
    }
    setBusy(true);
    const r = await api.add(rows, name);
    setBusy(false);
    if (r.ok) onAdded(r.data.length, name, mode === 'paste' ? parsed.skipped : 0); else setErr(r.message);
  };
  const file = async (e: React.ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); };

  return (
    <CenteredDialog title="Add listings" onClose={onClose} width={640}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="ob-row">
          <div className="ob-seg" role="group" aria-label="How to add">
            <button type="button" aria-pressed={mode === 'one'} onClick={() => setMode('one')}>One listing</button>
            <button type="button" aria-pressed={mode === 'paste'} onClick={() => setMode('paste')}>Paste or CSV</button>
          </div>
        </div>
        <label className="ob-field">
          <span>List</span>
          <input className="ob-input" list="ob-lists" value={listName} onChange={(e) => setListName(e.target.value)} maxLength={80} autoComplete="off" />
          <datalist id="ob-lists">{lists.map((l) => <option key={l} value={l} />)}</datalist>
        </label>
        {mode === 'one' ? (
          <div className="ob-form">
            <label className="ob-field ob-wide"><span>Property address</span><input className="ob-input" value={one.address} onChange={set('address')} autoComplete="off" /></label>
            <label className="ob-field"><span>City</span><input className="ob-input" value={one.city} onChange={set('city')} autoComplete="off" /></label>
            <div className="ob-row" style={{ flexWrap: 'nowrap', alignItems: 'flex-end' }}>
              <label className="ob-field" style={{ flex: '0 0 72px' }}><span>State</span><input className="ob-input" value={one.state} onChange={set('state')} maxLength={2} autoComplete="off" /></label>
              <label className="ob-field ob-grow"><span>Zip</span><input className="ob-input" value={one.zip} onChange={set('zip')} inputMode="numeric" autoComplete="off" /></label>
            </div>
            <label className="ob-field"><span>List price</span><input className="ob-input" value={one.list_price} onChange={set('list_price')} inputMode="decimal" autoComplete="off" /></label>
            <label className="ob-field"><span>Days on market</span><input className="ob-input" value={one.days_on_market} onChange={set('days_on_market')} inputMode="numeric" autoComplete="off" /></label>
            <label className="ob-field"><span>Listing agent</span><input className="ob-input" value={one.agent_name} onChange={set('agent_name')} autoComplete="off" /></label>
            <label className="ob-field"><span>Agent email</span><input className="ob-input" type="email" value={one.agent_email} onChange={set('agent_email')} autoComplete="off" spellCheck={false} /></label>
            <label className="ob-field ob-wide"><span>Legal description (optional)</span><input className="ob-input" value={one.legal_description} onChange={set('legal_description')} autoComplete="off" /></label>
          </div>
        ) : (
          <>
            <label className="ob-field">
              <span>Listings, one per line</span>
              <textarea className="ob-area" rows={8} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
                placeholder={'912 Sample Oak Rd, San Antonio TX 78201, agent@brokerage.com\n\nor a sheet with a header row:\nAddress,City,State,Zip,List Price,DOM,Beds,Baths,Sqft,Type,Brokerage,Agent Name,Agent Email'} />
            </label>
            <div className="ob-row">
              <label className="ds-btn ds-btn--ghost ds-btn--sm" style={{ cursor: 'pointer' }}>Choose a CSV file<input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => void file(e)} style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} /></label>
              <p className="ob-help" role="status">{text.trim() ? `${parsed.rows.length} listing${parsed.rows.length === 1 ? '' : 's'} read, ${parsed.rows.filter((r) => !r.agent_email).length} without an agent email${parsed.skipped ? `, ${parsed.skipped} line${parsed.skipped === 1 ? '' : 's'} with no address left out` : ''}.` : 'Columns are matched by their header. Without a header, a line is an address then the agent email.'}</p>
            </div>
          </>
        )}
        {err ? <p className="ob-err" role="alert">{err}</p> : null}
        <div className="ob-row" style={{ justifyContent: 'flex-end' }}>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" busy={busy} disabled={busy} onClick={() => void save()}>{busy ? 'Adding…' : mode === 'paste' && parsed.rows.length ? `Add ${parsed.rows.length} listing${parsed.rows.length === 1 ? '' : 's'}` : 'Add listing'}</Button>
        </div>
      </div>
    </CenteredDialog>
  );
}

// ------------------------------------------------------------ signing profile
export function SigningProfileTab({ api, profile, fallbackName, onSaved, toast }: {
  api: OfferApi; profile: ProfileRow | null; fallbackName: string; onSaved: (p: ProfileRow) => void; toast: (m: string, tone?: 'error') => void;
}) {
  const [d, setD] = useState({
    buyer_entity: profile?.buyer_entity ?? '', default_emd: profile?.default_emd != null ? String(profile.default_emd) : '',
    special_terms: profile?.special_terms ?? '',
    signature_name: profile?.signature_name || fallbackName, initials: profile?.initials || fallbackName.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 3).toUpperCase(),
    font: (HANDS.some((h) => h.id === profile?.font) ? profile!.font : 'dancing') as HandId,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const hand = HANDS.find((h) => h.id === d.font) ?? HANDS[0];
  const ink = { fontFamily: `${hand.css}, cursive`, fontWeight: hand.weight };

  const save = async () => {
    setErr(null);
    if (!d.buyer_entity.trim()) return setErr('Enter the entity that is buying.');
    if (!d.signature_name.trim() || !d.initials.trim()) return setErr('Enter the name and initials to sign with.');
    const emd = d.default_emd.trim() ? toNumber(d.default_emd) : null;
    if (d.default_emd.trim() && (emd == null || emd < 0)) return setErr('Earnest money is a dollar amount, like 2,500.');
    setBusy(true);
    const [signature_png, initials_png] = await Promise.all([handToPng(d.signature_name, d.font), handToPng(d.initials, d.font)]);
    if (!signature_png || !initials_png) { setBusy(false); return setErr('The signature could not be drawn in this browser. Try again.'); }
    const next: ProfileRow = { buyer_entity: d.buyer_entity.trim(), default_emd: emd, signature_name: d.signature_name.trim(), initials: d.initials.trim(), font: d.font, signature_png, initials_png, special_terms: d.special_terms.trim() };
    const r = await api.saveProfile(next);
    setBusy(false);
    if (r.ok) { onSaved(next); toast('Signing profile saved.'); } else setErr(r.message);
  };

  return (
    <div className="ob-pane">
      <style>{SCRIPT_FONTS}</style>
      <h2 className="ob-h2">Signing profile</h2>
      <p className="ob-help" style={{ marginBottom: 16 }}>Stamped on the buyer signature, initials and date boxes of every offer you send. It is yours alone; each rep keeps their own.</p>
      <div className="ob-form">
        <label className="ob-field"><span>Buying entity</span><input className="ob-input" value={d.buyer_entity} onChange={(e) => setD({ ...d, buyer_entity: e.target.value })} autoComplete="organization" /></label>
        <label className="ob-field"><span>Default earnest money</span><input className="ob-input" value={d.default_emd} onChange={(e) => setD({ ...d, default_emd: e.target.value })} inputMode="decimal" autoComplete="off" /></label>
        <label className="ob-field"><span>Sign as</span><input className="ob-input" value={d.signature_name} onChange={(e) => setD({ ...d, signature_name: e.target.value })} autoComplete="name" /></label>
        <label className="ob-field"><span>Initials</span><input className="ob-input" value={d.initials} onChange={(e) => setD({ ...d, initials: e.target.value })} maxLength={4} autoComplete="off" /></label>
        <label className="ob-wide ob-field"><span>Other agreements</span><textarea className="ob-area" rows={3} maxLength={2000} value={d.special_terms} onChange={(e) => setD({ ...d, special_terms: e.target.value })} autoComplete="off" /><span className="ob-help">Printed in the other agreements box of every offer, such as a transaction coordinator fee.</span></label>
        <div className="ob-wide ob-field">
          <span id="ob-hand-label">Handwriting</span>
          <fieldset className="ob-hands" aria-labelledby="ob-hand-label">
            {HANDS.map((h) => (
              <label key={h.id} className="ob-hand" style={{ fontFamily: `${h.css}, cursive`, fontWeight: h.weight }}>
                <input type="radio" name="ob-hand" checked={d.font === h.id} onChange={() => setD({ ...d, font: h.id })} aria-label={h.label} />
                {d.signature_name.trim() || 'Your name'}
              </label>
            ))}
          </fieldset>
        </div>
        <div className="ob-wide ob-sigs" aria-label="Preview">
          <div className="ob-sig"><div className="ob-sig-ink" style={ink}>{d.signature_name}</div><span className="ob-label">Signature</span></div>
          <div className="ob-sig" style={{ flex: '0 1 160px' }}><div className="ob-sig-ink" style={ink}>{d.initials}</div><span className="ob-label">Initials</span></div>
        </div>
        {err ? <p className="ob-err ob-wide" role="alert">{err}</p> : null}
        <div className="ob-wide"><Button kind="primary" busy={busy} disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save signing profile'}</Button></div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------ log
export function LogTab({ api, sends }: { api: OfferApi; sends: SendRow[] }) {
  const [filter, setFilter] = useState<'all' | 'success' | 'failed'>('all');
  const [days, setDays] = useState(0);
  // The cutoff is read when the filter changes, not on every render.
  const since = useMemo(() => (days ? new Date(new Date().setHours(0, 0, 0, 0) - (days - 1) * 86400000).toISOString() : ''), [days]);
  const shown = sends.filter((s) => (filter === 'all' || s.status === filter) && s.created_at >= since);
  // A download, not a new tab: a tab opened after the await is not the click's own and gets blocked as a popup.
  const open = async (path: string) => { const url = await api.pdfLink(path); if (url) window.location.assign(url); };
  if (!sends.length) return <EmptyState title="No offers sent yet" hint="Every offer you send lands here with who it went to, the price and the PDF." />;
  return (
    <>
      <div className="ob-bar">
        <label className="ob-field">
          <span>Status</span>
          <select className="ob-select" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
            <option value="all">All ({sends.length})</option>
            <option value="success">Success ({sends.filter((s) => s.status === 'success').length})</option>
            <option value="failed">Failed ({sends.filter((s) => s.status === 'failed').length})</option>
          </select>
        </label>
        <label className="ob-field">
          <span>Sent</span>
          <select className="ob-select" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={0}>Any time</option><option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>
          </select>
        </label>
        <span className="ob-grow" />
        <span className="ob-cap" role="status"><b>{shown.length}</b> of <b>{sends.length}</b> shown</span>
      </div>
      <table className="ob-table">
        <thead><tr><th>Sent</th><th>Recipient</th><th>Property</th><th className="ob-num">Offer</th><th>Subject</th><th>Status</th><th>PDF</th></tr></thead>
        <tbody>
          {!shown.length ? <tr><td colSpan={7}><span className="ob-sub" style={{ padding: '12px 0' }}>No offers match these filters.</span></td></tr> : null}
          {shown.map((s) => (
            <tr key={s.id}>
              <td data-label="Sent" style={{ whiteSpace: 'nowrap' }}>{when(s.created_at)}</td>
              <td data-label="Recipient"><span className="ob-clip" style={{ display: 'block' }} title={s.to_email}>{s.agent_name || s.to_email}{s.agent_name ? <span className="ob-sub">{s.to_email}</span> : null}</span></td>
              <td data-label="Property"><span className="ob-clip" style={{ display: 'block' }} title={s.address}>{s.address}</span></td>
              <td data-label="Offer" className="ob-num">{usd(s.offer_price)}</td>
              <td data-label="Subject"><span className="ob-clip" style={{ display: 'block' }} title={s.subject ?? ''}>{s.subject}</span></td>
              <td data-label="Status">
                <Badge tone={s.status === 'success' ? 'ok' : s.status === 'failed' ? 'danger' : 'neutral'} title={s.error ?? undefined}>{s.status === 'success' ? 'Success' : s.status === 'failed' ? 'Failed' : 'Sending'}</Badge>
                {s.error ? <span className="ob-sub">{s.error}</span> : null}
              </td>
              <td data-label="PDF">{s.pdf_path ? <button type="button" className="ob-link" onClick={() => void open(s.pdf_path!)}>Download PDF</button> : <span className="ob-sub">None</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

// -------------------------------------------------------------------- previews
export function PdfPreview({ title, load, onClose }: { title: string; load: () => Promise<{ ok: true; data: string } | { ok: false; message: string }>; onClose: () => void }) {
  const [state, setState] = useState<{ url?: string; err?: string }>({});
  useEffect(() => {
    let on = true; let made: string | undefined;
    void load().then((r) => { if (r.ok) made = r.data; if (!on) { if (made) URL.revokeObjectURL(made); return; } setState(r.ok ? { url: r.data } : { err: r.message }); });
    return () => { on = false; if (made) URL.revokeObjectURL(made); };
    // The dialog is mounted per preview; `load` is that mount's own closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <CenteredDialog title={title} onClose={onClose} width={900}>
      {state.err ? <p className="ob-err" role="alert">{state.err}</p>
        : state.url ? <><p className="ob-help" style={{ marginBottom: 8 }}><a className="ob-link" href={state.url} download={`${title.replace(/[^\w .,#-]+/g, ' ').trim()}.pdf`}>Download PDF</a></p><iframe className="ob-pdf" src={state.url} title={title} /></>
        : <p className="ob-help" role="status">Filling the PDF…</p>}
    </CenteredDialog>
  );
}

export function EmailPreview({ to, mail, attachment, onClose }: { to: string | null; mail: { subject: string; html: string | null; text: string }; attachment: string; onClose: () => void }) {
  const doc = `<!doctype html><meta charset="utf-8"><body style="font:14px/1.5 -apple-system,Segoe UI,Inter,sans-serif;color:#18181b;margin:16px">${mail.html ?? mail.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</body>`;
  return (
    <CenteredDialog title="Email preview" onClose={onClose} width={720}>
      <div className="ob-mail">
        <dl>
          <dt>To</dt><dd>{to || <span className="ob-missing">No agent email</span>}</dd>
          <dt>Subject</dt><dd>{mail.subject || <span className="ob-missing">This template has no subject</span>}</dd>
          <dt>Attached</dt><dd>{attachment}</dd>
        </dl>
        <iframe sandbox="" srcDoc={doc} title="Email body" />
      </div>
    </CenteredDialog>
  );
}
