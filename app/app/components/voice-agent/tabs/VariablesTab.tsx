// AI Agent, Variables: every {{name}} the agent's prompts and flow use, where
// each one gets its value on a call, and the value a test uses. Built-in
// variables are filled by CLOZR on every call; your own are mapped to a seller
// field or given a fixed value here.
'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Plus } from '@/lib/icons';
import { MAX_CUSTOM_VARIABLES, VARIABLE_SOURCES, type CustomVariable } from '@/lib/voice-agent';
import { PROMPT_VARIABLES, fieldId, removeAt, settingsTexts } from '@/lib/voice-agent-console';
import { flowTexts, variablesIn } from '@/lib/voice-agent-flow-layout';
import type { Flow } from '@/supabase/functions/_shared/voice-agent-flow';
import { Badge, Banner, Empty, Section, ghost, input, linkBtn, mono, INK, MUTED, RED } from '../kit';
import { X } from '@/lib/icons';
import type { TabCtx } from '../types';

const BUILT_IN = new Map(PROMPT_VARIABLES.map((v) => [v.name, v]));
const NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;
const select: React.CSSProperties = { ...input, paddingRight: 28 };
const th: React.CSSProperties = { textAlign: 'left', fontSize: 11.5, fontWeight: 600, color: MUTED, padding: '0 10px 6px 0' };
const td: React.CSSProperties = { padding: '8px 10px 8px 0', borderTop: '1px solid var(--divider-2, #f0f0f1)', fontSize: 12.5, color: INK, verticalAlign: 'top' };

