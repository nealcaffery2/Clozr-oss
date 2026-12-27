// Pick a signer from everyone in Clozr: sellers, buyers and vendors, one
// search box. Not there? Add them to Clozr right here as a seller, buyer or
// vendor (crm-write's Quick Add functions), or use the name just for this
// document. The composer puts one of these in each role slot.
'use client';

import React, { useEffect, useId, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { createBuyer, createSeller, createVendor } from '@/lib/crm-write';
import './signr-live.css';

export type Kind = 'seller' | 'buyer' | 'vendor' | 'contact';
export type Person = { kind: Kind; id: number | null; name: string; email: string; phone: string; meta: string };

/** PostgREST or() filter value: no commas, parentheses or wildcards from the user. */
export const likeOf = (q: string) => `%${q.replace(/[,()%*\\]/g, ' ').trim().replace(/\s+/g, '%')}%`;

const SAMPLE: Person[] = [
  { kind: 'seller', id: 1, name: 'Gilbert Ortega', email: 'gilbert.reyes@example.com', phone: '(210) 555-0164', meta: '611 Pleasanton Rd' },
  { kind: 'buyer', id: 2, name: 'Hill Country Homes', email: 'dana@hillcountryhomes.example', phone: '', meta: 'Dana Whitfield' },
  { kind: 'buyer', id: 3, name: 'Marcus Lee', email: 'marcus@alamoflip.example', phone: '(210) 555-0190', meta: 'Alamo Flip Co' },
  { kind: 'vendor', id: 4, name: 'Lone Star Title', email: 'closings@lonestar.example', phone: '', meta: 'Title company' },
];
const KIND_WORD: Record<Kind, string> = { seller: 'Sellers', buyer: 'Buyers', vendor: 'Vendors', contact: 'Typed in' };

async function searchClozr(workspaceId: number, q: string): Promise<Person[]> {
  if (!supabase) return [];
  const p = likeOf(q);
  const [s, b, v] = await Promise.all([
    supabase.from('sellers').select('id, name, email, phone').eq('workspace_id', workspaceId).ilike('name', p).limit(5),
    supabase.from('buyers').select('id, name, company, email, phone').eq('workspace_id', workspaceId).or(`name.ilike.${p},company.ilike.${p}`).limit(5),
    supabase.from('vendors').select('id, business_name, contact_name, email, phone, service_type').eq('workspace_id', workspaceId).or(`business_name.ilike.${p},contact_name.ilike.${p}`).limit(5),
  ]);
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  return [
    ...((s.data ?? []) as Record<string, unknown>[]).map((r) => ({ kind: 'seller' as const, id: Number(r.id), name: str(r.name), email: str(r.email), phone: str(r.phone), meta: 'Seller' })),
    ...((b.data ?? []) as Record<string, unknown>[]).map((r) => ({ kind: 'buyer' as const, id: Number(r.id), name: str(r.company) || str(r.name), email: str(r.email), phone: str(r.phone), meta: str(r.company) ? str(r.name) : 'Buyer' })),
    ...((v.data ?? []) as Record<string, unknown>[]).map((r) => ({ kind: 'vendor' as const, id: Number(r.id), name: str(r.business_name), email: str(r.email), phone: str(r.phone), meta: [str(r.service_type), str(r.contact_name)].filter(Boolean).join(' · ') || 'Vendor' })),
  ];
}

export function PersonSearch({ role, workspaceId, userId, onPick, onCancel, autoFocus }: {
  /** The slot being filled: "Seller", "Buyer", "Title". */
  role: string;
  /** Null on the demo desk: searches the sample people. */
  workspaceId: number | null; userId: string | null;
  onPick: (p: Person) => void; onCancel?: () => void; autoFocus?: boolean;
}) {
  const id = useId();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<Kind | null>(null);
  const [form, setForm] = useState({ email: '', phone: '' });
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { queueMicrotask(() => setHits([])); return; }
    let live = true;
    const t = window.setTimeout(async () => {
      setBusy(true);
      const r = workspaceId ? await searchClozr(workspaceId, term) : SAMPLE.filter((p) => `${p.name} ${p.meta}`.toLowerCase().includes(term.toLowerCase()));
      if (live) { setHits(r); setBusy(false); }
    }, 180);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, workspaceId]);

  const add = async (kind: Kind) => {
    const name = q.trim();
    if (!name) return;
    setErr(null);
    if (kind === 'contact' || !workspaceId) {
      onPick({ kind, id: null, name, email: form.email.trim(), phone: form.phone.trim(), meta: workspaceId ? 'This document only' : 'Sample desk' });
      return;
    }
    setBusy(true);
    const f = { name, email: form.email.trim(), phone: form.phone.trim() };
    const r = kind === 'seller' ? await createSeller(workspaceId, f, userId) : kind === 'buyer' ? await createBuyer(workspaceId, f, userId) : await createVendor(workspaceId, f, userId);
    setBusy(false);
    if (!r.ok) { setErr(r.message ?? 'That did not save.'); return; }
    onPick({ kind, id: r.id ?? null, name, email: f.email, phone: f.phone, meta: `New ${kind} in Clozr` });
  };

  const groups = (['seller', 'buyer', 'vendor'] as Kind[]).map((k) => [k, hits.filter((h) => h.kind === k)] as const).filter(([, l]) => l.length);
  return (
    <div className="sl-search">
      <label className="sl-search-box" htmlFor={id}>
        <span className="sl-dim">{role}</span>
        <input id={id} value={q} onChange={(e) => { setQ(e.target.value); setAdding(null); }} placeholder="Name, company, email or phone…" autoComplete="off" spellCheck={false}
          autoFocus={autoFocus} role="combobox" aria-expanded={q.trim().length >= 2} aria-controls={`${id}-list`}
          onKeyDown={(e) => { if (e.key === 'Escape') { if (q) { e.preventDefault(); e.stopPropagation(); setQ(''); setAdding(null); } else onCancel?.(); return; } if (e.key === 'Enter' && hits[0]) { e.preventDefault(); onPick(hits[0]); } }} />
      </label>
      {q.trim().length >= 2 ? (
        <div id={`${id}-list`} role="listbox" aria-label={`Matches for ${role}`} aria-busy={busy}>
          {groups.map(([k, list]) => (
            <div key={k} role="group" aria-label={KIND_WORD[k]}>
              <span className="sl-group">{KIND_WORD[k]}</span>
              {list.map((p) => (
                <button key={`${p.kind}${p.id}`} type="button" role="option" aria-selected="false" className="sl-hit" onClick={() => onPick(p)}>
                  <b>{p.name}</b><span className="sl-dim">{[p.meta, p.email || p.phone].filter(Boolean).join(' · ')}</span>
                </button>
              ))}
            </div>
          ))}
          {!busy && !hits.length ? <p className="sl-dim sl-none">Nobody in Clozr matches “{q.trim()}”.</p> : null}
          <div className="sl-add">
            {adding ? (
              <form onSubmit={(e) => { e.preventDefault(); void add(adding); }} className="sl-add-form">
                <b>New {adding === 'contact' ? 'person for this document' : adding}: {q.trim()}</b>
                <label className="sg-label">Email<input className="sg-input" type="email" name="email" autoComplete="off" spellCheck={false} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
                <label className="sg-label">Mobile<input className="sg-input" type="tel" name="tel" autoComplete="off" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
                {err ? <p className="sg-note" data-tone="bad" role="alert">{err}</p> : null}
                <div className="sl-acts"><button type="submit" className="sg-btn is-ink is-sm" disabled={busy || (!form.email.trim() && !form.phone.trim())}>{busy ? 'Adding…' : adding === 'contact' ? 'Use for This Document' : `Add ${adding[0].toUpperCase()}${adding.slice(1)} and Use`}</button><button type="button" className="sg-btn is-quiet is-sm" onClick={() => setAdding(null)}>Back</button></div>
              </form>
            ) : (
              <>
                <span>Not the right one? Add “{q.trim()}” {workspaceId ? 'to Clozr ' : ''}as a</span>
                <div className="sl-acts">
                  {(['buyer', 'seller', 'vendor'] as Kind[]).map((k) => <button key={k} type="button" className="sg-btn is-quiet is-sm" onClick={() => setAdding(k)}>New {k[0].toUpperCase() + k.slice(1)}</button>)}
                  <button type="button" className="sg-btn is-quiet is-sm" onClick={() => setAdding('contact')}>Just This Document</button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
