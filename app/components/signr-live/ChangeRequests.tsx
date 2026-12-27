// The changes a signer asked for: each mark they pinned on the page (strike,
// circle, question, note) with what they said. The sender replies, keeps the
// text as it is, or edits the document and resends. Marks are
// contract_comments with internal = false and author_signer_id set (written
// by the esign 'suggest' action); replies are internal = false comments
// threaded with parent_id, so the signer can see them.
'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { docsPlus } from '@/lib/contracts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase as typed } from '@/lib/supabase';
import type { Mark } from '@/supabase/functions/_shared/signr-live';
import './signr-live.css';

export type Ask = {
  id: number; parent_id: number | null; author_signer_id: number | null; author_user_id: string | null; internal: boolean;
  page: number | null; anchor: { x?: number; y?: number; mark?: Mark } | null; body: string; resolved_at: string | null; created_at: string;
};
type Recipient = { id: number; name: string | null; label: string | null };

// contract_comments is not in the generated types.
const supabase = typed as unknown as SupabaseClient | null;
const MARK_WORD: Record<Mark, string> = { strike: 'struck', circle: 'circled', question: 'asked about', note: 'noted' };

/** The signer's open asks, oldest first, each with the replies under it. */
export function asksFrom(comments: Ask[]) {
  const asks = comments.filter((c) => !c.internal && c.author_signer_id && !c.parent_id).sort((a, b) => a.id - b.id);
  return asks.map((a) => ({ ask: a, replies: comments.filter((c) => c.parent_id === a.id).sort((x, y) => x.id - y.id) }));
}

const DEMO: Ask[] = [
  { id: 1, parent_id: null, author_signer_id: 1, author_user_id: null, internal: false, page: 2, anchor: { x: 0.28, y: 0.12, mark: 'strike' }, body: 'I was told $120,000 on the phone.', resolved_at: null, created_at: new Date().toISOString() },
  { id: 2, parent_id: null, author_signer_id: 1, author_user_id: null, internal: false, page: 2, anchor: { x: 0.52, y: 0.34, mark: 'circle' }, body: 'Can we do December 30?', resolved_at: null, created_at: new Date().toISOString() },
  { id: 3, parent_id: null, author_signer_id: 1, author_user_id: null, internal: false, page: 2, anchor: { x: 0.6, y: 0.46, mark: 'question' }, body: 'Can I leave the washer and dryer? They are old.', resolved_at: null, created_at: new Date().toISOString() },
];

