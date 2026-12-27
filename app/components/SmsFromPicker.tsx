// "From: (210) 555-0100 ▾" on every texting box. One choice for the whole CRM
// (lib/sms-from): change it here and the next text from any screen goes out on
// that line. Given `to`, the box names the line that contact was last texted
// on (what a text with no pick goes out from), and a pick made for one contact
// is let go when the box moves to another.
'use client';

import { lineText, useLineNames } from '@/lib/line-names';
import React, { useEffect, useState } from 'react';
import { formatPhone } from '@/lib/talkr';
import { toE164 } from '@/lib/talkr-web/time';
import { threadLineFor, useSmsFrom, useSmsLines } from '@/lib/sms-from';
import { sendsAsSelf } from '@/lib/thread-line';

export function SmsFromPicker({ compact, style, to }: { compact?: boolean; style?: React.CSSProperties; to?: string | null }) {
  const [from, setFrom] = useSmsFrom();
  const lines = useSmsLines();
  useLineNames();
  const e164 = to ? toE164(to) || null : null;
  const [thread, setThread] = useState<{ e164: string; line: string | null } | null>(null);
  useEffect(() => {
    if (!e164) return;
    // A line picked for the last contact is not this one's.
    setFrom(null);
    let on = true;
    void threadLineFor(e164).then((line) => { if (on) setThread({ e164, line }); });
    return () => { on = false; };
  }, [e164, setFrom]);
  if (!lines || lines.error || lines.lines.length === 0) return null;
  const def = lines.lines.find((n) => n.id === lines.defaultId);
  // The TC texts as herself (lib/thread-line), so the thread's line is not hers.
  const last = !sendsAsSelf() && thread && thread.e164 === e164 && thread.line
    ? lines.lines.find((n) => n.phone_e164 === thread.line) ?? null : null;
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: compact ? '11px' : '12px', color: 'var(--meta, #71717a)', minWidth: 0, ...style }}>
      <span style={{ fontWeight: 600, fontSize: compact ? '10px' : '10.5px' }}>From</span>
      <select
        value={from ?? ''}
        onChange={(e) => setFrom(e.target.value || null)}
        aria-label="Send texts from"
        title="Which of your lines the text goes out from"
        style={{ height: compact ? '24px' : '28px', maxWidth: '100%', minWidth: 0, border: '1px solid var(--divider, #e4e4e7)', borderRadius: '8px', padding: '0 6px', fontSize: compact ? '11.5px' : '12px', background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', fontFamily: 'inherit' }}
      >
        <option value="">{last ? `Last used · ${lineText(last)}` : def ? `My default · ${formatPhone(def.phone_e164)}` : 'My default line'}</option>
        {lines.lines.map((n) => (
          <option key={n.id} value={n.id}>{lineText(n)}</option>
        ))}
      </select>
    </label>
  );
}
