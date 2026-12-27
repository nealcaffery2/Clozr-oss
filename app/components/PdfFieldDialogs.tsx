// The field editor wired to where fields live: a draft contract's (through
// the contracts function) or a PDF template's (doc_template_fields, as the
// signed-in admin). Loaded lazily with pdf.js, only when someone opens one.
'use client';

import React, { useEffect, useMemo, useState } from 'react';
import PdfFieldEditor, { type DocStack, type EditorRole } from '@/components/PdfFieldEditor';
import { type ContractRow, docsPlus, listDocTemplates, sendClozr } from '@/lib/contracts';
import { FileDrop } from '@/components/FileDrop';
import { CenteredDialog } from '@/components/ContractsHub';
import { type PdfRole, type PdfTemplate, contractPdfFields, isPdfTemplate, replaceContractSource, createPdfTemplate, docSourceUrl, saveContractPdfFields, saveTemplateFields, templateFields, uploadDocSource } from '@/lib/pdf-docs';
import { supabase } from '@/lib/supabase';
import type { FieldDef } from '@/supabase/functions/_shared/pdf-fields';

type Loaded = { key: string; url: string | null; roles: EditorRole[]; fields: FieldDef[]; error: string | null; tplRoles?: PdfRole[] };

function Loading({ onClose, text }: { onClose: () => void; text: string }) {
  return (
    <div role="dialog" aria-modal="true" onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 150, background: 'rgba(24,24,27,.45)', display: 'grid', placeItems: 'center' }}>
      <div style={{ background: 'var(--surface, #fff)', borderRadius: '12px', padding: '18px 22px', fontSize: '13px', color: 'var(--muted, #52525b)' }}>{text}</div>
    </div>
  );
}

/** Keep a document and its fields as a new PDF template: the file is copied into the templates folder. */
async function saveDocAsTemplate(workspaceId: number, pdf: Uint8Array | null, t: { name: string; kind: string; roles: PdfRole[] }, fields: FieldDef[]): Promise<{ ok: true; data: number } | { ok: false; message: string }> {
  // The file as the editor has it open (its link may have expired, and pages may have been added since).
  if (!pdf) return { ok: false, message: 'The document could not be opened to copy it.' };
  const up = await uploadDocSource(workspaceId, asPdfFile(pdf, t.name), 'templates');
  if (!up.ok) return up;
  const { data: auth } = supabase ? await supabase.auth.getUser() : { data: { user: null } };
  const made = await createPdfTemplate(workspaceId, { name: t.name, kind: t.kind, pdfPath: up.data, roles: t.roles }, auth.user?.id ?? null);
  if (!made.ok) return made;
  return saveTemplateFields(workspaceId, made.data.id, fields);
}

/** Adding documents inside the editor: the workspace's PDF templates, and where the rebuilt PDF is kept. */
function docStack(workspaceId: number, saveSource?: DocStack['saveSource']): DocStack {
  let list: PdfTemplate[] = [];
  return {
    saveSource,
    templates: async () => {
      const t = await listDocTemplates(workspaceId);
      list = (Array.isArray(t) ? t : []).filter(isPdfTemplate).filter((x) => !!x.pdf_path);
      return list.map((x) => ({ id: x.id, name: x.name }));
    },
    openTemplate: async (id) => {
      const t = list.find((x) => x.id === id);
      if (!t?.pdf_path) return { ok: false, message: 'That template has no PDF.' };
      const [url, fields] = await Promise.all([docSourceUrl(t.pdf_path), templateFields(id)]);
      if (!url.ok) return url;
      const buf = await fetch(url.data).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
      return buf ? { ok: true, pdf: new Uint8Array(buf), fields } : { ok: false, message: 'Could not read that template.' };
    },
  };
}
const asPdfFile = (pdf: Uint8Array, name: string) => new File([pdf as BlobPart], `${name}.pdf`, { type: 'application/pdf' });

/**
 * A draft contract on its own pages, filled in from the record: change what any
 * box says, move or add fields, then Send. A sent contract opens read-only.
 */