export function ChangeRequests({ workspaceId, contractId, title, onClose, onEdit, onToast }: {
  workspaceId: number | null; contractId: number; title: string;
  onClose: () => void;
  /** Opens the document's edit-and-resend flow (docs-plus correct). */
  onEdit: () => void;
  onToast: (m: string, tone?: 'info' | 'success' | 'error') => void;
}) {
  const [comments, setComments] = useState<Ask[] | null>(null);
  const [who, setWho] = useState<Map<number, string>>(new Map());
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) { setComments(DEMO); setWho(new Map([[1, 'Maria Delgado']])); return; }
    const r = await docsPlus<{ comments: Ask[]; recipients: Recipient[] }>(workspaceId, 'timeline', { contract_id: contractId });
    if (!r.ok) { onToast(r.message, 'error'); setComments([]); return; }
    setComments(r.data.comments ?? []);
    setWho(new Map((r.data.recipients ?? []).map((x) => [x.id, x.name || x.label || 'Signer'])));
  }, [workspaceId, contractId, onToast]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  const reply = async (a: Ask) => {
    const text = (draft[a.id] ?? '').trim();
    if (!text) return;
    if (!workspaceId || !supabase) { onToast('Sample desk: sign in to reply for real.'); return; }
    setBusy(a.id);
    const userId = (await supabase.auth.getUser()).data.user?.id ?? null;
    const { error } = await supabase.from('contract_comments').insert({ workspace_id: workspaceId, contract_id: contractId, parent_id: a.id, author_user_id: userId, internal: false, page: a.page, body: text });
    setBusy(null);
    if (error) return onToast(`Reply did not save: ${error.message}`, 'error');
    setDraft((d) => ({ ...d, [a.id]: '' }));
    void load();
  };
  const settle = async (a: Ask, done: boolean) => {
    if (!workspaceId) { onToast('Sample desk: sign in to answer for real.'); return; }
    setBusy(a.id);
    const r = await docsPlus(workspaceId, 'comment_resolve', { contract_id: contractId, comment_id: a.id, resolved: done });
    setBusy(null);
    if (!r.ok) return onToast(r.message, 'error');
    void load();
  };

  const list = comments ? asksFrom(comments) : [];
  const open = list.filter((x) => !x.ask.resolved_at);
  const asker = list[0] ? who.get(list[0].ask.author_signer_id!) ?? 'The signer' : 'The signer';
  return (
    <div className="sl-watch" role="dialog" aria-modal="true" aria-labelledby="sl-asks-h">
      <header className="sl-bar">
        <button type="button" className="sl-back" onClick={onClose}>Back to {title}</button>
        <span className="sl-dim sl-push">{open.length} open</span>
      </header>
      <main className="sl-body">
        {!comments ? <p className="sg-meta" aria-busy="true">Loading…</p> : !list.length ? (
          <div className="sg-empty"><b>No changes asked</b><span>When a signer marks something on the page, it shows up here with exactly where they put it.</span></div>
        ) : (
          <>
            <section className="sl-now">
              <h1 id="sl-asks-h">{asker.split(' ')[0]} asked for {list.length} change{list.length === 1 ? '' : 's'}</h1>
              <span className="sl-dim">Taking a change means editing the document and sending the new version. Replies go to {asker.split(' ')[0]} with it.</span>
            </section>
            <ol className="sl-asks">
              {list.map(({ ask: a, replies }, i) => (
                <li key={a.id} data-done={a.resolved_at ? '1' : '0'}>
                  <span className="sl-pin" data-mark={a.anchor?.mark ?? 'note'} aria-hidden="true">{a.anchor?.mark === 'question' ? '?' : i + 1}</span>
                  <div className="sl-ask">
                    <span className="sl-dim">Page {a.page ?? '?'} · {MARK_WORD[a.anchor?.mark ?? 'note']}{a.resolved_at ? ' · settled' : ''}</span>
                    <q>{a.body}</q>
                    {replies.map((r) => <p key={r.id} className="sl-reply"><b>{r.author_signer_id ? who.get(r.author_signer_id) ?? 'Signer' : 'You'}:</b> {r.body}</p>)}
                    {!a.resolved_at ? (
                      <div className="sl-reply-row">
                        <label className="sg-label sl-grow">Reply to {asker.split(' ')[0]}
                          <input className="sg-input" value={draft[a.id] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [a.id]: e.target.value }))} placeholder="Type your reply…" autoComplete="off" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void reply(a); } }} />
                        </label>
                        <button type="button" className="sg-btn is-quiet is-sm" disabled={busy === a.id || !(draft[a.id] ?? '').trim()} onClick={() => void reply(a)}>{busy === a.id ? 'Sending…' : 'Reply'}</button>
                        <button type="button" className="sg-btn is-quiet is-sm" disabled={busy === a.id} onClick={() => void settle(a, true)}>Keep As Is</button>
                      </div>
                    ) : <button type="button" className="sg-link" onClick={() => void settle(a, false)}>Reopen</button>}
                  </div>
                </li>
              ))}
            </ol>
            <div className="sl-acts sl-foot-acts">
              <button type="button" className="sg-btn is-ink" onClick={onEdit}>Edit Document and Resend</button>
              <span className="sl-dim">The signer gets the new version with a new link; the old one stops working.</span>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
