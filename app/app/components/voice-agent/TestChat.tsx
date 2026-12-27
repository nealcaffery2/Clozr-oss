// A test as text: type to the agent instead of talking to it. Same agent, same
// prompt and tools, no microphone and no audio. Useful for checking what the
// agent says on each step of a flow without placing a call.
'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { Api, TestVersion } from '@/lib/voice-agent-client';
import { startDemoChat, startTextChat, type ChatHandle } from '@/lib/voice-agent-session';
import { Banner, Section, Spinner, ghost, input, primary, INK, MUTED } from './kit';

type Line = { id: number; role: 'agent' | 'user' | 'tool'; text: string };
type Phase = 'idle' | 'starting' | 'live' | 'ended';

export function TestChat({ api, agentKey, ready, callerAs, version }: {
  api: Api; agentKey: string;
  /** Published, so there is an agent to talk to. */
  ready: boolean;
  callerAs: 'seller' | 'buyer';
  /** The draft to run; undefined talks to the live version. */
  version?: () => TestVersion;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [waiting, setWaiting] = useState(false);
  const handle = useRef<ChatHandle | null>(null);
  const seq = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);

  const push = (role: Line['role'], t: string) => setLines((l) => [...l, { id: ++seq.current, role, text: t }]);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [lines, waiting]);
  // Leaving the tab or switching agents ends the chat.
  useEffect(() => () => { void handle.current?.end(); handle.current = null; }, [agentKey]);

  async function start() {
    setPhase('starting'); setError(null); setLines([]); setWaiting(true);
    const s = await api.startTestSession(agentKey, { sample: callerAs }, version?.());
    if (!s.ok) { setError(s.error); setPhase('idle'); setWaiting(false); return; }
    const ev = {
      onStatus: (st: string) => { if (st === 'connected') { setPhase('live'); box.current?.focus(); } if (st === 'ended') { setPhase('ended'); setWaiting(false); handle.current = null; } },
      onSpeaking: () => undefined,
      onLine: (_r: 'agent' | 'user', t: string) => { setWaiting(false); push('agent', t); },
      onTool: (name: string, p: 'start' | 'done' | 'error') => { if (p !== 'start') push('tool', p === 'error' ? `${name} failed` : `Ran ${name}`); },
      onError: (m: string) => setError(/override|not allowed/i.test(m) ? `${m} Publish this agent once more to allow text chat, then try again.` : m),
    };
    try {
      handle.current = api.demo ? startDemoChat(s.data, ev) : await startTextChat(s.data, ev);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : 'The chat could not start.');
      setPhase('idle'); setWaiting(false);
    }
  }
  function send() {
    const t = text.trim();
    if (!t || phase !== 'live' || !handle.current) return;
    push('user', t); setText(''); setWaiting(true);
    handle.current.send(t);
  }
  const end = () => { void handle.current?.end(); };

  return (
    <Section id="va-test-chat" title="Test chat" description={`Type to the agent as a sample ${callerAs === 'buyer' ? 'cash buyer' : 'seller'}. No microphone, no audio.`}
      help={api.demo ? 'Demo: the replies are scripted.' : 'Nothing is looked up or saved on a sample caller.'}
      aside={phase === 'live' ? <button type="button" className="va-btn va-ghost" style={ghost} onClick={end}>End chat</button> : undefined}>
      {error ? <div style={{ marginBottom: 12 }}><Banner tone="error">{error}</Banner></div> : null}
      {phase === 'idle' || (phase === 'ended' && !lines.length) ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <button type="button" className="va-btn va-prim" style={primary(!ready)} disabled={!ready} onClick={start}>Start a chat</button>
          {!ready ? <span style={{ fontSize: 12.5, color: MUTED }}>Publish the agent once to chat with it.</span> : null}
        </div>
      ) : (
        <>
          <div ref={scroller} role="log" aria-live="polite" aria-label="Chat with the agent" tabIndex={0}
            style={{ maxHeight: 360, minHeight: 140, overflowY: 'auto', display: 'grid', alignContent: 'start', gap: 8, padding: 12, borderRadius: 10, background: 'var(--inset, #eef1f6)', border: '1px solid var(--inset-line, #dde3ec)' }}>
            {lines.map((l) => l.role === 'tool' ? (
              <p key={l.id} style={{ margin: 0, fontSize: 12, color: MUTED, textAlign: 'center' }}>{l.text}</p>
            ) : (
              <div key={l.id} style={{ justifySelf: l.role === 'user' ? 'end' : 'start', maxWidth: 'min(85%, 60ch)' }}>
                <span style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: MUTED, marginBottom: 2, textAlign: l.role === 'user' ? 'right' : 'left' }}>{l.role === 'user' ? 'You' : 'Agent'}</span>
                <p style={{ margin: 0, padding: '8px 11px', borderRadius: 10, fontSize: 13, lineHeight: 1.5, color: INK, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: l.role === 'user' ? 'var(--mint-dim, #E7F5EF)' : 'var(--surface, #fff)', border: '1px solid var(--edge, #dde2ea)' }}>{l.text}</p>
              </div>
            ))}
            {waiting && phase !== 'ended' ? <p style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: MUTED }}><Spinner size={12} />{phase === 'starting' ? 'Connecting…' : 'The agent is typing…'}</p> : null}
            {phase === 'ended' ? <p style={{ margin: 0, fontSize: 12, color: MUTED, textAlign: 'center' }}>The chat ended.</p> : null}
          </div>
          {phase === 'ended' ? (
            <button type="button" className="va-btn va-ghost" style={{ ...ghost, marginTop: 10 }} onClick={start}>Start another chat</button>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); send(); }} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <label htmlFor="va-test-chat-box" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Your message</label>
              <input id="va-test-chat-box" ref={box} className="va-field" style={{ ...input, flex: 1, minWidth: 0 }} value={text} disabled={phase !== 'live'} placeholder="Type what the caller would say" autoComplete="off" onChange={(e) => setText(e.target.value)} />
              <button type="submit" className="va-btn va-prim" style={primary(phase !== 'live' || !text.trim())} disabled={phase !== 'live' || !text.trim()}>Send</button>
            </form>
          )}
        </>
      )}
    </Section>
  );
}
