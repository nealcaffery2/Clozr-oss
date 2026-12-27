// Settings → Possible duplicates: the seller groups the matcher would not
// merge on its own (migrations 571/572). A near company name with a second
// signal, a phone two homeowners share, a shared inbox, sellers on the same
// wholesaler. Pick the record to keep, merge (seller_dedupe_queue_merge), or
// dismiss. Merging archives the others and moves their deals and history; it
// never deletes, and Undo puts it back. Contact values are never shown here,
// only whether a record has a phone or an email.
'use client';

import React, { useCallback, useEffect, useId, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ds/Button';
import { Badge } from '@/components/ds/Text';
import { EmptyState } from '@/components/ds/Empty';
import { useConfirm } from '@/components/ds/Confirm';

type Member = {
  id: number; name: string; kind: 'company' | 'person'; deals: number; has_phone: boolean; has_email: boolean;
  live: boolean; created_at: string; lead_stage: string | null;
};
type Group = { id: number; reason: string; score: number | null; created_at: string; members: Member[] };

const REASON: Record<string, string> = {
  fuzzy: 'Close company name', email: 'Same email (shared inbox)', phone: 'Same phone',
  vendor: 'Same wholesaler', name_key: 'Same company name',
};
const reasonLabel = (r: string) => REASON[r] ?? (r.startsWith('merge failed') ? 'Needs a look' : r);
const MUTED = 'var(--muted, #52525b)';
const LINE = 'var(--divider, #e4e4e7)';
const card: React.CSSProperties = { background: 'var(--surface, #fff)', border: `1px solid ${LINE}`, borderRadius: '12px', padding: '16px 18px', marginBottom: '12px' };
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (supabase as any).rpc(fn, args) as Promise<{ data: unknown; error: { message: string } | null }>;

// The demo workspace: two made-up groups so the screen can be seen; nothing is written.
const SAMPLE: Group[] = [
  { id: -1, reason: 'fuzzy', score: 0.82, created_at: '2026-11-24T15:00:00Z', members: [
    { id: -11, name: 'Harbor Point Property Group LLC', kind: 'company', deals: 41, has_phone: true, has_email: true, live: true, created_at: '2025-03-02T15:00:00Z', lead_stage: 'New Submission' },
    { id: -12, name: 'Harbour Pointe Property Group', kind: 'company', deals: 2, has_phone: false, has_email: true, live: true, created_at: '2026-11-24T15:00:00Z', lead_stage: 'New Submission' },
  ] },
  { id: -2, reason: 'phone', score: null, created_at: '2026-11-23T15:00:00Z', members: [
    { id: -21, name: 'Dana Whitfield', kind: 'person', deals: 1, has_phone: true, has_email: false, live: true, created_at: '2026-10-05T15:00:00Z', lead_stage: 'Lead' },
    { id: -22, name: 'Robert Whitfield', kind: 'person', deals: 0, has_phone: true, has_email: true, live: true, created_at: '2026-10-05T15:00:00Z', lead_stage: 'Lead' },
  ] },
];

export function DuplicateSettings({ workspaceId, canWrite, demo: demoProp = false, onOpen, onMerged }: {
  workspaceId: number | null; canWrite: boolean; demo?: boolean;
  onOpen?: (sellerId: number) => void;
  onMerged?: () => void;
}) {
  // No signed-in workspace (the /demo door, or no Supabase) shows the sample groups.
  const demo = demoProp || !supabase || !workspaceId;
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [note, setNote] = useState<{ text: string; logId?: number } | null>(null);

  useEffect(() => {
    if (demo || !supabase || !workspaceId) return;
    let live = true;
    void rpc('seller_dedupe_queue_view', { p_ws: workspaceId }).then(({ data, error: e }) => {
      if (!live) return;
      setError(e ? e.message : null);
      setGroups(e ? [] : (data as Group[] | null) ?? []);
    });
    return () => { live = false; };
  }, [workspaceId, tick, demo]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const undo = async (logId: number) => {
    const { error: e } = await rpc('seller_merge_undo', { p_log_id: logId });
    setNote({ text: e ? 'Could not undo: ' + e.message : 'Merge undone. Everyone is back where they were.' });
    if (!e) { onMerged?.(); reload(); }
  };

  const shown = demo ? SAMPLE : groups;

  return (
    <div style={card}>
      <p style={{ margin: '0 0 12px', fontSize: '12.5px', color: MUTED, maxWidth: '72ch' }}>
        Deals, messages, tasks and history move to the record you keep; the others are archived, never deleted.
        Same-email and same-company records merge on their own. These need a person.
      </p>
      {note ? (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', fontSize: '12.5px', color: 'var(--tx-mint, #0a8560)', marginBottom: '10px' }}>
          {note.text}
          {note.logId != null && canWrite ? <Button size={28} onClick={() => void undo(note.logId!)}>Undo merge</Button> : null}
        </div>
      ) : null}
      {error ? (
        <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', fontSize: '12.5px', color: 'var(--tx-red, #b91c1c)', marginBottom: '10px' }}>
          Could not load the list: {error}. Check that migrations 571 and 572 are applied, then try again.
          <Button size={28} onClick={reload}>Try again</Button>
        </div>
      ) : null}
      {shown === null ? <div role="status" style={{ fontSize: '12.5px', color: MUTED }}>Loading…</div>
        : !shown.length && !error ? (
          <EmptyState compact title="No possible duplicates"
            hint="A new submission whose company name is close to one already in CLOZR lands here, so does anything the one-time cleanup could not decide." />
        ) : (
          <div style={{ display: 'grid', gap: '10px' }}>
            {shown.map((g) => (
              <GroupCard key={g.id} group={g} canWrite={canWrite || demo} demo={demo} onOpen={demo ? undefined : onOpen}
                onDone={(text, logId) => { setNote({ text, logId }); if (logId != null) onMerged?.(); reload(); }} />
            ))}
          </div>
        )}
    </div>
  );
}

function GroupCard({ group, canWrite, demo, onOpen, onDone }: {
  group: Group; canWrite: boolean; demo: boolean; onOpen?: (sellerId: number) => void;
  onDone: (text: string, logId?: number) => void;
}) {
  const { confirm } = useConfirm();
  const name = useId();
  // Most deals, then oldest: the view already sorts them that way.
  const [keep, setKeep] = useState<number>(group.members[0]?.id ?? 0);
  const [rename, setRename] = useState('');
  const [busy, setBusy] = useState<'merge' | 'dismiss' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const kept = group.members.find((m) => m.id === keep);
  const others = group.members.filter((m) => m.id !== keep);

  const merge = async () => {
    if (!kept) return;
    const finalName = rename.trim() || kept.name;
    const ok = await confirm({
      title: `Merge ${group.members.length} sellers into ${finalName}?`,
      body: `${others.map((m) => m.name).join(', ')} ${others.length === 1 ? 'is archived and points' : 'are archived and point'} to ${finalName}. Their deals, messages, tasks and history move over; a drip already running on ${finalName} is paused on the others instead of doubling. Undo is on this screen afterwards.`,
      confirmLabel: 'Merge sellers',
    });
    if (!ok) return;
    if (demo) { setErr('Sample data: the demo has nothing to merge.'); return; }
    setBusy('merge'); setErr(null);
    const { data, error } = await rpc('seller_dedupe_queue_merge', { p_queue_id: group.id, p_canonical_id: keep, p_rename: rename.trim() || null });
    setBusy(null);
    if (error) { setErr('Not merged: ' + error.message); return; }
    onDone(`Merged into ${finalName}.`, Number(data));
  };
  const dismiss = async () => {
    if (demo) { setErr('Sample data: the demo has nothing to dismiss.'); return; }
    setBusy('dismiss'); setErr(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { error } = await (supabase as any).from('seller_dedupe_queue').update({ status: 'dismissed', decided_at: new Date().toISOString() }).eq('id', group.id);
    setBusy(null);
    if (error) { setErr('Not dismissed: ' + error.message); return; }
    onDone('Dismissed. These stay separate and will not be asked about again.');
  };

  return (
    <section aria-labelledby={name + '-h'} style={{ border: `1px solid ${LINE}`, borderRadius: '10px', padding: '12px 14px', minWidth: 0 }}>
      <div id={name + '-h'} style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12.5px', fontWeight: 600 }}>
        <Badge tone={group.reason === 'fuzzy' ? 'warn' : 'neutral'}>{reasonLabel(group.reason)}</Badge>
        <span style={{ color: MUTED, fontWeight: 500 }}>
          {group.members.length} sellers{group.score != null ? ` · ${Math.round(group.score * 100)}% name match` : ''} · queued {day(group.created_at)}
        </span>
      </div>
      <div role="radiogroup" aria-label="Record to keep" style={{ display: 'grid', gap: '2px', margin: '8px 0 10px' }}>
        {group.members.map((m) => (
          <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 8px', borderRadius: '8px', cursor: 'pointer',
            background: m.id === keep ? 'var(--accent-tint, #E7F5EF)' : 'transparent' }}>
            <input type="radio" name={name} checked={m.id === keep} disabled={!canWrite || busy !== null} onChange={() => setKeep(m.id)} style={{ accentColor: '#0A8560', width: '16px', height: '16px', flex: 'none' }} />
            <span style={{ flex: '1 1 auto', minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: '13px', fontWeight: 650, color: 'var(--ink, #18181b)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={m.name}>
                {m.name}{m.id === keep ? <span style={{ fontWeight: 500, color: 'var(--tx-mint, #0a8560)' }}> · keep</span> : null}
              </span>
              <span style={{ display: 'block', fontSize: '11.5px', color: MUTED, fontVariantNumeric: 'tabular-nums' }}>
                {[m.deals === 1 ? '1 deal' : `${m.deals} deals`, m.kind === 'company' ? 'Company' : 'Person', m.has_phone ? 'has phone' : 'no phone',
                  m.has_email ? 'has email' : 'no email', m.lead_stage, m.live ? null : 'archived', 'added ' + day(m.created_at)].filter(Boolean).join(' · ')}
              </span>
            </span>
            {onOpen ? <Button size={28} onClick={(e) => { e.preventDefault(); onOpen(m.id); }}>Open</Button> : null}
          </label>
        ))}
      </div>
      {canWrite ? (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
          <label style={{ flex: '1 1 220px', minWidth: 0, display: 'grid', gap: '4px', fontSize: '11.5px', fontWeight: 500, color: MUTED }}>
            Name for the kept record (optional)
            <input value={rename} onChange={(e) => setRename(e.target.value)} placeholder="Keep the current name"
              style={{ height: '32px', padding: '0 10px', border: `1px solid ${LINE}`, borderRadius: '8px', fontSize: '13px', color: 'var(--ink, #18181b)' }} />
          </label>
          <Button kind="solid" busy={busy === 'merge'} onClick={() => void merge()}>{busy === 'merge' ? 'Merging…' : 'Merge sellers'}</Button>
          <Button busy={busy === 'dismiss'} onClick={() => void dismiss()}>{busy === 'dismiss' ? 'Dismissing…' : 'Not duplicates'}</Button>
        </div>
      ) : null}
      {err ? <div role="alert" style={{ marginTop: '8px', fontSize: '12.5px', color: 'var(--tx-red, #b91c1c)' }}>{err}</div> : null}
    </section>
  );
}