export function ContractFieldsDialog({ workspaceId, contract, onClose, onToast }: { workspaceId: number; contract: ContractRow; onClose: () => void; onToast: (m: string) => void }) {
  // Bumped after a save so newly bound fields come back with the record's values.
  const [rev, setRev] = useState(0);
  const key = `${workspaceId}:${contract.id}:${rev}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let live = true;
    void contractPdfFields(workspaceId, contract.id).then((r) => {
      if (!live) return;
      if (!r.ok) { setLoaded({ key, url: null, roles: [], fields: [], error: r.message }); return; }
      const signing = r.data.signers.filter((s) => !['cc', 'viewer'].includes(String(s.recipient_type ?? 'signer')));
      // Saved as a template, each person becomes a role picked fresh on every send; seller and buyer still fill from the record.
      const tplRoles: PdfRole[] = signing.map((s) => ({ role: s.role, label: s.label || s.role, party: ['seller', 'seller2', 'buyer'].includes(s.role) ? s.role : 'other', optional: false, recipient_type: s.recipient_type === 'filler' ? 'filler' : 'signer' }));
      const roles = signing
        // A one-off upload names its people by role (seller, buyer…); that is who they are for auto-mapping.
        .map((s) => ({ role: s.role, label: [s.label || s.role, s.name, s.company].filter(Boolean).join(' · '), recipient_type: s.recipient_type, party: ['seller', 'seller2', 'buyer', 'company'].includes(s.role) ? s.role : null }));
      setLoaded({ key, url: r.data.source_url, roles, fields: r.data.fields, error: null, tplRoles });
    });
    return () => { live = false; };
  }, [workspaceId, contract.id, key]);
  const cur = loaded && loaded.key === key ? loaded : null;
  const stack = useMemo(() => docStack(workspaceId, async (pdf) => {
    const up = await uploadDocSource(workspaceId, asPdfFile(pdf, 'packet'), 'uploads');
    if (!up.ok) return up;
    const r = await replaceContractSource(workspaceId, contract.id, up.data);
    return r.ok ? { ok: true } : r;
  }), [workspaceId, contract.id]);
  if (!cur) return <Loading onClose={onClose} text="Opening the fields…" />;
  if (cur.error) return <Loading onClose={onClose} text={cur.error} />;
  const draft = contract.status === 'draft';
  return (
    <PdfFieldEditor
      key={key}
      title={`${draft ? 'Review' : 'Fields'} · ${contract.name}`}
      sourceUrl={cur.url}
      roles={cur.roles}
      initial={cur.fields}
      readOnly={!draft}
      stack={draft ? stack : null}
      onRename={async (name) => { const r = await docsPlus(workspaceId, 'rename', { contract_id: contract.id, name }); return r.ok ? { ok: true } : r; }}
      draftKey={`contract:${contract.id}`}
      autoMap={contract.has_offline_signers ? null : { name: contract.name ?? '', kind: contract.kind ?? 'other' }}
      note={!cur.roles.length ? 'Nobody on this contract fills in fields yet. Add a signer or form filler first.'
        : draft && contract.has_offline_signers ? 'Place fields for the people signing in Signr. Leave the other signature lines blank.' : null}
      onClose={onClose}
      // A draft keeps what is typed on it without a Save press (a closed tab or a missed button used to lose it all).
      autosave={draft ? async (fields) => saveContractPdfFields(workspaceId, contract.id, fields).then((r) => (r.ok ? { ok: true as const } : r)) : null}
      onSave={async (fields) => {
        const r = await saveContractPdfFields(workspaceId, contract.id, fields);
        if (!r.ok) return r;
        onToast(`Saved ${r.data.fields} field${r.data.fields === 1 ? '' : 's'}${r.data.missing.length ? ` · the record has no value for ${r.data.missing.join(', ')}` : ''}`);
        setRev((x) => x + 1);
        return { ok: true };
      }}
      onSaveAsTemplate={async (fields, name, pdf) => {
        const f = await saveDocAsTemplate(workspaceId, pdf, { name, kind: contract.kind ?? 'other', roles: cur.tplRoles ?? [] }, fields);
        if (!f.ok) return f;
        onToast(`Saved as the template “${name}” with ${f.data} field${f.data === 1 ? '' : 's'}. Pick it under New contract next time.`);
        return { ok: true };
      }}
      prepare={draft ? {
        onSend: async (fields) => {
          const saved = await saveContractPdfFields(workspaceId, contract.id, fields);
          if (!saved.ok) return saved;
          const r = await sendClozr(workspaceId, contract.id);
          if (!r.ok) return r;
          onToast(r.data.awaiting_approval ? 'Sent to the approver first. It goes out for signature when approved.'
            : r.data.emailed || r.data.texted ? `Sent · ${[r.data.emailed ? `${r.data.emailed} emailed` : null, r.data.texted ? `${r.data.texted} texted` : null].filter(Boolean).join(', ')}`
            : 'Ready. Copy each signing link from the contract.');
          onClose();
          return { ok: true };
        },
      } : null}
    />
  );
}

/** Place the fields on a PDF template; every contract made from it starts with them. */
export function TemplateFieldsDialog({ workspaceId, template, onClose, onSaved }: { workspaceId: number; template: PdfTemplate; onClose: () => void; onSaved?: (n: number) => void }) {
  const key = `${workspaceId}:${template.id}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      // The file as it is now: pages may have been added since the list that opened this was loaded.
      const { data: now } = supabase ? await supabase.from('doc_templates').select('*').eq('id', template.id).maybeSingle() : { data: null };
      const path = (now as PdfTemplate | null)?.pdf_path ?? template.pdf_path;
      const [url, fields] = await Promise.all([path ? docSourceUrl(path) : Promise.resolve(null), templateFields(template.id)]);
      if (!live) return;
      const roles = ((template.signers ?? []) as PdfRole[]).map((r) => ({ role: r.role, label: r.label || r.role, recipient_type: r.recipient_type ?? 'signer', party: r.party ?? null }));
      setLoaded({ key, url: url && url.ok ? url.data : null, roles, fields, error: url && !url.ok ? url.message : null });
    })();
    return () => { live = false; };
  }, [template, key]);
  const cur = loaded && loaded.key === key ? loaded : null;
  const stack = useMemo(() => docStack(workspaceId, async (pdf) => {
    const up = await uploadDocSource(workspaceId, asPdfFile(pdf, template.name), 'templates');
    if (!up.ok) return up;
    if (!supabase) return { ok: false, message: 'Supabase is not configured.' };
    const { error } = await supabase.from('doc_templates').update({ pdf_path: up.data } as never).eq('id', template.id);
    if (error) return { ok: false, message: error.message };
    return { ok: true };
  }), [workspaceId, template]);
  if (!cur) return <Loading onClose={onClose} text="Opening the template…" />;
  return (
    <PdfFieldEditor
      title={`Fields · ${template.name}`}
      sourceUrl={cur.url}
      roles={cur.roles}
      initial={cur.fields}
      note={cur.error ? `Could not open the PDF: ${cur.error}` : null}
      autoMap={{ name: template.name, kind: template.kind }}
      draftKey={`template:${template.id}`}
      stack={stack}
      onRename={async (name) => {
        if (!supabase) return { ok: false, message: 'Supabase is not configured.' };
        const { error } = await supabase.from('doc_templates').update({ name } as never).eq('id', template.id);
        return error ? { ok: false, message: error.message } : { ok: true };
      }}
      onClose={onClose}
      onSave={async (fields) => {
        const r = await saveTemplateFields(workspaceId, template.id, fields);
        if (!r.ok) return r;
        onSaved?.(r.data);
        return { ok: true };
      }}
    />
  );
}

