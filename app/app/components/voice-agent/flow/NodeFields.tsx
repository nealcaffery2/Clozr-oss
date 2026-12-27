// One flow node's fields: title, type, what it says, its per-type settings and
// the routes out of it. The list editor renders one per step; the canvas renders
// the selected node's in its side panel. Only settings ElevenLabs can act on are
// shown for a node (skip response and block interruptions on static text,
// knowledge and examples on a prompt), so nothing here is a switch that does nothing.
'use client';

import React from 'react';
import { Plus, X } from '@/lib/icons';
import { moveRoute, routesFrom } from '@/lib/voice-agent-flow-layout';
import { FLOW_LIMITS, NODE_LABEL, NODE_TYPES, type Flow, type FlowNode, type FlowVariable, type NodeSettings, type NodeType } from '@/supabase/functions/_shared/voice-agent-flow';
import { AreaField, Field, ItemControls, Segmented, SettingRow, Switch, TextField, ghost, grid, input, MUTED, RED } from '../kit';

export const FLOW_TOOLS: { id: string; label: string }[] = [
  { id: 'book_appointment', label: 'Book an appointment' }, { id: 'save_qualification', label: 'Save what was learned' },
  { id: 'mark_do_not_contact', label: 'Mark do not contact' }, { id: 'lead_context', label: 'Look up the caller' },
];
const HAS_BODY: NodeType[] = ['conversation', 'end', 'agent_transfer'];
const BODY_HINT: Partial<Record<NodeType, string>> = {
  conversation: 'What the agent is trying to get done on this step. It still follows its own script, rules and tools.',
  end: 'Optional. What the agent says before it hangs up.',
  agent_transfer: 'Optional. With static text, the line said before the hand-off.',
};
export const select: React.CSSProperties = { ...input, paddingRight: 28 };
const small: React.CSSProperties = { margin: 0, fontSize: 12, color: MUTED, lineHeight: 1.5 };
const label: React.CSSProperties = { display: 'block', fontSize: 11.5, color: MUTED, fontWeight: 600, marginBottom: 6 };
const iconBtn: React.CSSProperties = { display: 'grid', placeItems: 'center', width: 28, height: 28, borderRadius: 7, border: 0, background: 'transparent', color: RED, cursor: 'pointer', padding: 0, flex: 'none' };

