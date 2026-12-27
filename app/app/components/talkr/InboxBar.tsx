// The inbox pane beside the dialer, filtered the way every list screen is
// (app/DESIGN.md §7, components/ds/FilterBar): one command bar (search, whose
// inbox, the channel, Filters, New Text), the work folders as chips with the
// filters that are on after them, and everything else in the Filters panel.
// Screens/Inbox.tsx hands it the inbox's own state (DeskBar); MessagesScreen
// adds its search, its own filter groups and their chips on the SMS channel.
'use client';

import { type ReactNode, useId, useState } from 'react';
import {
  type ActiveChip, ActiveChips, BarSelect, ChipRow, CommandBar, FilterGroup, FilterPanel, FiltersButton, SegCounts, ToggleChip,
} from '@/components/ds/FilterBar';
import { Button } from '@/components/ds/Button';
import { type Folder, type FolderItem, type SavedFilter, foldersFor } from '@/lib/inbox-folders';
import { Icon } from './Icon';

type Option = { value: string; label: string };

/** What the Inbox hands the bar: its owner and channel pickers, New Text, and the folder state. */
export type DeskBar = {
  /** Whose inbox (or mailbox on Email); null or one choice draws nothing. */
  owner: { value: string; options: readonly Option[]; onChange: (v: string) => void } | null;
  channel: { value: string; options: readonly Option[]; onChange: (v: string) => void };
  onNew: (() => void) | null;
  /** Ghost beside the dialer, whose call button is that view's one primary action. */
  newQuiet?: boolean;
  /** The channel the folders apply to; null on All, whose list keeps its own folders. */
  kind: FolderItem['kind'] | null;
  folder: Folder;
  onFolder: (f: Folder) => void;
  saved: readonly SavedFilter[];
  /** The saved filter in force (the All list applies them), if one is. */
  savedId?: string | null;
  onSaved: (f: SavedFilter) => void;
  onRemoveSaved: (f: SavedFilter) => void;
  /** Null where the panel itself saves the filter (the All list). */
  onNewFilter: (() => void) | null;
  blasts: readonly { deal_id: number; address: string }[];
  blastDeal: number | null;
  onBlast: ((d: number | null) => void) | null;
  onQuickReplies: (() => void) | null;
};

/** The folders that mean work, as chips; the rest (Opted out, Archived) fold into the panel. */
const WORK: readonly Folder[] = ['unread', 'missed', 'unreplied', 'awaiting', 'scheduled'];

