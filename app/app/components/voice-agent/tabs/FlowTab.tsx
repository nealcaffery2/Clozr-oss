// AI Agent, Flow: the call as nodes with routes between them, on a canvas or as
// a list (the same flow, two views). A node adds its goal on top of the agent's
// own prompt; a route is a plain-English condition and the node it leads to.
// The same JSON is what Import reads and Export writes. The flow is saved on
// its own (it is not part of the settings draft) and goes live on a publish.
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Download, Plus, Upload, Wand2 } from '@/lib/icons';
import type { FlowCheck, FlowTemplateInfo } from '@/lib/voice-agent-client';
import { moveItem, uniqueId } from '@/lib/voice-agent-console';
import { flowFromSections } from '@/lib/voice-agent-flow-layout';
import { FLOW_LIMITS, emptyFlow, normalizeFlow, type Flow } from '@/supabase/functions/_shared/voice-agent-flow';
import { AreaField, Banner, ConfirmDialog, Empty, Field, ItemControls, Section, Segmented, SettingRow, Skeleton, Spinner, Switch, TextField, ghost, primary, MUTED } from '../kit';
import { FlowCanvas } from '../flow/FlowCanvas';
import { NodeFields } from '../flow/NodeFields';
import type { TabCtx } from '../types';

const inset: React.CSSProperties = { border: '1px solid var(--inset-line)', borderRadius: 10, padding: '12px 14px', background: 'var(--inset)', boxShadow: 'var(--elev-inset)' };
const small: React.CSSProperties = { margin: 0, fontSize: 12, color: MUTED, lineHeight: 1.5 };
type ViewMode = 'canvas' | 'list';