export function NodeFields({ flow, index, edit, off, canEdit, narrow }: {
  flow: Flow; index: number; edit: (fn: (f: Flow) => Flow) => void; off: boolean; canEdit: boolean;
  /** The canvas side panel: fields stack in one column. */
  narrow?: boolean;
}) {
  const n = flow.nodes[index];
  if (!n) return null;
  const id = `va-flow-${n.key}`;
  const setNode = (patch: Partial<FlowNode>) => edit((f) => ({ ...f, nodes: f.nodes.map((x) => (x.key === n.key ? { ...x, ...patch } : x)) }));
  const setSettings = (patch: NodeSettings) => edit((f) => ({ ...f, nodes: f.nodes.map((x) => (x.key === n.key ? { ...x, settings: { ...x.settings, ...patch } } : x)) }));
  const routes = routesFrom(flow, n.key);
  const others = flow.nodes.filter((o) => o.key !== n.key);
  const isTool = n.type === 'function' || n.type === 'sms' || n.type === 'email';
  const prompt = n.type === 'conversation' && n.instruction === 'prompt';
  const staticLine = n.type === 'conversation' && n.instruction === 'static';

  return (
    <>
      <div style={narrow ? { display: 'grid', gap: 12 } : grid(220)}>
        <Field label="Title" htmlFor={`${id}-title`}>
          <TextField id={`${id}-title`} value={n.title} disabled={off} maxLength={FLOW_LIMITS.title} onChange={(v) => setNode({ title: v })} />
        </Field>
        <Field label="Type" htmlFor={`${id}-type`}>
          <select id={`${id}-type`} className="va-field" style={select} value={n.type} disabled={off}
            onChange={(e) => setNode({ type: e.target.value as NodeType, settings: { global: n.settings.global, global_condition: n.settings.global_condition, x: n.settings.x, y: n.settings.y } })}>
            {NODE_TYPES.map((t) => <option key={t} value={t}>{NODE_LABEL[t]}</option>)}
          </select>
        </Field>
      </div>

      {HAS_BODY.includes(n.type) ? (
        <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
          <Segmented<'prompt' | 'static'> id={`${id}-instruction`} label="How the agent uses the text" value={n.instruction} disabled={off} onChange={(v) => setNode({ instruction: v })}
            options={[{ id: 'prompt', label: 'Prompt' }, { id: 'static', label: 'Static text' }]} />
          <Field label={n.instruction === 'static' ? 'Said word for word' : 'Prompt'} htmlFor={`${id}-body`} hint={BODY_HINT[n.type]}>
            <AreaField id={`${id}-body`} value={n.body} rows={n.instruction === 'static' ? 2 : narrow ? 8 : 5} max={FLOW_LIMITS.body} disabled={off} onChange={(v) => setNode({ body: v })} />
          </Field>
        </div>
      ) : null}

      {prompt ? (
        <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
          <Field label="Knowledge for this step" htmlFor={`${id}-knowledge`} hint="Optional. Facts the agent may use here and nowhere else, one per line.">
            <AreaField id={`${id}-knowledge`} value={n.settings.knowledge ?? ''} rows={2} max={FLOW_LIMITS.knowledge} disabled={off} onChange={(v) => setSettings({ knowledge: v })} />
          </Field>
          <Field label="Example conversation" htmlFor={`${id}-examples`} hint="Optional. A short sample of this step going well. The agent treats it as a guide, not a script.">
            <AreaField id={`${id}-examples`} value={n.settings.examples ?? ''} rows={2} max={FLOW_LIMITS.examples} disabled={off} onChange={(v) => setSettings({ examples: v })} />
          </Field>
        </div>
      ) : null}

      {n.type === 'extract_variable' ? <Variables id={id} value={n.settings.variables ?? []} disabled={off} onChange={(variables) => setSettings({ variables })} /> : null}

      {isTool ? (
        <div style={{ marginTop: 12, maxWidth: 420 }}>
          <Field label="Tool" htmlFor={`${id}-tool`} hint={n.type === 'function' ? 'It must be switched on under Tools.' : 'Agents have no built-in send tool yet. Enter an ElevenLabs tool id that sends it.'}>
            {n.type === 'function' ? (
              <select id={`${id}-tool`} className="va-field" style={select} value={FLOW_TOOLS.some((t) => t.id === n.settings.tool) ? n.settings.tool : ''} disabled={off} onChange={(e) => setSettings({ tool: e.target.value })}>
                <option value="">Pick a tool</option>
                {FLOW_TOOLS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            ) : <TextField id={`${id}-tool`} value={n.settings.tool ?? ''} disabled={off} placeholder="tool_..." onChange={(v) => setSettings({ tool: v })} />}
          </Field>
        </div>
      ) : null}

      {n.type === 'call_transfer' ? (
        <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
          <Segmented<'rep' | 'number'> id={`${id}-to`} label="Transfer to" value={n.settings.transfer_to ?? 'rep'} disabled={off} onChange={(v) => setSettings({ transfer_to: v })}
            options={[{ id: 'rep', label: 'The rep on the lead' }, { id: 'number', label: 'A number' }]} />
          {n.settings.transfer_to === 'number' ? (
            <div style={{ maxWidth: 260 }}>
              <Field label="Number" htmlFor={`${id}-number`}>
                <TextField id={`${id}-number`} value={n.settings.number ?? ''} disabled={off} type="tel" inputMode="tel" autoComplete="off" placeholder="+15125550100" onChange={(v) => setSettings({ number: v })} />
              </Field>
            </div>
          ) : null}
          <Segmented<'warm' | 'cold'> id={`${id}-mode`} label="Transfer type" value={n.settings.transfer_mode ?? 'warm'} disabled={off} onChange={(v) => setSettings({ transfer_mode: v })}
            options={[{ id: 'warm', label: 'Warm' }, { id: 'cold', label: 'Cold' }]} />
          <p style={small}>A route out of this step is where the call goes if the transfer does not connect.</p>
        </div>
      ) : null}

      {n.type === 'agent_transfer' ? (
        <div style={{ marginTop: 12, maxWidth: 320 }}>
          <Field label="Agent key" htmlFor={`${id}-agent`} hint="The key of another published agent in this workspace, such as acquisitions.">
            <TextField id={`${id}-agent`} value={n.settings.agent_key ?? ''} disabled={off} placeholder="acquisitions" onChange={(v) => setSettings({ agent_key: v })} />
          </Field>
        </div>
      ) : null}

      {n.type === 'end' ? (
        <div style={{ marginTop: 12 }}>
          <Segmented<'success' | 'failure'> id={`${id}-outcome`} label="Counts as" value={n.settings.outcome ?? 'success'} disabled={off} onChange={(v) => setSettings({ outcome: v })}
            options={[{ id: 'success', label: 'A good ending' }, { id: 'failure', label: 'A bad ending' }]} />
        </div>
      ) : null}

      {n.type !== 'logic_split' && n.type !== 'end' ? (
        <div style={{ marginTop: 6 }}>
          <SettingRow title="Global step" help="The call can come here from any conversation step when the condition is met, with no route drawn to it.">
            <Switch label={`${n.title}: global step`} on={!!n.settings.global} disabled={off} onChange={(v) => setSettings({ global: v })} />
          </SettingRow>
          {n.settings.global ? (
            <div style={{ paddingBottom: 6 }}>
              <Field label="When the call comes here" htmlFor={`${id}-global`}>
                <TextField id={`${id}-global`} value={n.settings.global_condition ?? ''} disabled={off} maxLength={FLOW_LIMITS.condition} placeholder="The caller asks us to stop calling" onChange={(v) => setSettings({ global_condition: v })} />
              </Field>
            </div>
          ) : null}
          {staticLine ? (
            <>
              <SettingRow title="Block interruptions" help="The caller cannot cut in while this line is said.">
                <Switch label={`${n.title}: block interruptions`} on={!!n.settings.block_interruptions} disabled={off} onChange={(v) => setSettings({ block_interruptions: v })} />
              </SettingRow>
              <SettingRow title="Skip response" help="Say the line and move straight to the next step without waiting for an answer.">
                <Switch label={`${n.title}: skip response`} on={!!n.settings.skip_response} disabled={off} onChange={(v) => setSettings({ skip_response: v })} />
              </SettingRow>
            </>
          ) : null}
        </div>
      ) : null}

      {n.type !== 'end' ? (
        <div style={{ marginTop: 12 }}>
          <span style={label}>Routes out of this step, tried in this order</span>
          {routes.length === 0 ? <p style={small}>None. {n.type === 'conversation' ? 'A call that reaches this step stays on it until it ends.' : 'Add one so the call has somewhere to go.'}</p> : (
            <div style={{ display: 'grid', gap: 8 }}>
              {routes.map(({ r, at }, k) => (
                <div key={at} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <input aria-label={`${n.title}, route ${k + 1}: when`} className="va-field" style={{ ...input, flex: '3 1 200px', minWidth: 0 }} value={r.condition} disabled={off} maxLength={FLOW_LIMITS.condition} autoComplete="off"
                    placeholder={isTool ? 'success, failed, or leave empty for always' : 'When this happens (leave empty for always)'}
                    onChange={(e) => edit((f) => ({ ...f, routes: f.routes.map((x, j) => (j === at ? { ...x, condition: e.target.value } : x)) }))} />
                  <select aria-label={`${n.title}, route ${k + 1}: go to`} className="va-field" style={{ ...select, flex: '2 1 150px', minWidth: 0 }} value={r.to} disabled={off}
                    onChange={(e) => edit((f) => ({ ...f, routes: f.routes.map((x, j) => (j === at ? { ...x, to: e.target.value } : x)) }))}>
                    {others.map((o) => <option key={o.key} value={o.key}>{o.title}</option>)}
                  </select>
                  {canEdit ? <ItemControls i={k} count={routes.length} what={`route ${k + 1} of ${n.title}`} onMove={(d) => edit((f) => moveRoute(f, at, d))} onRemove={() => edit((f) => ({ ...f, routes: f.routes.filter((_, j) => j !== at) }))} /> : null}
                </div>
              ))}
            </div>
          )}
          {canEdit && others.length && flow.routes.length < FLOW_LIMITS.routes ? (
            <button type="button" className="va-btn va-ghost" style={{ ...ghost, marginTop: 8 }} disabled={off} onClick={() => edit((f) => ({ ...f, routes: [...f.routes, { from: n.key, to: others[0]!.key, condition: '' }] }))}>
              <Plus size={14} aria-hidden="true" /> Add a route
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function Variables({ id, value, disabled, onChange }: { id: string; value: FlowVariable[]; disabled: boolean; onChange: (v: FlowVariable[]) => void }) {
  const set = (i: number, patch: Partial<FlowVariable>) => onChange(value.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  return (
    <div style={{ marginTop: 12 }}>
      <span style={label}>Variables to take from the call</span>
      <div style={{ display: 'grid', gap: 8 }}>
        {value.map((v, i) => (
          <div key={i} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <input aria-label={`Variable ${i + 1} name`} className="va-field" style={{ ...input, flex: '1 1 140px', minWidth: 0 }} value={v.name} disabled={disabled} maxLength={40} placeholder="asking_price" spellCheck={false} autoComplete="off"
              onChange={(e) => set(i, { name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} />
            <select aria-label={`Variable ${i + 1} type`} className="va-field" style={{ ...select, flex: '0 1 120px' }} value={v.type} disabled={disabled} onChange={(e) => set(i, { type: e.target.value as FlowVariable['type'] })}>
              <option value="string">Text</option><option value="number">Number</option><option value="boolean">Yes or no</option>
            </select>
            <input aria-label={`Variable ${i + 1}: what to take`} className="va-field" style={{ ...input, flex: '3 1 200px', minWidth: 0 }} value={v.description} disabled={disabled} maxLength={300} placeholder="The price they said they want"
              onChange={(e) => set(i, { description: e.target.value })} />
            <button type="button" className="va-btn va-ghost" aria-label={`Remove variable ${i + 1}`} disabled={disabled} onClick={() => onChange(value.filter((_, j) => j !== i))} style={iconBtn}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="va-btn va-ghost" style={{ ...ghost, marginTop: 8 }} disabled={disabled || value.length >= FLOW_LIMITS.variables} onClick={() => onChange([...value, { name: `${id.replace(/^va-flow-/, '')}_${value.length + 1}`.slice(0, 40), type: 'string', description: '' }])}>
        <Plus size={14} aria-hidden="true" /> Add a variable
      </button>
    </div>
  );
}
