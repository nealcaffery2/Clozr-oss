// Prompt packs: short guideline blocks switched on per agent and added to its
// prompt (server: _shared/voice-agent-packs.ts). Each shows what it adds and
// about how many tokens it costs, since a longer prompt is a slower reply.
'use client';

import React, { useState } from 'react';
import { PACKS, PACK_GROUPS, PACK_GROUP_LABEL, packTokens } from '@/supabase/functions/_shared/voice-agent-packs';
import { Section, SettingRow, Switch, linkBtn, MUTED } from './kit';
import type { TabCtx } from './types';

export function PromptPacks({ form, canEdit }: TabCtx) {
  const on = form.draft.packs;
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (id: string, v: boolean) => form.set(['packs'], PACKS.filter((p) => (p.id === id ? v : on.includes(p.id))).map((p) => p.id));
  const total = PACKS.filter((p) => on.includes(p.id)).reduce((n, p) => n + packTokens(p), 0);
  return (
    <Section id="va-packs" title="Prompt packs" description="Habits you can switch on. Each adds a short block to the prompt, after the script."
      aside={<span style={{ fontSize: 12, color: MUTED, fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>{on.length} on, about {total} tokens</span>}>
      {PACK_GROUPS.map((g, gi) => (
        <div key={g} style={{ marginTop: gi ? 16 : 0 }}>
          <h3 style={{ margin: '0 0 2px', fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2, #27272a)' }}>{PACK_GROUP_LABEL[g]}</h3>
          {PACKS.filter((p) => p.group === g).map((p, i) => (
            <div key={p.id}>
              <SettingRow first={i === 0} title={p.title}
                help={<>{p.summary} <span style={{ fontVariantNumeric: 'tabular-nums' }}>About {packTokens(p)} tokens.</span> <button type="button" className="va-btn" style={{ ...linkBtn, fontSize: 12 }} aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Hide the text' : 'Read the text'}</button></>}>
                <Switch label={p.title} on={on.includes(p.id)} disabled={!canEdit} onChange={(v) => toggle(p.id, v)} />
              </SettingRow>
              {open === p.id ? <p style={{ margin: '0 0 10px', padding: '10px 12px', borderRadius: 8, background: 'var(--inset, #eef1f6)', border: '1px solid var(--inset-line, #dde3ec)', fontSize: 12.5, lineHeight: 1.55, color: 'var(--ink-3, #3f3f46)', maxWidth: '75ch' }}>{p.body}</p> : null}
            </div>
          ))}
        </div>
      ))}
      <p style={{ margin: '12px 0 0', fontSize: 12, color: MUTED, lineHeight: 1.5 }}>The rules that cannot be switched off (honoring a stop request, saying it is an AI when asked) are not packs and stay on.</p>
    </Section>
  );
}
