// AI Agent, After the call: the fields the agent fills in once a call ends
// (ElevenLabs data collection), and where the results go. The built-in fields
// drive the record (disposition, stage, callback task); added ones are kept on
// the call and written to the timeline.
'use client';

import React from 'react';
import { Plus } from '@/lib/icons';
import { MAX_ANALYSIS_FIELDS, type AnalysisField, type AnalysisType } from '@/lib/voice-agent';
import { fieldId, moveItem, removeAt, uniqueId } from '@/lib/voice-agent-console';
import { defaultAnalysisFields } from '@/supabase/functions/_shared/voice-agent-analysis';
import { AreaField, Badge, ChipList, CopyButton, Empty, Field, ItemControls, Section, Segmented, Switch, TextField, ghost, grid, mono, MUTED } from '../kit';
import type { TabCtx } from '../types';

const BUILT_IN = new Set(defaultAnalysisFields().map((f) => f.key));
const inset: React.CSSProperties = { border: '1px solid var(--inset-line)', borderRadius: 10, padding: '12px 14px', background: 'var(--inset)', boxShadow: 'var(--elev-inset)' };

export function AnalysisTab({ form, canEdit, detail }: TabCtx) {
  const { draft, errors, set } = form;
  const fields = draft.analysis.fields;
  const off = !canEdit;
  const put = (i: number, patch: Partial<AnalysisField>) => set(['analysis', 'fields'], fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const add = () => set(['analysis', 'fields'], [...fields, { key: uniqueId('field', fields.map((f) => f.key)), label: '', type: 'text', description: '', options: [], enabled: true }]);
  const bad = Object.entries(errors).filter(([k]) => k.startsWith('analysis')).map(([, v]) => v);

  return (
    <>
      <Section id="va-analysis" title="Post-call analysis" description="What the agent fills in once a call ends. Results land on the seller, the timeline and the call log."
        aside={canEdit && fields.length < MAX_ANALYSIS_FIELDS ? <button type="button" className="va-btn va-ghost" style={ghost} onClick={add}><Plus size={14} aria-hidden="true" /> Add a field</button> : undefined}>
        {bad.length ? <p role="alert" style={{ margin: '0 0 10px', fontSize: 12.5, color: 'var(--tx-red, #b91c1c)' }}>{bad.join(' ')}</p> : null}
        {fields.length === 0 ? (
          <Empty title="No fields">
            Without fields, calls are still stored with their transcript and summary, and nothing is written to the record.
            {canEdit ? <> <button type="button" className="va-btn va-ghost" style={{ ...ghost, marginTop: 8 }} onClick={() => set(['analysis', 'fields'], defaultAnalysisFields())}>Restore the built-in fields</button></> : null}
          </Empty>
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {fields.map((f, i) => {
              const base = `analysis.fields[${f.key}]`;
              const builtIn = BUILT_IN.has(f.key);
              return (
                <div key={i} id={fieldId(base)} style={{ ...inset, opacity: f.enabled ? 1 : 0.72 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                    <span style={{ flex: '1 1 140px', minWidth: 0, fontSize: 13, fontWeight: 600, color: 'var(--ink, #18181b)' }}>{f.label || f.key}</span>
                    {builtIn ? <Badge tone="grey">Built in</Badge> : null}
                    <Switch label={`Collect ${f.label || f.key}`} on={f.enabled} disabled={off} onChange={(v) => put(i, { enabled: v })} />
                    {canEdit ? <ItemControls i={i} count={fields.length} what={f.label || f.key} onMove={(d) => set(['analysis', 'fields'], moveItem(fields, i, d))} onRemove={() => set(['analysis', 'fields'], removeAt(fields, i))} /> : null}
                  </div>
                  <div style={grid(200)}>
                    <Field label="Label" htmlFor={fieldId(`${base}.label`)}>
                      <TextField id={fieldId(`${base}.label`)} value={f.label} disabled={off} maxLength={60} onChange={(v) => put(i, { label: v })} />
                    </Field>
                    <Field label="Key" htmlFor={fieldId(`${base}.key`)} hint={builtIn ? 'Built-in keys are fixed: the record is updated from them.' : 'Lowercase letters, digits and underscores.'}>
                      <TextField id={fieldId(`${base}.key`)} value={f.key} disabled={off || builtIn} maxLength={40} onChange={(v) => put(i, { key: v.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
                    </Field>
                  </div>
                  <div style={{ marginTop: 10 }}>
                    <Segmented<AnalysisType> id={fieldId(`${base}.type`)} label="Field type" value={f.type} disabled={off || builtIn} onChange={(v) => put(i, { type: v })}
                      options={[{ id: 'selector', label: 'Selector' }, { id: 'text', label: 'Text' }, { id: 'yes_no', label: 'Yes or no' }]} />
                  </div>
                  {f.type === 'selector' ? (
                    <div style={{ marginTop: 10 }}>
                      <span style={{ display: 'block', fontSize: 11.5, color: MUTED, fontWeight: 600, marginBottom: 6 }}>Options, most important first</span>
                      <ChipList id={fieldId(`${base}.options`)} label={`Options for ${f.label || f.key}`} items={f.options} disabled={off || builtIn} max={20} placeholder="option_name"
                        add={(list, t) => { const v = t.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, ''); return v && !list.includes(v) ? [...list, v] : list; }}
                        onChange={(options) => put(i, { options })} />
                      {builtIn ? <p style={{ margin: '6px 0 0', fontSize: 12, color: MUTED }}>These options are fixed: stage moves and tasks depend on them.</p> : null}
                    </div>
                  ) : null}
                  <div style={{ marginTop: 10 }}>
                    <Field label="What to extract" htmlFor={fieldId(`${base}.description`)} hint="Read by the model that fills the field. Say exactly what counts and what to leave empty.">
                      <AreaField id={fieldId(`${base}.description`)} value={f.description} rows={2} max={1000} disabled={off} onChange={(v) => put(i, { description: v })} />
                    </Field>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p style={{ margin: '10px 0 0', fontSize: 12, color: MUTED, lineHeight: 1.5 }}>{fields.length} of {MAX_ANALYSIS_FIELDS}. A field with no description is refused when you save. Changes apply to calls placed after the next publish.</p>
      </Section>

      <Section id="va-analysis-webhook" title="Where results are sent" description="ElevenLabs posts each finished call here, signed. CLOZR stores the call, fills these fields and updates the record.">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <code style={{ ...mono, flex: '1 1 260px', minWidth: 0 }}>{detail.webhook_urls.post_call}</code>
          <CopyButton value={detail.webhook_urls.post_call} label="Copy URL" />
          <Badge tone={detail.checks.post_call_webhook ? 'green' : 'amber'}>{detail.checks.post_call_webhook ? 'Connected' : 'Set on publish'}</Badge>
        </div>
      </Section>
    </>
  );
}
