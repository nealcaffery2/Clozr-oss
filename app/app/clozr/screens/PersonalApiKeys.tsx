'use client';

import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { guardedFetch } from '@/lib/read-only';
import { supabase, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '@/lib/supabase';

type ApiKey = { id: string; label: string; expires_at: string };
type IssuedKey = ApiKey & { key: string };
const endpoint = SUPABASE_URL + '/functions/v1/clozr-api';
const line: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' };
const field: CSSProperties = { minHeight: 34, maxWidth: '100%', border: '1px solid var(--divider, #e4e4e7)', borderRadius: 8, padding: '0 9px', background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', fontFamily: 'inherit', fontSize: '12.5px' };
const button: CSSProperties = { ...field, cursor: 'pointer', fontWeight: 600 };

class ApiAccessUnavailable extends Error {}

async function keys<T>(method = 'GET', payload?: object): Promise<T> {
  const token = (await supabase?.auth.getSession())?.data.session?.access_token;
  if (!token) throw new Error('Sign in again to manage API keys.');
  const response = await guardedFetch(endpoint + '/keys', {
    method,
    headers: { Authorization: 'Bearer ' + token, apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    const failure = result as { error?: string; code?: string };
    if (failure.code === 'api_access_unavailable') throw new ApiAccessUnavailable();
    throw new Error(failure.error || 'Could not load API keys.');
  }
  return result as T;
}

export function PersonalApiKeys({ card, userId }: { card: CSSProperties; userId: string }) {
  const [available, setAvailable] = useState(false);
  const [items, setItems] = useState<ApiKey[]>([]);
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState<IssuedKey | null>(null);
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('Loading keys…');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    keys<ApiKey[]>().then((data) => {
      if (active) { setAvailable(true); setItems(data); setStatus(''); }
    }).catch((err: Error) => {
      if (!active) return;
      if (err instanceof ApiAccessUnavailable) setAvailable(false);
      else { setAvailable(true); setError(err.message); setStatus(''); }
    });
    return () => { active = false; };
  }, [userId]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy('create');
    setError('');
    setStatus('');
    try {
      const { key, ...row } = await keys<IssuedKey>('POST', { label });
      setItems((current) => [row, ...current]);
      setIssued({ ...row, key });
      setLabel('');
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(''); }
  }

  async function revoke(key: ApiKey) {
    if (!window.confirm('Revoke ' + key.label + '? Apps using this key will lose access.')) return;
    setBusy(key.id);
    setError('');
    setStatus('');
    try {
      await keys('DELETE', { id: key.id });
      setItems((current) => current.filter(({ id }) => id !== key.id));
      setIssued((current) => current?.id === key.id ? null : current);
      setStatus('Key revoked.');
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(''); }
  }

  async function copy(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setStatus('Key copied.');
      setError('');
    } catch { setError('Copy the key from the field.'); }
  }

  if (!available) return null;

  return (
    <section style={card} aria-labelledby="personal-api-keys">
      <h2 className="t-title" id="personal-api-keys" style={{ margin: 0 }}>Personal API and MCP keys</h2>
      <p className="t-meta">Keys use your Clozr account permissions and expire after 90 days.</p>
      <div className="t-meta" style={{ display: 'grid', gap: 6, marginBottom: 14, overflowWrap: 'anywhere' }}>
        <span>API endpoint <code>{endpoint}/v1</code></span>
        <span>MCP endpoint <code>{endpoint}/mcp</code></span>
        <a href="/developer/clozr-api.md" target="_blank" rel="noreferrer">API and MCP setup guide</a>
      </div>
      <form onSubmit={(event) => void create(event)} style={{ display: 'grid', gap: 5 }}>
        <label htmlFor="personal-key-label" className="t-meta">Key name</label>
        <div style={line}>
          <input id="personal-key-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} required style={field} />
          <button type="submit" className="dc3" disabled={!!busy || !!issued || !label.trim()} style={{ ...button, color: '#fff', background: '#0A8560', opacity: busy || issued || !label.trim() ? 0.55 : 1 }}>
            {busy === 'create' ? 'Creating…' : 'Create key'}
          </button>
        </div>
      </form>
      {issued && (
        <div style={{ display: 'grid', gap: 6, marginTop: 14 }}>
          <label htmlFor="personal-key-value" className="t-meta">Copy this key now. Clozr shows it once.</label>
          <input id="personal-key-value" style={{ ...field, width: '100%', boxSizing: 'border-box', fontFamily: 'monospace' }} value={issued.key} readOnly onFocus={(event) => event.target.select()} />
          <div style={line}>
            <button type="button" className="dc3" style={button} onClick={() => void copy(issued.key)}>Copy key</button>
            <button type="button" className="dc3" style={button} onClick={() => { setIssued(null); setStatus(''); }}>Done</button>
          </div>
        </div>
      )}
      {items.length > 0 && (
        <ul style={{ padding: 0, listStyle: 'none', margin: '14px 0 0' }}>
          {items.map((key) => (
            <li key={key.id} style={{ ...line, justifyContent: 'space-between', borderTop: '1px solid var(--divider, #e4e4e7)', padding: '7px 0' }}>
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <strong style={{ fontSize: 13 }}>{key.label}</strong>
                <div className="t-meta">Expires {new Date(key.expires_at).toLocaleDateString()}</div>
              </div>
              <button type="button" className="dc3" style={button} disabled={!!busy} aria-label={'Revoke ' + key.label} onClick={() => void revoke(key)}>
                {busy === key.id ? 'Revoking…' : 'Revoke'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {status && <p className="t-meta" role="status">{status}</p>}
      {error && <p className="t-meta" role="alert" style={{ color: 'var(--negative, #b91c1c)' }}>{error}</p>}
    </section>
  );
}