export function VariablesTab({ form, canEdit, api, agentKey, goTo }: TabCtx) {
  const { draft, errors, set } = form;
  const mine = draft.variables;
  const off = !canEdit;
  // The flow is saved apart from the settings, so it is read here to find the variables it uses.
  const [flow, setFlow] = useState<{ key: string; flow: Flow | null } | null>(null);
  useEffect(() => {
    let live = true;
    void api.flowGet(agentKey).then((r) => { if (live) setFlow({ key: agentKey, flow: r.ok ? r.data.flow : null }); });
    return () => { live = false; };
  }, [api, agentKey]);
  const flowNow = flow?.key === agentKey ? flow.flow : null;
  const extracted = useMemo(() => new Set((flowNow?.nodes ?? []).flatMap((n) => (n.settings.variables ?? []).map((v) => v.name))), [flowNow]);

  const used = useMemo(() => variablesIn([...settingsTexts(draft), ...flowTexts(flowNow)]), [draft, flowNow]);
  const names = new Set(mine.map((v) => v.name));
  const unknown = used.filter((n) => !BUILT_IN.has(n) && !names.has(n) && !extracted.has(n) && !n.startsWith('system__'));
  const put = (i: number, patch: Partial<CustomVariable>) => set(['variables'], mine.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  const add = (name = '') => set(['variables'], [...mine, { name, source: 'fixed', test: '' }]);
  const bad = Object.entries(errors).filter(([k]) => k.startsWith('variables')).map(([, v]) => v);

  return (
    <>
      <Section id="va-variables-used" title="Variables in use" description="Every {{name}} found in this agent's script, rules, knowledge and flow.">
        {unknown.length ? (
          <div style={{ marginBottom: 12 }}>
            <Banner tone="warn">
              {unknown.length === 1 ? 'One variable has' : `${unknown.length} variables have`} nothing behind {unknown.length === 1 ? 'it' : 'them'}: {unknown.map((n) => `{{${n}}}`).join(', ')}. On a call the braces are dropped and the name is read out. Add {unknown.length === 1 ? 'it' : 'them'} below or fix the spelling.
            </Banner>
          </div>
        ) : null}
        {used.length === 0 ? <Empty title="No variables yet">Type a name in double curly braces in the script or a flow step, like {'{{first_name}}'}, and it shows up here.</Empty> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 460 }}>
              <thead><tr><th scope="col" style={th}>Variable</th><th scope="col" style={th}>Filled from</th><th scope="col" style={th}>What it holds</th></tr></thead>
              <tbody>
                {used.map((n) => {
                  const b = BUILT_IN.get(n); const m = mine.find((v) => v.name === n);
                  return (
                    <tr key={n}>
                      <td style={td}><code style={mono}>{`{{${n}}}`}</code></td>
                      <td style={td}>
                        {b ? <Badge tone="grey">CLOZR, every call</Badge> : m ? <Badge tone="green">{VARIABLE_SOURCES.find((s) => s.id === m.source)?.label ?? m.source}</Badge>
                          : extracted.has(n) ? <Badge tone="indigo">A flow step</Badge> : n.startsWith('system__') ? <Badge tone="grey">ElevenLabs</Badge>
                            : canEdit ? <button type="button" className="va-btn" style={linkBtn} onClick={() => add(n)}>Add it</button> : <Badge tone="amber">Nothing</Badge>}
                      </td>
                      <td style={{ ...td, color: 'var(--muted, #52525b)' }}>{b ? b.hint : m ? (m.source === 'fixed' ? `Always "${m.test}"` : `Test value: ${m.test || 'none'}`) : extracted.has(n) ? 'Taken from the conversation by an Extract variable step.' : n.startsWith('system__') ? 'Set by ElevenLabs on each call.' : 'Not filled by anything yet.'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="va-variables" title="Your variables" description="Names you can use in the script and the flow, on top of the built-in ones."
        aside={canEdit && mine.length < MAX_CUSTOM_VARIABLES ? <button type="button" className="va-btn va-ghost" style={ghost} onClick={() => add()}><Plus size={14} aria-hidden="true" /> Add a variable</button> : undefined}>
        {bad.length ? <p role="alert" style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--tx-red, #b91c1c)' }}>{bad.join(' ')}</p> : null}
        {mine.length === 0 ? <Empty title="None yet">Add one to bring a seller field into the conversation, such as their timeline, or a fixed value like your office hours.</Empty> : (
          <div style={{ display: 'grid', gap: 10 }}>
            {mine.map((v, i) => {
              const base = fieldId(`variables[${i}]`);
              const clash = BUILT_IN.has(v.name) ? 'CLOZR already fills a variable with this name.' : mine.findIndex((o) => o.name === v.name) !== i ? 'This name is used twice.' : v.name && !NAME_RE.test(v.name) ? 'Lowercase letters, digits and underscores, starting with a letter.' : null;
              return (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr)) 28px', gap: 8, alignItems: 'end' }}>
                  <label style={{ display: 'grid', gap: 4, fontSize: 11.5, fontWeight: 600, color: MUTED }}>Name
                    <input id={`${base}-name`} className="va-field" style={{ ...input, ...(clash ? { border: '1px solid #f87171' } : {}) }} value={v.name} disabled={off} maxLength={40} spellCheck={false} autoComplete="off" aria-invalid={!!clash} aria-describedby={clash ? `${base}-err` : undefined}
                      onChange={(e) => put(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
                  </label>
                  <label style={{ display: 'grid', gap: 4, fontSize: 11.5, fontWeight: 600, color: MUTED }}>Filled from
                    <select id={`${base}-source`} className="va-field" style={select} value={v.source} disabled={off} onChange={(e) => put(i, { source: e.target.value })}>
                      {VARIABLE_SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </select>
                  </label>
                  <label style={{ display: 'grid', gap: 4, fontSize: 11.5, fontWeight: 600, color: MUTED }}>{v.source === 'fixed' ? 'Value' : 'Test value'}
                    <input id={`${base}-test`} className="va-field" style={input} value={v.test} disabled={off} maxLength={200} autoComplete="off" onChange={(e) => put(i, { test: e.target.value })} />
                  </label>
                  {canEdit ? (
                    <button type="button" className="va-btn va-ghost" aria-label={`Remove ${v.name || `variable ${i + 1}`}`} onClick={() => set(['variables'], removeAt(mine, i))}
                      style={{ display: 'grid', placeItems: 'center', width: 28, height: 36, borderRadius: 7, border: 0, background: 'transparent', color: RED, cursor: 'pointer', padding: 0 }}><X size={15} aria-hidden="true" /></button>
                  ) : <span />}
                  {clash ? <p id={`${base}-err`} role="alert" style={{ gridColumn: '1 / -1', margin: 0, fontSize: 12, color: 'var(--tx-red, #b91c1c)' }}>{clash}</p> : null}
                </div>
              );
            })}
          </div>
        )}
        <p style={{ margin: '10px 0 0', fontSize: 12, color: MUTED, lineHeight: 1.5 }}>
          On a real call a seller field is read from the seller on the line, and is empty for a buyer or an unknown caller. A test call and a test chat use the test value. {mine.length} of {MAX_CUSTOM_VARIABLES}.
        </p>
      </Section>

      <Section id="va-variables-builtin" title="Built-in variables" description="CLOZR fills these on every call. Use them anywhere a prompt is written.">
        <details>
          <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: INK }}>Show all {PROMPT_VARIABLES.length}</summary>
          <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(150px, max-content) 1fr', gap: '6px 14px', margin: '10px 0 0' }}>
            {PROMPT_VARIABLES.map((v) => (
              <React.Fragment key={v.name}>
                <dt><code style={mono}>{`{{${v.name}}}`}</code></dt>
                <dd style={{ margin: 0, fontSize: 12.5, color: 'var(--muted, #52525b)' }}>{v.hint}</dd>
              </React.Fragment>
            ))}
          </dl>
        </details>
        <p style={{ margin: '10px 0 0', fontSize: 12, color: MUTED }}>Variables a flow takes from the conversation are set on an Extract variable step. <button type="button" className="va-btn" style={linkBtn} onClick={() => goTo('flow')}>Open the flow</button></p>
      </Section>
    </>
  );
}