export function InboxBar({ bar, counts, search = null, groups = null, chips = [], extraCount = 0, onClearExtra, initialOpen = false, saveSlot = null }: {
  bar: DeskBar;
  /** Folder counts on this channel (every folder on All, `kind` null); null draws no folders. */
  counts: Record<Folder, number> | null;
  search?: ReactNode;
  /** The caller's own FilterGroups, first in the panel. */
  groups?: ReactNode;
  /** The caller's filters that are on, as removable chips. */
  chips?: readonly ActiveChip[];
  /** How many of the caller's panel filters are on. */
  extraCount?: number;
  onClearExtra?: () => void;
  /** Open the panel on mount: New Saved Filter pressed on another channel lands here. */
  initialOpen?: boolean;
  /** Where the filter set here is saved under a name (the All list). */
  saveSlot?: ReactNode;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(initialOpen);
  const folders = counts ? foldersFor(bar.kind) : [];
  const work = folders.filter((f) => WORK.includes(f.id));
  const more = folders.filter((f) => f.id !== 'all' && !WORK.includes(f.id));
  const blastName = bar.blastDeal == null ? null : bar.blasts.find((b) => b.deal_id === bar.blastDeal)?.address ?? `Deal ${bar.blastDeal}`;
  const folderInPanel = more.find((f) => f.id === bar.folder) ?? null;
  const hasPanel = !!counts && (more.length > 0 || !!groups || bar.saved.length > 0 || bar.blasts.length > 0 || !!bar.onQuickReplies);
  const count = (folderInPanel ? 1 : 0) + (blastName ? 1 : 0) + extraCount;

  const active: ActiveChip[] = [
    ...(folderInPanel ? [{ key: 'folder', label: folderInPanel.label, name: `the ${folderInPanel.label} folder`, onRemove: () => bar.onFolder('all') }] : []),
    ...(blastName && bar.onBlast ? [{ key: 'blast', label: `Blast: ${blastName}`, name: `the ${blastName} blast`, onRemove: () => bar.onBlast?.(null) }] : []),
    ...chips,
  ];
  const clear = () => {
    if (bar.folder !== 'all') bar.onFolder('all');
    if (bar.blastDeal != null) bar.onBlast?.(null);
    onClearExtra?.();
  };
  const pick = (f: Folder) => bar.onFolder(bar.folder === f ? 'all' : f);

  return (
    <div className="tk-ibar">
      <CommandBar label="Messages">
        {search}
        {bar.owner && bar.owner.options.length > 1 ? (
          <BarSelect label="Inbox" value={bar.owner.value} options={bar.owner.options} onChange={bar.owner.onChange} />
        ) : null}
        {/* Channels swap in one tap: a row of buttons, not a dropdown nobody opens. */}
        <SegCounts label="Channel" value={bar.channel.value}
          items={bar.channel.options.map((o) => ({ key: o.value, label: o.label, count: null }))}
          onChange={bar.channel.onChange} />
        {hasPanel ? <FiltersButton open={open} count={count} controls={panelId} onToggle={() => setOpen((v) => !v)} /> : null}
        {bar.onNew ? (
          <Button kind={bar.newQuiet ? 'ghost' : 'primary'} className="tk-ibar-new" icon={<Icon name="edit" size={14} />} onClick={bar.onNew} aria-label="New Text"
            title="Text any number: one that already has a thread opens it, with its history">
            {/* The label folds to the icon on a phone so the bar keeps to two rows. */}
            <span className="tk-ibar-new-l">New Text</span>
          </Button>
        ) : null}
      </CommandBar>

      {work.length > 0 || active.length > 0 ? (
        <ChipRow label="Folders and filters on">
          {work.map((f) => (
            <ToggleChip key={f.id} on={bar.folder === f.id} onClick={() => pick(f.id)} count={counts?.[f.id] ?? null} title={f.hint}>
              {f.label}
            </ToggleChip>
          ))}
          <ActiveChips chips={active} onClear={clear} />
        </ChipRow>
      ) : null}

      {hasPanel ? (
        <FilterPanel id={panelId} open={open} onDone={() => setOpen(false)} onReset={count ? clear : undefined}>
          {groups}
          {more.length > 0 ? (
            <FilterGroup label="Folder">
              {more.map((f) => (
                <ToggleChip key={f.id} on={bar.folder === f.id} onClick={() => pick(f.id)} count={counts?.[f.id] ?? null} title={f.hint}>
                  {f.label}
                </ToggleChip>
              ))}
            </FilterGroup>
          ) : null}
          {bar.blasts.length > 0 && bar.onBlast ? (
            <FilterGroup label="Deal blasts">
              {bar.blasts.map((b) => (
                <ToggleChip key={b.deal_id} on={bar.blastDeal === b.deal_id} onClick={() => bar.onBlast?.(bar.blastDeal === b.deal_id ? null : b.deal_id)}
                  title={bar.blastDeal === b.deal_id ? 'Back to every thread' : `Only buyers the ${b.address} blast texted`}>
                  {b.address}
                </ToggleChip>
              ))}
            </FilterGroup>
          ) : null}
          <FilterGroup label="Saved filters">
            {bar.saved.map((s) => (
              <span key={s.id} className="tk-ibar-saved">
                <button type="button" className="ds-fb-chip" aria-pressed={bar.savedId === s.id} onClick={() => bar.onSaved(s)} title={`Apply “${s.name}” on the All list`}>{s.name}</button>
                <button type="button" className="tk-ibar-x" aria-label={`Delete the saved filter ${s.name}`} title={`Delete ${s.name}`} onClick={() => bar.onRemoveSaved(s)}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            ))}
            {saveSlot}
            {bar.onNewFilter ? <button type="button" className="ds-fb-link" onClick={bar.onNewFilter}>New Saved Filter</button> : null}
            {bar.onQuickReplies ? <button type="button" className="ds-fb-link" onClick={bar.onQuickReplies}>Quick Replies</button> : null}
          </FilterGroup>
        </FilterPanel>
      ) : null}
    </div>
  );
}
