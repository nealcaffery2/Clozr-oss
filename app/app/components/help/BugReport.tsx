'use client';

/**
 * Report a bug: the button in the floating stack (desk) and the top bar
 * (phone). What broke, plus screenshots (pick, drop or paste), goes to
 * bug_reports; the 7am/7pm bug sweep reads and fixes them.
 */

import React, { useEffect, useRef, useState } from 'react';
import { sendBugReport } from '@/lib/bug-report';
import { Bug, X } from '@/lib/icons';

export function BugReportDialog({ screen, onClose }: { screen: string | null; onClose: () => void }) {
  const [body, setBody] = useState('');
  const [shots, setShots] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const text = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { text.current?.focus(); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const add = (files: FileList | File[] | null) => {
    const imgs = Array.from(files ?? []).filter((f) => f.type.startsWith('image/'));
    if (imgs.length) setShots((s) => [...s, ...imgs].slice(0, 6));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const r = await sendBugReport({ body, screen, shots });
    setBusy(false);
    if (r.ok) setSent(true);
    else setErr(r.message);
  };

  return (
    <div className="bug-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="bug-title" className="bug-modal" onPaste={(e) => add(Array.from(e.clipboardData.files))}>
        <div className="bug-head">
          <h2 id="bug-title"><Bug size={18} aria-hidden /> Report a bug</h2>
          <button type="button" className="bug-x" onClick={onClose} aria-label="Close"><X size={16} aria-hidden /></button>
        </div>
        {sent ? (
          <div className="bug-done">
            <p>Sent. It gets picked up in the next bug sweep (7am or 7pm).</p>
            <button type="button" className="bug-send" onClick={onClose}>Done</button>
          </div>
        ) : (
          <form onSubmit={submit}>
            <label htmlFor="bug-body" className="bug-label">What happened, and what did you expect?</label>
            <textarea
              id="bug-body" ref={text} name="body" value={body} onChange={(e) => setBody(e.target.value)} rows={5} maxLength={5000}
              placeholder="I clicked Send on a text in the Inbox and nothing happened…" className="bug-text"
            />
            <div className="bug-drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }}>
              <label className="bug-pick">
                Add screenshot
                <input type="file" accept="image/*" multiple onChange={(e) => { add(e.target.files); e.target.value = ''; }} hidden />
              </label>
              <span>or drop / paste an image</span>
            </div>
            {shots.length > 0 && (
              <ul className="bug-shots">
                {shots.map((f, i) => (
                  <li key={i}>
                    <span>{f.name || `screenshot-${i + 1}.png`}</span>
                    <button type="button" onClick={() => setShots((s) => s.filter((_, j) => j !== i))} aria-label={`Remove ${f.name || 'screenshot'}`}>
                      <X size={12} aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {err && <p className="bug-err" role="alert">{err}</p>}
            <div className="bug-foot">
              <button type="button" className="bug-cancel" onClick={onClose}>Cancel</button>
              <button type="submit" className="bug-send" disabled={busy || !body.trim()}>{busy ? 'Sending…' : 'Send'}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
