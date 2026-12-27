'use client';

// Settings → Email → Decline notices.
// Off until an owner turns drafts on. Auto-send is on the row and stays
// disabled: it runs only after send_approved is set on the workspace.

import React, { useEffect, useState } from 'react';
import { slopFindings } from '@/supabase/functions/_shared/no-ai-slop';
import {
  DEFAULT_DECLINE_BODY, DEFAULT_DECLINE_SUBJECT, renderDeclineEmail, type DeclineSettings,
} from '@/lib/underwrite-decline';
import { loadDeclineSettings, saveDeclineSettings } from '@/lib/underwrite-decline-write';

const card: React.CSSProperties = {
  background: 'var(--surface, #fff)', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '12px', padding: '16px 18px', marginBottom: '12px',
};
const label: React.CSSProperties = { display: 'block', fontSize: '11.5px', fontWeight: 500, color: 'var(--muted, #52525b)', marginBottom: '6px' };
const field: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '8px',
  background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', font: 'inherit', fontSize: '16px', padding: '8px 10px',
};
const btn: React.CSSProperties = {
  height: '32px', padding: '0 12px', borderRadius: '8px', border: '1px solid #0A8560', background: '#0A8560',
  color: '#fff', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer',
};

export function UnderwriteDeclineSettings({ workspaceId, admin, demo }: {
  workspaceId: number | null; admin: boolean; demo: boolean;
}) {
  const [saved, setSaved] = useState<DeclineSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [subject, setSubject] = useState(DEFAULT_DECLINE_SUBJECT);
  const [body, setBody] = useState(DEFAULT_DECLINE_BODY);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!workspaceId || demo) return;
    let live = true;
    void loadDeclineSettings(workspaceId).then((s) => {
      if (!live) return;
      setSaved(s);
      setEnabled(s.enabled);
      setSubject(s.subject);
      setBody(s.body);
    });
    return () => { live = false; };
  }, [workspaceId, demo]);

  const preview = renderDeclineEmail({
    subjectTemplate: subject,
    bodyTemplate: body,
    address: '1842 Maple Ave, Austin, TX',
    reason: 'The price is too far from what we can pay.',
    name: 'Pat Ruiz',
    company: 'Goldline',
  });
  const findings = slopFindings(`${subject}\n${body}`);
  const locked = !admin || demo || !workspaceId;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!workspaceId || !saved || locked) return;
    if (findings.length) {
      setNote({ ok: false, text: `The template reads like a form letter (${findings[0]?.pattern}). ${findings[0]?.fix}.` });
      return;
    }
    setBusy(true);
    const r = await saveDeclineSettings(workspaceId, saved, { enabled, subject, body });
    setBusy(false);
    setNote(r.ok
      ? { ok: true, text: enabled ? 'Saved. New declines draft a notice for review.' : 'Saved. Decline notices stay off.' }
      : { ok: false, text: r.message ?? 'Could not save.' });
    if (r.ok) setSaved({ ...saved, enabled, subject: subject.trim() || DEFAULT_DECLINE_SUBJECT, body: body.trim() || DEFAULT_DECLINE_BODY });
  }

  return (
    <form onSubmit={(e) => void save(e)}>
      <div style={card}>
        <fieldset style={{ border: 0, margin: 0, padding: 0 }} disabled={locked}>
          <legend style={{ fontSize: '13.5px', fontWeight: 650, color: 'var(--ink, #18181b)', padding: 0 }}>Send a notice</legend>
          <p style={{ margin: '6px 0 12px', fontSize: '12.5px', color: 'var(--muted, #52525b)', lineHeight: 1.5 }}>
            When a deal moves to Underwrite Declined, Clozr can write the submitter. It stays off until you turn drafts on. Portal deals, no-reply addresses, and a second note to the same person are skipped.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '13px', color: 'var(--ink, #18181b)' }}>
              <input type="radio" name="decline-mode" checked={!enabled} onChange={() => setEnabled(false)} style={{ marginTop: '2px' }} />
              <span><strong style={{ fontWeight: 650 }}>Off</strong><span style={{ display: 'block', color: 'var(--muted, #52525b)', fontSize: '12.5px' }}>Nothing is drafted or sent. The reason still goes on the deal.</span></span>
            </label>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '13px', color: 'var(--ink, #18181b)' }}>
              <input type="radio" name="decline-mode" checked={enabled} onChange={() => setEnabled(true)} style={{ marginTop: '2px' }} />
              <span><strong style={{ fontWeight: 650 }}>Draft for review</strong><span style={{ display: 'block', color: 'var(--muted, #52525b)', fontSize: '12.5px' }}>The notice sits on the deal. Someone sends it with one click, from their Gmail.</span></span>
            </label>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '13px', color: 'var(--muted, #52525b)' }}>
              <input type="radio" name="decline-auto" disabled checked={false} />
              <span>Send automatically<span style={{ display: 'block', fontSize: '12.5px' }}>Stays off until Sam approves this copy.</span></span>
            </label>
          </div>
        </fieldset>
      </div>
      <div style={card}>
        <label style={label} htmlFor="decline-subject">Subject</label>
        <input id="decline-subject" value={subject} disabled={locked} onChange={(e) => setSubject(e.target.value)} style={{ ...field, height: '36px' }} />
        <label style={{ ...label, marginTop: '12px' }} htmlFor="decline-body">Email</label>
        <textarea id="decline-body" value={body} disabled={locked} onChange={(e) => setBody(e.target.value)} rows={12} style={{ ...field, lineHeight: 1.5, minHeight: '220px' }} />
        <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--muted, #52525b)', lineHeight: 1.45 }}>
          Tokens: {'{{greeting}}'}, {'{{address}}'}, {'{{reason}}'}, {'{{note}}'}, {'{{first_name}}'}, {'{{name}}'}, {'{{company}}'}.
        </p>
        {findings.length ? (
          <p role="status" style={{ margin: '8px 0 0', fontSize: '12.5px', color: '#b91c1c' }}>{findings[0]?.pattern}: {findings[0]?.fix}.</p>
        ) : null}
      </div>
      <div style={card}>
        <div style={{ fontSize: '13.5px', fontWeight: 650, color: 'var(--ink, #18181b)' }}>Preview</div>
        <p style={{ margin: '4px 0 10px', fontSize: '12px', color: 'var(--muted, #52525b)' }}>1842 Maple Ave, with a sample reason and no personal note.</p>
        <div style={{ fontSize: '12.5px', fontWeight: 650, color: 'var(--ink, #18181b)', marginBottom: '8px' }}>{preview.subject}</div>
        <pre style={{ margin: 0, whiteSpace: 'pre-wrap', font: 'inherit', fontSize: '13px', lineHeight: 1.5, color: 'var(--ink-2, #27272a)' }}>{preview.text}</pre>
      </div>
      {note ? (
        <p role="status" style={{ margin: '0 0 12px', fontSize: '12.5px', color: note.ok ? 'var(--tx-green, #15803d)' : '#b91c1c' }}>{note.text}</p>
      ) : null}
      <button type="submit" disabled={locked || busy || findings.length > 0} style={{ ...btn, opacity: locked || busy || findings.length ? 0.55 : 1 }}>
        {busy ? 'Saving…' : 'Save decline notice'}
      </button>
      {locked ? <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--muted, #52525b)' }}>{demo ? 'This saves in a signed-in workspace.' : 'An owner or admin can change this.'}</p> : null}
    </form>
  );
}
