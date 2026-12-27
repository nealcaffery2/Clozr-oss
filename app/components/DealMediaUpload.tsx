'use client';

import { useEffect, useRef, useState } from 'react';
import { DEAL_MEDIA_ACCEPT, dealMediaIssue, type UploadSettled } from '@/lib/deal-files';
import { Check, Upload } from '@/lib/icons';
import styles from './DealMediaUpload.module.css';

type Item = { id: string; file: File; state: 'waiting' | 'saved' | 'failed' | 'skipped'; error?: string };

export function DealMediaUpload({ disabled, upload, onUploaded }: {
  disabled?: boolean;
  upload: (files: File[], settled: UploadSettled) => Promise<unknown>;
  onUploaded: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  const mounted = useRef(false);
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [uploading, setUploading] = useState(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const start = async (files: File[], retry = false) => {
    if (active.current || disabled || !files.length) return;
    const batch = retry ? items.map((item): Item => item.state === 'failed' ? { ...item, state: 'waiting', error: undefined } : item)
      : files.map((file): Item => {
        const issue = dealMediaIssue(file);
        return { id: crypto.randomUUID(), file, state: issue ? 'skipped' : 'waiting', error: issue ?? undefined };
      });
    setItems(batch);
    const pending = new Map(batch.filter((item) => item.state === 'waiting').map((item) => [item.file, item.id]));
    if (!pending.size) return;
    active.current = true;
    setUploading(true);
    let uploaded = false;
    const settle: UploadSettled = (file, error) => {
      const id = pending.get(file);
      pending.delete(file);
      uploaded ||= error === null;
      setItems((current) => current.map((item) => item.id === id
        ? { ...item, state: error ? 'failed' : 'saved', error: error ?? undefined } : item));
    };
    try {
      await upload([...pending.keys()], settle);
    } catch {
      // A transport failure can leave some items without a completion callback.
    } finally {
      pending.forEach((_, file) => settle(file, 'Upload interrupted. Try again.'));
      active.current = false;
      setUploading(false);
      if (uploaded && mounted.current) onUploaded();
    }
  };

  const ready = !disabled && !uploading;
  const saved = items.filter((item) => item.state === 'saved').length;
  const failed = items.filter((item) => item.state === 'failed');
  const skipped = items.filter((item) => item.state === 'skipped').length;
  const total = items.length - skipped;
  const complete = saved + failed.length;

  function clearDrag() {
    depth.current = 0;
    setDragging(false);
  }

  return (
    <div className={styles.uploader}>
      <div className={styles.dropzone} data-dragging={dragging && ready} data-disabled={!ready}
        onDragEnter={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          if (ready) { depth.current++; setDragging(true); }
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = ready ? 'copy' : 'none';
        }}
        onDragLeave={(event) => {
          event.stopPropagation();
          depth.current = Math.max(0, depth.current - 1);
          if (!depth.current) setDragging(false);
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          clearDrag();
          void start(Array.from(event.dataTransfer.files));
        }}>
        <Upload size={21} aria-hidden />
        <div className={styles.copy}>
          <strong>{dragging && ready ? 'Release to upload' : 'Drop photos and videos here'}</strong>
          <span>Up to 50 MB per file</span>
        </div>
        <input ref={input} type="file" multiple accept={DEAL_MEDIA_ACCEPT} hidden onChange={(event) => {
          void start(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = '';
        }} />
        <button type="button" className={styles.browse} disabled={!ready} onClick={() => input.current?.click()}>
          {uploading ? 'Uploading…' : 'Choose files'}
        </button>
      </div>
      {!!items.length && (
        <div className={styles.queue}>
          <div className={styles.summary}>
            <span role="status">{uploading ? `Uploading… ${complete} of ${total} complete`
              : [saved ? `${saved} uploaded` : '', failed.length ? `${failed.length} failed` : '', skipped ? `${skipped} skipped` : ''].filter(Boolean).join(', ')}</span>
            {!uploading && <div className={styles.actions}>
              {failed.length > 0 && <button type="button" className={styles.action} disabled={disabled} onClick={() => void start(failed.map((item) => item.file), true)}>Retry failed</button>}
              <button type="button" className={styles.action} onClick={() => setItems([])}>Dismiss</button>
            </div>}
          </div>
          {uploading && <progress className={styles.progress} aria-label="Upload progress" max={total} value={complete} />}
          {(uploading || failed.length > 0 || skipped > 0) && (
            <ul className={styles.items} aria-label="Upload status by file">
              {items.map((item) => (
                <li key={item.id} className={styles.item} data-error={!!item.error}>
                  <span className={styles.filename} title={item.file.name}>{item.file.name}</span>
                  <span>{item.error ?? (item.state === 'saved' ? <Check size={14} aria-label="Uploaded" /> : 'Pending')}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
