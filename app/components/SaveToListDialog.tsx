// The one "save these found records to a list" dialog, shared by the find
// surfaces (Map Search). It reads the record type's existing
// smart lists (V-B contract) to pick from, or takes a new tag. The caller's
// onAdd does the surface's own create-and-tag; this is only the picker.
'use client';

import React, { useEffect, useState } from 'react';
import { CenteredDialog } from '@/components/ContractsHub';
import { Button } from '@/components/ds/Button';
import { loadSmartLists } from '@/lib/smart-lists';
import { listScreenOf } from '@/lib/save-to-list';
import type { RecordType } from '@/lib/saved-views';
import './save-to-list.css';

export function SaveToListDialog({ count, noun, nounPlural, recordType, workspaceId, userId, onClose, onAdd }: {
  count: number;
  noun: string;
  nounPlural?: string;
  recordType: RecordType;
  workspaceId: number | null;
  userId: string | null;
  onClose: () => void;
  onAdd: (tag: string) => void;
}) {
  const [lists, setLists] = useState<{ name: string; tag: string }[] | null>(null);
  const [tag, setTag] = useState('');
  useEffect(() => {
    let live = true;
    void loadSmartLists<Record<string, string>>(workspaceId, userId, listScreenOf(recordType)).then((all) => {
      if (!live) return;
      setLists((all ?? []).flatMap((l) => { const t = String(l.filters?.tags ?? '').split(',')[0].trim(); return t ? [{ name: l.name, tag: t }] : []; }));
    });
    return () => { live = false; };
  }, [workspaceId, userId, recordType]);
  const subject = count === 1 ? `1 ${noun}` : `${count} ${nounPlural ?? noun + 's'}`;
  return (
    <CenteredDialog title={`Add ${subject} to a list`} onClose={onClose} width={440} z={90}>
      <form className="stl-body" onSubmit={(e) => { e.preventDefault(); if (tag.trim()) onAdd(tag.trim()); }}>
        <p className="stl-hint" style={{ margin: 0 }}>Each one becomes a People record (anyone already there is reused, never duplicated) and gets the list’s tag.</p>
        {lists?.length ? (
          <div>
            <label className="stl-label" htmlFor="stl-list-pick">An existing list</label>
            <select id="stl-list-pick" name="list" className="stl-select" value={lists.some((l) => l.tag === tag) ? tag : ''} onChange={(e) => setTag(e.target.value)}>
              <option value="">Choose a list</option>
              {lists.map((l) => <option key={l.name + l.tag} value={l.tag}>{l.name} (tag {l.tag})</option>)}
            </select>
          </div>
        ) : null}
        <div>
          <label className="stl-label" htmlFor="stl-list-tag">List tag</label>
          <input id="stl-list-tag" name="list_tag" className="stl-input" value={tag} onChange={(e) => setTag(e.target.value)} maxLength={60} autoComplete="off" placeholder="Bexar absentee, November…" />
          <p className="stl-hint">{lists === null ? 'Loading your lists…' : 'People filters and smart lists read this tag.'}</p>
        </div>
        <div className="stl-foot">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={!tag.trim()}>Add to list</Button>
        </div>
      </form>
    </CenteredDialog>
  );
}