/** Fill-only: the one person filling the document in. */
const ME: EditorRole = { role: 'signer', label: 'You', recipient_type: 'signer', party: null };

/**
 * Fill out a PDF on its own pages and download it: an offer emailed to a
 * listing agent, not sent for e-signature. Start from any PDF or Word file, or
 * a PDF template (its boxes come along, empty). Nothing is sent or kept unless
 * Save as template is pressed.
 */
export function FillDownloadDialog({ workspaceId, onClose, onToast }: { workspaceId: number; onClose: () => void; onToast: (m: string) => void }) {
  const [templates, setTemplates] = useState<PdfTemplate[] | null>(null);
  const [doc, setDoc] = useState<{ name: string; url: string | Uint8Array; fields: FieldDef[]; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  useEffect(() => {
    let live = true;
    void listDocTemplates(workspaceId).then((t) => { if (live) setTemplates((Array.isArray(t) ? t : []).filter(isPdfTemplate)); });
    return () => { live = false; };
  }, [workspaceId]);
  const stack = useMemo(() => docStack(workspaceId), [workspaceId]);
  async function takeFile(f: File) {
    setBusy(true);
    try {
      const pdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf' ? f : await (await import('@/lib/docx-pdf')).docToPdf(f);
      setDoc({ name: f.name.replace(/\.[^.]+$/, ''), url: new Uint8Array(await pdf.arrayBuffer()), fields: [], key: `fill:f:${f.name}` }); // bytes: the CSP blocks pdf.js from fetching a blob: URL (lib/pdfjs)
    } catch (e) { onToast((e as Error).message || 'Could not read that file.'); } finally { setBusy(false); }
  }
  async function takeTemplate(t: PdfTemplate) {
    if (!t.pdf_path) return onToast('That template has no PDF.');
    setBusy(true);
    const [url, fields] = await Promise.all([docSourceUrl(t.pdf_path), templateFields(t.id)]);
    setBusy(false);
    if (!url.ok) return onToast(url.message);
    // Every box is yours to type: nothing is looked up from a record here.
    setDoc({ name: t.name, url: url.data, fields: fields.map((f) => ({ ...f, role: ME.role, variable_key: null })), key: `fill:t:${t.id}` });
  }
  if (doc) {
    return (
      <PdfFieldEditor stack={stack}
        title={`Fill out · ${doc.name}`} sourceUrl={doc.url} roles={[ME]} initial={doc.fields}
        autoMap={{ name: doc.name, kind: 'offer' }} fillOnly={{ fileName: doc.name }} draftKey={doc.key}
        onClose={onClose} onSave={async () => ({ ok: true })}
        onSaveAsTemplate={async (fields, name, pdf) => {
          const r = await saveDocAsTemplate(workspaceId, pdf, { name, kind: 'offer', roles: [{ role: ME.role, label: 'Signer', party: 'other', optional: false, recipient_type: 'signer' }] }, fields.map((f) => ({ ...f, value: null })));
          if (!r.ok) return r;
          onToast(`Saved as the template “${name}”. It is in the list next time you fill one out.`);
          return { ok: true };
        }}
      />
    );
  }
  const needle = q.trim().toLowerCase();
  const shown = (templates ?? []).filter((t) => !needle || t.name.toLowerCase().includes(needle));
  return (
    <CenteredDialog title="Fill out a PDF and download it" onClose={onClose} width={600} z={85}>
      <div style={{ display: 'grid', gap: '12px' }}>
        <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted, #52525b)', lineHeight: 1.45 }}>
          For an offer you email yourself: type on the document, then download the filled PDF. Nothing is sent for e-signature.
        </p>
        <FileDrop file={null} accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hint={busy ? 'Opening…' : 'Drop a PDF or Word file, or click to choose'} onFile={(f) => void takeFile(f)} />
        <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--meta, #71717a)' }}>Or start from a template</div>
        {(templates?.length ?? 0) > 8 ? <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search templates" aria-label="Search templates" style={{ height: '34px', padding: '0 10px', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '8px', fontSize: '13px' }} /> : null}
        <div style={{ display: 'grid', gap: '6px', maxHeight: '320px', overflow: 'auto' }}>
          {templates === null ? <div style={{ fontSize: '12.5px', color: 'var(--meta, #71717a)' }}>Loading templates…</div>
            : !shown.length ? <div style={{ fontSize: '12.5px', color: 'var(--meta, #71717a)' }}>{needle ? 'No template matches that.' : 'No PDF templates yet.'}</div>
            : shown.map((t) => (
              <button key={t.id} type="button" className="dc2" disabled={busy} onClick={() => void takeTemplate(t)}
                style={{ textAlign: 'left', padding: '10px 12px', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '9px', background: 'var(--surface, #fff)', cursor: 'pointer', fontSize: '13px', fontWeight: 600, color: 'var(--ink, #18181b)', fontFamily: 'inherit' }}>
                {t.name}
              </button>
            ))}
        </div>
      </div>
    </CenteredDialog>
  );
}