export function FlowTab({ api, agentKey, canEdit, published, onRolledBack, form }: TabCtx) {
  const [flow, setFlow] = useState<Flow | null>(null);
  const [saved, setSaved] = useState('null');
  const [templates, setTemplates] = useState<FlowTemplateInfo[]>([]);
  const [check, setCheck] = useState<FlowCheck | null>(null);
  /** The agent whose flow is on screen; another agent's flow is never shown while this one loads. */
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'publish' | 'template' | 'draft' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  // A phone opens on the list: the canvas is there, but a list is easier to edit with a thumb.
  const [mode, setMode] = useState<ViewMode>(() => (typeof window !== 'undefined' && window.innerWidth < 640 ? 'list' : 'canvas'));
  const [describe, setDescribe] = useState('');
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    void api.flowGet(agentKey).then((r) => {
      if (!live) return;
      setLoadedFor(agentKey); setError(null); setNote(null);
      setLoadError(r.ok ? null : r.error);
      setFlow(r.ok ? r.data.flow : null); setSaved(JSON.stringify(r.ok ? r.data.flow : null)); setCheck(r.ok ? r.data.check : null);
      if (r.ok) setTemplates(r.data.templates);
    });
    return () => { live = false; };
  }, [api, agentKey]);

  const loading = loadedFor !== agentKey;
  const off = !canEdit || busy !== null;
  const dirty = JSON.stringify(flow) !== saved;
  const edit = (fn: (f: Flow) => Flow) => { setFlow((f) => (f ? fn(f) : f)); setNote(null); };
  /** The agent's own variables may be used in a flow's text, like the ones every call has. */
  const customVars = form.draft.variables.map((v) => v.name);
  /** Script sections that would become steps. */
  const scriptSteps = form.draft.script.sections.filter((s) => s.enabled && (s.title.trim() || s.body.trim())).length;

  const addNode = () => edit((f) => {
    const key = uniqueId('step', f.nodes.map((n) => n.key));
    return { ...f, nodes: [...f.nodes, { key, type: 'conversation', title: `Step ${f.nodes.length + 1}`, instruction: 'prompt', body: '', settings: {} }] };
  });
  const removeNode = (key: string) => edit((f) => ({ ...f, nodes: f.nodes.filter((n) => n.key !== key), routes: f.routes.filter((r) => r.from !== key && r.to !== key) }));

  async function save() {
    if (!flow) return;
    setBusy('save'); setError(null); setNote(null);
    const r = await api.flowSave(agentKey, flow);
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    setFlow(r.data.flow); setSaved(JSON.stringify(r.data.flow)); setCheck(r.data.check); setNote('Saved. It goes live when you publish.');
  }
  async function publish() {
    setBusy('publish'); setError(null); setNote(null);
    const r = await api.flowPublish(agentKey);
    setBusy(null); setConfirm(false);
    if (!r.ok) { setError(r.error); return; }
    setNote(`Published as version ${r.data.version}.`);
    onRolledBack();
  }
  async function loadTemplate(id: string) {
    setBusy('template'); setError(null);
    const r = await api.flowTemplate(id);
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    setFlow(r.data); setCheck(null); setNote('Template loaded. Read it through, then save.');
  }
  async function draft() {
    setBusy('draft'); setError(null); setNote(null);
    const r = await api.flowDraft(agentKey, describe.trim());
    setBusy(null);
    if (!r.ok) { setError(r.error); return; }
    setFlow(r.data.flow); setCheck(r.data.check); setNote(`Drafted ${r.data.flow.nodes.length} steps from your description. Read every step before you save: it is a first draft.`);
  }
  async function importFile(f: File | undefined) {
    if (!f) return;
    setError(null);
    try {
      const parsed = JSON.parse(await f.text());
      // A whole-agent export (the agents list) carries its flow under `flow`.
      const n = normalizeFlow(parsed && typeof parsed === 'object' && 'flow' in parsed && !('nodes' in parsed) ? parsed.flow : parsed, customVars);
      if (n.errors.length) { setError(`That file is not a flow this screen can read: ${n.errors[0]}`); return; }
      setFlow(n.flow); setCheck(null); setNote(`Imported ${n.flow.nodes.length} steps. Read it through, then save.`);
    } catch { setError('That file is not valid JSON. Export a flow from this screen to see the format.'); }
    if (file.current) file.current.value = '';
  }
  function exportFile() {
    if (!flow) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(flow, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = `${agentKey}-flow.json`; a.click();
    URL.revokeObjectURL(url);
  }

  if (loading) return <Section id="va-flow" title="Flow" description="The call as steps, with routes between them."><div aria-busy="true" aria-label="Loading the flow" style={{ display: 'grid', gap: 10 }}><Skeleton h={18} w="40%" /><Skeleton h={90} /><Skeleton h={90} /></div></Section>;
  if (loadError) return <Section id="va-flow" title="Flow" description="The call as steps, with routes between them."><Banner tone="error">The flow could not be loaded: {loadError}</Banner></Section>;

  const fileInput = <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => importFile(e.target.files?.[0])} />;
  const importBtn = canEdit ? <button type="button" className="va-btn va-ghost" style={ghost} disabled={off} onClick={() => file.current?.click()}><Upload size={14} aria-hidden="true" /> Import JSON</button> : null;

  if (!flow) {
    return (
      <Section id="va-flow" title="Flow" description="The call as steps, with routes between them. Without a flow the agent runs on its script, as it does today.">
        {fileInput}
        {error ? <div style={{ marginBottom: 12 }}><Banner tone="error">{error}</Banner></div> : null}
        {!canEdit ? <Empty title="This agent has no flow">An owner or admin can add one.</Empty> : (
          <div style={{ display: 'grid', gap: 18 }}>
            <div>
              <span style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2, #27272a)', marginBottom: 8 }}>Start from a template</span>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 10 }}>
                {templates.map((t) => (
                  <button key={t.id} type="button" className="va-btn va-ghost" disabled={off} onClick={() => loadTemplate(t.id)}
                    style={{ ...inset, display: 'block', textAlign: 'left', cursor: off ? 'default' : 'pointer', font: 'inherit' }}>
                    <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--ink, #18181b)' }}>{t.name}</span>
                    <span style={{ display: 'block', marginTop: 4, fontSize: 12, lineHeight: 1.5, color: 'var(--muted, #52525b)' }}>{t.description}</span>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <Field label="Or describe the agent and get a first draft" htmlFor="va-flow-describe" hint="Who it calls or answers, what it should find out, and what a good call ends with.">
                <AreaField id="va-flow-describe" value={describe} rows={3} max={2000} disabled={off} placeholder="Calls sellers who filled out our form yesterday. Confirm the address, find out why they are selling and when, then book a call with the acquisitions rep." onChange={setDescribe} />
              </Field>
              <button type="button" className="va-btn va-prim" style={{ ...primary(off || describe.trim().length < 20), marginTop: 8 }} disabled={off || describe.trim().length < 20} onClick={draft}>
                {busy === 'draft' ? <Spinner size={14} /> : <Wand2 size={14} aria-hidden="true" />}{busy === 'draft' ? 'Drafting…' : 'Draft a flow'}
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              {scriptSteps > 0 ? (
                <button type="button" className="va-btn va-ghost" style={ghost} disabled={off}
                  onClick={() => { setFlow(flowFromSections(form.draft.script.sections, `${form.draft.identity.name || 'Agent'} script`)); setCheck(null); setNote(`Made ${scriptSteps} steps from this agent's script sections, in order. The routes are a first guess: sharpen each one, then save.`); }}>
                  Turn this agent&rsquo;s script into steps ({scriptSteps})
                </button>
              ) : null}
              {importBtn}
              <button type="button" className="va-btn va-ghost" style={ghost} disabled={off} onClick={() => { setFlow(emptyFlow()); setNote(null); }}>Start blank</button>
            </div>
          </div>
        )}
      </Section>
    );
  }

  const full = flow.nodes.length >= FLOW_LIMITS.nodes;
  return (
    <>
      {fileInput}
      <Section id="va-flow" title="Flow" description="The call as steps, with routes between them. The call starts at the first step."
        aside={(
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
            {importBtn}
            <button type="button" className="va-btn va-ghost" style={ghost} onClick={exportFile}><Download size={14} aria-hidden="true" /> Export JSON</button>
          </div>
        )}>
        <SettingRow first title="Use this flow on calls" help="Off, the flow is kept and the agent runs on its script alone. Takes effect on the next publish.">
          <Switch label="Use this flow on calls" on={flow.enabled} disabled={off} onChange={(v) => edit((f) => ({ ...f, enabled: v }))} />
        </SettingRow>
        <div style={{ paddingTop: 10, maxWidth: 420 }}>
          <Field label="Flow name" htmlFor="va-flow-name">
            <TextField id="va-flow-name" value={flow.name} disabled={off} maxLength={80} placeholder="Seller follow-up" onChange={(v) => edit((f) => ({ ...f, name: v }))} />
          </Field>
        </div>
        {check?.errors.length ? <div style={{ marginTop: 12 }}><Banner tone="error">This flow cannot be published yet. {check.errors.join(' ')}</Banner></div> : null}
        {check && !check.errors.length && (check.warnings.length || check.unapplied.length) ? (
          <div style={{ marginTop: 12 }}><Banner tone="warn">{[...check.warnings, ...check.unapplied.map((u) => u.reason)].join(' ')}</Banner></div>
        ) : null}
      </Section>

      <Section id="va-flow-nodes" title="Steps" description={`${flow.nodes.length} of ${FLOW_LIMITS.nodes}. Routes are tried in the order listed on each step.`}
        aside={(
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', alignItems: 'center' }}>
            {mode === 'list' && canEdit && !full ? <button type="button" className="va-btn va-ghost" style={ghost} disabled={off} onClick={addNode}><Plus size={14} aria-hidden="true" /> Add a step</button> : null}
            <Segmented<ViewMode> id="va-flow-view" label="How the steps are shown" value={mode} onChange={setMode}
              options={[{ id: 'canvas', label: 'Canvas' }, { id: 'list', label: 'List' }]} />
          </div>
        )}>
        {mode === 'canvas' ? <FlowCanvas flow={flow} edit={edit} off={off} canEdit={canEdit} /> : flow.nodes.length === 0 ? <Empty title="No steps yet">Add the first step. It is where every call begins.</Empty> : (
          <div style={{ display: 'grid', gap: 12 }}>
            {flow.nodes.map((n, i) => (
              <div key={n.key} style={inset}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: MUTED, fontVariantNumeric: 'tabular-nums' }}>Step {i + 1}{i === 0 ? ', where the call starts' : ''}</span>
                  {canEdit ? <ItemControls i={i} count={flow.nodes.length} what={n.title || `step ${i + 1}`} onMove={(d) => edit((f) => ({ ...f, nodes: moveItem(f.nodes, i, d) }))} onRemove={() => removeNode(n.key)} /> : null}
                </div>
                <NodeFields flow={flow} index={i} edit={edit} off={off} canEdit={canEdit} />
              </div>
            ))}
          </div>
        )}

        {error ? <div style={{ marginTop: 14 }}><Banner tone="error">{error}</Banner></div> : null}
        {note ? <div style={{ marginTop: 14 }} role="status"><Banner tone="ok">{note}</Banner></div> : null}
        {canEdit ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 14 }}>
            <button type="button" className="va-btn va-prim" style={{ ...primary(off || !dirty), minWidth: 96 }} disabled={off || !dirty} onClick={save}>
              {busy === 'save' ? <Spinner size={14} /> : null}{busy === 'save' ? 'Saving…' : 'Save flow'}
            </button>
            <button type="button" className="va-btn va-ghost" style={ghost} disabled={off || dirty || !!check?.errors.length} onClick={() => setConfirm(true)}>Publish flow</button>
            <span style={small}>{dirty ? 'Unsaved changes.' : check?.errors.length ? 'Fix the errors above to publish.' : published ? 'Publishing sends this flow with the agent’s live settings.' : 'Publishing also publishes this agent for the first time.'}</span>
          </div>
        ) : null}
      </Section>

      {confirm ? (
        <ConfirmDialog title="Publish this flow?" titleId="va-flow-publish" tone="primary" confirmLabel={busy === 'publish' ? 'Publishing…' : 'Publish flow'} busy={busy === 'publish'} error={error} onConfirm={publish} onClose={() => setConfirm(false)}>
          {flow.enabled
            ? `The next call this agent takes follows these ${flow.nodes.length} steps. Its settings stay as they are live now; unpublished settings changes are not sent.`
            : 'The flow is switched off, so publishing removes it from calls and the agent goes back to its script alone.'}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
