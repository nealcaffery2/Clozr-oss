// What the Quick Add dialog asks before it writes, in place of the form.
//
//   A duplicate (lib/quick-add-dupes): the seller or buyer typed is already in
//   the workspace — add to them, override them, create a new one anyway
//   (sellers only, and not on a phone another seller has), or go back.
//   A shared address: an address edit on a property other sellers are on —
//   move just this seller, or everyone on it.
'use client';

import React from 'react';
import type { ClozrView } from './view';

const choice: React.CSSProperties = {
  display: 'grid', gap: '2px', width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: '10px',
  border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', cursor: 'pointer', color: 'var(--ink, #18181b)', font: 'inherit',
};
const title: React.CSSProperties = { fontSize: '13px', fontWeight: 650 };
const why: React.CSSProperties = { fontSize: '12px', color: 'var(--meta, #71717a)', lineHeight: 1.45 };

function Choice({ label, note, onClick, primary, disabled, testId }: {
  label: string; note: string; onClick: () => void; primary?: boolean; disabled?: boolean; testId?: string;
}) {
  return (
    <button type="button" className="dc2" data-testid={testId} onClick={onClick} disabled={disabled}
      style={{ ...choice, ...(primary ? { borderColor: 'var(--ink, #18181b)' } : {}), ...(disabled ? { cursor: 'not-allowed', opacity: 0.55, background: 'var(--canvas, #fafafa)' } : {}) }}>
      <span style={title}>{label}</span>
      <span style={why}>{note}</span>
    </button>
  );
}

export function AddAsk({ V }: { V: ClozrView }) {
  const ask = V.addAsk;
  if (!ask) return null;

  if (ask.kind === 'scope') {
    const first = V.P.name.split(' ')[0] || V.P.name;
    const n = ask.others.length;
    const names = ask.others.slice(0, 3).map((o) => o.name).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
    return (
      <div role="group" aria-label="Who moves to the new address" style={{ display: 'grid', gap: '8px' }}>
        <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'var(--tint-blue, #eff6ff)', border: '1px solid #bfdbfe', fontSize: '12.5px', color: '#1e3a8a', lineHeight: 1.5 }}>
          <strong>{n} other seller{n === 1 ? ' is' : 's are'} on {ask.address || 'this property'}</strong>: {names}. Who moves to the new address?
        </div>
        <Choice primary testId="ask-scope-seller" label={`Just ${first}`} note={`Moves ${first} and their open deals. The others stay at the old address.`} onClick={() => V.resolveAddAsk('seller')} />
        <Choice testId="ask-scope-everyone" label={`Everyone on the property (${n + 1})`} note="Moves every seller on it and every open deal on it to the new address." onClick={() => V.resolveAddAsk('everyone')} />
        <Choice label="Back to the address" note="Change it before anything moves. Nothing is saved yet." onClick={() => V.resolveAddAsk('cancel')} />
      </div>
    );
  }

  const d = ask.dupe;
  const first = d.name.split(' ')[0] || d.name;
  const seller = d.kind === 'seller';
  const property = V.addOpen === 'property' && seller;
  const typedAddr = !!(V.addFields.find((f) => f.key === 'addr')?.value ?? '').trim();
  const typedName = (V.addFields.find((f) => f.key === 'name')?.value ?? '').trim();
  const typedFirst = typedName.split(' ')[0] || 'them';
  const typedTitle = (V.addFields.find((f) => f.key === 'title')?.value ?? '').trim();
  return (
    <div role="group" aria-label="Already in CLOZR" style={{ display: 'grid', gap: '8px' }}>
      <div style={{ padding: '10px 12px', borderRadius: '10px', background: 'var(--tint-amber, #fffbeb)', border: '1px solid var(--tint-amber-2, #fde68a)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--tx-amber-deep, #92400e)' }}>
            {d.by === 'company' ? `Same company: ${d.company ?? ''}` : `Already in CLOZR · same ${d.by}`}
          </span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={V.openAddAskRecord} style={{ border: 0, background: 'none', padding: 0, color: 'var(--tx-mint, #0a8560)', fontSize: '12px', fontWeight: 650, cursor: 'pointer' }}>
            Open {seller ? 'the record' : 'the buyer'}
          </button>
        </div>
        <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--ink, #18181b)', marginTop: '4px' }}>{d.name}</div>
        {d.detail.length ? <div style={{ fontSize: '12px', color: 'var(--muted, #52525b)', marginTop: '1px' }}>{d.detail.join(' · ')}</div> : null}
        {d.archived ? (
          <div style={{ fontSize: '12px', color: 'var(--tx-amber-deep, #92400e)', marginTop: '6px', fontWeight: 600 }}>
            {property ? 'This seller is archived. Pick an active seller or add a new one.' : "This record is archived. Add to or Override restores it."}
          </div>
        ) : null}
        {d.otherPerson ? (
          <div style={{ fontSize: '12px', color: 'var(--tx-amber-deep, #92400e)', marginTop: '6px' }}>A different name at this address — a co-owner or an heir, most likely. Create new adds them as another seller on the property.</div>
        ) : null}
      </div>
      {d.colleague && d.company ? (
        <Choice primary testId="ask-dupe-colleague" label={`Add ${typedFirst} at ${d.company}`}
          note={`A new contact at ${d.company}${typedTitle ? ` (${typedTitle})` : ''}, alongside ${first}. Keeps ${typedFirst}’s own email; the company’s buy box carries over${d.by === 'phone' ? ', and the shared phone stays on ' + first : ''}.`}
          onClick={() => V.resolveAddAsk('colleague')} />
      ) : null}
      <Choice primary={!d.colleague} testId="ask-dupe-fill" disabled={property && d.archived} label={property ? 'Create submission for ' + first : 'Add to ' + first}
        note={property ? 'Saves the entered address as a new submission under this contact.' : `Fills only ${first}’s empty fields with what you typed${seller ? (typedAddr ? ', and the address if they have none' : '') : '; new markets join the buy box'}. Nothing is blanked or replaced.`}
        onClick={() => V.resolveAddAsk('fill')} />
      {!property ? <Choice testId="ask-dupe-overwrite" label={`Override ${first}`}
        note={`Writes every field you filled in over ${first}’s${seller && typedAddr ? '; a different address moves them, with their open deals' : ''}. Empty fields leave theirs alone.`}
        onClick={() => V.resolveAddAsk('overwrite')} /> : null}
      {seller ? (
        <Choice testId="ask-dupe-create" label={property ? 'Create submission with a new seller' : 'Create new anyway'} disabled={!d.canCreate}
          note={d.canCreate ? (d.by === 'address' ? 'A separate seller on the same property.' : 'A separate seller record.') : 'Not possible: two sellers cannot share a phone number. Change the phone, or add to the record above.'}
          onClick={() => V.resolveAddAsk('create')} />
      ) : null}
      <Choice label="Back to the form" note="Change what you typed. Nothing is saved; Cancel below drops it." onClick={() => V.resolveAddAsk('cancel')} />
    </div>
  );
}
