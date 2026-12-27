// The flow as a canvas: a card per node with its routes listed on it, a wire
// from each route to the node it leads to, drag to move, pan and zoom, a
// palette to add nodes, a minimap, and a side panel that edits the selected
// node with the same fields the list editor uses. No graph library: the cards
// have a fixed shape (lib/voice-agent-flow-layout.ts), so wires are computed.
//
// Positions live on the nodes (settings.x / y) and save with the flow.
'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code, Copy, Mail, Maximize2, MessageSquare, MessageSquareReply, Minimize2, Minus, Phone, Plus, Search, Shuffle, Sparkles, Trash2, Wand2, X } from '@/lib/icons';
import { CARD, ZOOM, autoArrange, bounds, cardHeight, duplicateNode, fitView, openView, positions, routesFrom, wires, withPositions, type Point, type View } from '@/lib/voice-agent-flow-layout';
import { uniqueId } from '@/lib/voice-agent-console';
import { FLOW_LIMITS, NODE_LABEL, NODE_TYPES, type Flow, type FlowNode, type NodeType } from '@/supabase/functions/_shared/voice-agent-flow';
import { ConfirmDialog, ghost, GREEN, INK, MUTED, RED } from '../kit';
import { NodeFields } from './NodeFields';

const ICON: Record<NodeType, React.ComponentType<{ size?: number; 'aria-hidden'?: boolean | 'true' }>> = {
  conversation: MessageSquare, extract_variable: Code, logic_split: Shuffle, function: Wand2, sms: MessageSquareReply, email: Mail,
  call_transfer: Phone, agent_transfer: Sparkles, end: X,
};
const PANEL_W = 380;
const tool: React.CSSProperties = { ...ghost, height: 32, padding: '0 10px', fontSize: 12.5 };
const square: React.CSSProperties = { ...ghost, width: 32, height: 32, padding: 0, justifyContent: 'center' };
const bar: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, padding: 6, background: 'var(--surface, #fff)', border: '1px solid var(--edge, #dde2ea)', borderRadius: 10, boxShadow: 'var(--elev-1)' };

export function FlowCanvas({ flow, edit, off, canEdit }: { flow: Flow; edit: (fn: (f: Flow) => Flow) => void; off: boolean; canEdit: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 40, y: 40, k: 1 });
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [find, setFind] = useState('');
  /** The step waiting on a yes before it is deleted with its routes. */
  const [doomed, setDoomed] = useState<string | null>(null);
  /** A card being dragged: where it is now, before the move is written to the flow. */
  const [drag, setDrag] = useState<{ key: string; at: Point } | null>(null);
  const fitted = useRef(false);

  const base = useMemo(() => positions(flow), [flow]);
  const pos = useMemo(() => (drag ? { ...base, [drag.key]: drag.at } : base), [base, drag]);
  const lines = useMemo(() => wires(flow, pos), [flow, pos]);
  const box = useMemo(() => bounds(flow, pos), [flow, pos]);
  const sel = selected ? flow.nodes.findIndex((n) => n.key === selected) : -1;
  const narrow = size.w > 0 && size.w < 640;
  const panelOpen = sel >= 0;
  /** The canvas area not covered by the side panel. */
  const free = { w: Math.max(200, size.w - (panelOpen && !narrow ? PANEL_W : 0)), h: size.h };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => setView(fitView(box, free.w, free.h)), [box, free.w, free.h]);
  // Fit once, when the canvas first has a size.
  useEffect(() => {
    if (fitted.current || !size.w || !size.h) return;
    fitted.current = true;
    // Clear of the palette on a wide canvas.
    // On a phone the palette and the toolbar sit across the top instead.
    setView(openView(flow, base, size.w, size.h, canEdit && size.w >= 640 ? 150 : 0, size.w >= 640 ? 64 : 164));
  }, [size.w, size.h, flow, base, canEdit]);

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => setView((v) => {
    const k = Math.max(ZOOM.min, Math.min(ZOOM.max, v.k * factor));
    return { k, x: cx - ((cx - v.x) / v.k) * k, y: cy - ((cy - v.y) / v.k) * k };
  }), []);
  const center = useCallback((key: string) => {
    const p = pos[key];
    if (!p) return;
    setView((v) => ({ ...v, x: free.w / 2 - (p.x + CARD.w / 2) * v.k, y: free.h / 2 - (p.y + 60) * v.k }));
  }, [pos, free.w, free.h]);

  // The wheel pans; with Ctrl or Cmd (and a trackpad pinch) it zooms on the pointer. Not passive, so the page stays put.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-flow-panel]')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // Escape leaves the full-window view, then closes the panel.
  useEffect(() => {
    if (!expanded && !panelOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key !== 'Escape') return; if (panelOpen) setSelected(null); else setExpanded(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded, panelOpen]);

  // ---- pointer: pan the background, drag a card ----
  const gesture = useRef<{ kind: 'pan'; sx: number; sy: number; vx: number; vy: number } | { kind: 'card'; key: string; sx: number; sy: number; px: number; py: number; moved: boolean } | null>(null);
  const onBackgroundDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    gesture.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  };
  const onCardDown = (e: React.PointerEvent, key: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    gesture.current = { kind: 'card', key, sx: e.clientX, sy: e.clientY, px: pos[key].x, py: pos[key].y, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const dx = e.clientX - g.sx; const dy = e.clientY - g.sy;
    if (g.kind === 'pan') { setView((v) => ({ ...v, x: g.vx + dx, y: g.vy + dy })); return; }
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (canEdit && !off) setDrag({ key: g.key, at: { x: g.px + dx / view.k, y: g.py + dy / view.k } });
  };
  const onUp = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.kind !== 'card') return;
    if (!g.moved) { setSelected(g.key); return; }
    // The first move pins every card where it is, so a later auto-placed node cannot shuffle the rest.
    if (drag) edit((f) => withPositions(f, { ...positions(f), [drag.key]: drag.at }));
    setDrag(null);
  };
  const nudge = (key: string, dx: number, dy: number) => edit((f) => { const p = positions(f); return withPositions(f, { ...p, [key]: { x: p[key].x + dx, y: p[key].y + dy } }); });

  // ---- edits ----
  const addNode = (type: NodeType) => {
    const key = uniqueId(type === 'conversation' ? 'step' : type, flow.nodes.map((n) => n.key));
    // In the middle of what is on screen.
    const at = { x: Math.round((free.w / 2 - view.x) / view.k - CARD.w / 2), y: Math.round((free.h / 2 - view.y) / view.k - 60) };
    edit((f) => {
      const node: FlowNode = { key, type, title: `${NODE_LABEL[type]} ${f.nodes.filter((n) => n.type === type).length + 1}`, instruction: 'prompt', body: '', settings: { x: at.x, y: at.y, ...(type === 'end' ? { outcome: 'success' as const } : {}) } };
      return { ...withPositions(f, positions(f)), nodes: [...withPositions(f, positions(f)).nodes, node] };
    });
    setSelected(key);
  };
  const removeNode = (key: string) => { setDoomed(null); edit((f) => ({ ...f, nodes: f.nodes.filter((n) => n.key !== key), routes: f.routes.filter((r) => r.from !== key && r.to !== key) })); setSelected(null); };
  const duplicate = (key: string) => { const nk = uniqueId(key, flow.nodes.map((n) => n.key)); edit((f) => duplicateNode(withPositions(f, positions(f)), key, nk)); setSelected(nk); };
  const arrange = () => { edit((f) => withPositions(f, autoArrange(f))); fitted.current = false; setSize((s) => ({ ...s })); };
  const runFind = (q: string) => {
    setFind(q);
    const hit = q.trim() ? flow.nodes.find((n) => n.title.toLowerCase().includes(q.trim().toLowerCase())) : null;
    if (hit) { setSelected(hit.key); center(hit.key); }
  };
  const full = flow.nodes.length >= FLOW_LIMITS.nodes;
  const found = find.trim() && !flow.nodes.some((n) => n.title.toLowerCase().includes(find.trim().toLowerCase()));

  // ---- minimap ----
  const mm = { w: 168, h: 112 };
  const pad = 80;
  const mb = { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 };
  const ms = Math.min(mm.w / mb.w, mm.h / mb.h);
  const onMini = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const wx = mb.x + (e.clientX - r.left) / ms; const wy = mb.y + (e.clientY - r.top) / ms;
    setView((v) => ({ ...v, x: free.w / 2 - wx * v.k, y: free.h / 2 - wy * v.k }));
  };

  // The dot grid thins out as you zoom away, so it never turns into a grey wash.
  let grid = 24 * view.k;
  while (grid < 14) grid *= 2;
  return (
    <>
    <style>{`.va-flow-card:focus-visible{outline:2px solid ${GREEN};outline-offset:2px}.va-flow-find:focus-within{box-shadow:0 0 0 2px color-mix(in srgb, ${GREEN} 35%, transparent)}`}</style>
    <div ref={root} className="va-flow-canvas" data-expanded={expanded || undefined}
      style={{
        position: expanded ? 'fixed' : 'relative', inset: expanded ? 0 : undefined, zIndex: expanded ? 90 : undefined, height: expanded ? '100dvh' : 'min(72vh, 680px)', minHeight: 420,
        overflow: 'hidden', borderRadius: expanded ? 0 : 12, border: expanded ? 0 : '1px solid var(--edge, #dde2ea)', background: 'var(--canvas, #fafafa)', touchAction: 'none', userSelect: 'none',
        backgroundImage: 'radial-gradient(var(--line, #d4d4d8) 1px, transparent 1px)', backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${view.x}px ${view.y}px`,
      }}>
      {/* The background takes the pan; cards sit above it. */}
      <div aria-hidden="true" onPointerDown={onBackgroundDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} style={{ position: 'absolute', inset: 0, cursor: 'grab' }} />

      <div style={{ position: 'absolute', left: 0, top: 0, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, transformOrigin: '0 0', pointerEvents: 'none' }}>
        <svg aria-hidden="true" width="1" height="1" style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible' }}>
          <defs>
            <marker id="va-flow-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="var(--muted, #52525b)" /></marker>
            <marker id="va-flow-arrow-on" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill={GREEN} /></marker>
          </defs>
          {lines.map((l) => {
            const on = selected === l.from || selected === l.to;
            return <path key={l.at} d={l.d} fill="none" stroke={on ? GREEN : 'var(--muted, #52525b)'} strokeOpacity={on ? 1 : 0.45} strokeWidth={on ? 2 : 1.5} markerEnd={`url(#va-flow-arrow${on ? '-on' : ''})`} />;
          })}
        </svg>

        {flow.nodes.map((n, i) => {
          const p = pos[n.key];
          const routes = routesFrom(flow, n.key);
          const Icon = ICON[n.type];
          const on = selected === n.key;
          return (
            <div key={n.key} role="button" tabIndex={0} aria-pressed={on} aria-label={`${n.title}, ${NODE_LABEL[n.type]}, ${routes.length} ${routes.length === 1 ? 'route' : 'routes'}. Enter to edit, Alt and the arrow keys to move.`}
              className="va-flow-card"
              onPointerDown={(e) => onCardDown(e, n.key)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(n.key); }
                else if (e.altKey && canEdit && !off && e.key.startsWith('Arrow')) { e.preventDefault(); nudge(n.key, e.key === 'ArrowLeft' ? -24 : e.key === 'ArrowRight' ? 24 : 0, e.key === 'ArrowUp' ? -24 : e.key === 'ArrowDown' ? 24 : 0); }
              }}
              style={{
                position: 'absolute', left: p.x, top: p.y, width: CARD.w, height: cardHeight(routes.length), pointerEvents: 'auto', cursor: canEdit && !off ? 'grab' : 'pointer',
                background: 'var(--surface, #fff)', border: `1px solid ${on ? GREEN : 'var(--edge, #dde2ea)'}`, borderRadius: 10, boxShadow: on ? `0 0 0 3px color-mix(in srgb, ${GREEN} 22%, transparent), var(--elev-2)` : 'var(--elev-1)',
                overflow: 'hidden', zIndex: on || drag?.key === n.key ? 2 : 1,
              }}>
              <div style={{ height: CARD.head, display: 'flex', alignItems: 'center', gap: 8, padding: '0 10px', borderBottom: '1px solid var(--divider-2, #f0f0f1)', background: 'var(--band, #f6f8fb)' }}>
                <span style={{ color: MUTED, display: 'grid', flex: 'none' }}><Icon size={15} aria-hidden="true" /></span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: INK, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{n.title}</span>
                {i === 0 ? <span style={chip}>Start</span> : null}
                {n.settings.global ? <span style={chip}>Global</span> : null}
              </div>
              <div style={{ height: CARD.preview, padding: '6px 10px', fontSize: 12, lineHeight: '16px', color: 'var(--muted, #52525b)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                {n.body || (n.type === 'call_transfer' ? (n.settings.transfer_to === 'number' ? `Transfers to ${n.settings.number || 'a number'}` : 'Transfers to the rep on the lead') : NODE_LABEL[n.type])}
              </div>
              {routes.length === 0 ? (
                <div style={{ ...row, color: 'var(--subtle, #a1a1aa)' }}>{n.type === 'end' ? 'Ends the call' : 'No routes out'}</div>
              ) : routes.map(({ r, at }) => (
                <div key={at} style={row} title={r.condition || 'Always'}>
                  <span style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.condition || 'Always'}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>

      {flow.nodes.length === 0 ? (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted, #52525b)' }}>No steps yet. Add the first one from the list on the left.</p>
        </div>
      ) : null}

      {/* Palette */}
      {canEdit ? (
        <div style={{ ...bar, position: 'absolute', left: 10, top: 10, flexDirection: narrow ? 'row' : 'column', alignItems: 'stretch', maxWidth: narrow ? 'calc(100% - 20px)' : undefined, overflowX: narrow ? 'auto' : undefined, gap: 2 }}>
          {!narrow ? <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted, #52525b)', padding: '2px 6px 4px' }}>Add a step</span> : null}
          {NODE_TYPES.map((t) => {
            const Icon = ICON[t];
            return (
              <button key={t} type="button" className="va-btn va-ghost" disabled={off || full} onClick={() => addNode(t)} aria-label={`Add a ${NODE_LABEL[t].toLowerCase()} step`}
                style={{ display: 'flex', alignItems: 'center', gap: 8, height: 30, padding: '0 8px', border: 0, borderRadius: 7, background: 'transparent', color: INK, fontSize: 12.5, cursor: off || full ? 'default' : 'pointer', whiteSpace: 'nowrap', opacity: off || full ? 0.5 : 1 }}>
                <span style={{ color: MUTED, display: 'grid' }}><Icon size={14} aria-hidden="true" /></span>{NODE_LABEL[t]}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Toolbar */}
      <div style={{ ...bar, position: 'absolute', right: (panelOpen && !narrow ? PANEL_W : 0) + 10, top: narrow && canEdit ? 62 : 10, flexWrap: 'wrap', justifyContent: 'flex-end', maxWidth: 'calc(100% - 20px)' }}>
        <label className="va-flow-find" style={{ display: 'flex', alignItems: 'center', gap: 6, height: 32, padding: '0 8px', border: `1px solid ${found ? '#f87171' : 'var(--edge, #dde2ea)'}`, borderRadius: 8, background: 'var(--canvas, #fafafa)' }}>
          <span style={{ color: MUTED, display: 'grid' }}><Search size={14} aria-hidden="true" /></span>
          <span className="cz-sr-only" style={srOnly}>Find a step</span>
          <input value={find} onChange={(e) => runFind(e.target.value)} placeholder={'Find a step' + String.fromCharCode(8230)} spellCheck={false} autoComplete="off"
            style={{ width: 120, border: 0, outline: 0, background: 'transparent', color: INK, fontSize: 12.5 }} />
        </label>
        <button type="button" className="va-btn va-ghost" style={square} aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2, free.w / 2, free.h / 2)}><Minus size={14} aria-hidden="true" /></button>
        <span aria-live="polite" style={{ minWidth: 40, textAlign: 'center', fontSize: 12, color: 'var(--muted, #52525b)', fontVariantNumeric: 'tabular-nums' }}>{Math.round(view.k * 100)}%</span>
        <button type="button" className="va-btn va-ghost" style={square} aria-label="Zoom in" onClick={() => zoomAt(1.2, free.w / 2, free.h / 2)}><Plus size={14} aria-hidden="true" /></button>
        <button type="button" className="va-btn va-ghost" style={tool} onClick={fit}>Fit</button>
        {canEdit ? <button type="button" className="va-btn va-ghost" style={tool} disabled={off} onClick={arrange}>Arrange</button> : null}
        <button type="button" className="va-btn va-ghost" style={square} aria-label={expanded ? 'Leave the full window view' : 'Use the full window'} aria-pressed={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
        </button>
      </div>

      {/* Minimap */}
      {flow.nodes.length > 1 && !narrow ? (
        <svg role="img" aria-label="Map of the flow. Click to move there." width={mm.w} height={mm.h} onPointerDown={onMini}
          style={{ position: 'absolute', right: (panelOpen ? PANEL_W : 0) + 10, bottom: 10, background: 'var(--surface, #fff)', border: '1px solid var(--edge, #dde2ea)', borderRadius: 8, boxShadow: 'var(--elev-1)', cursor: 'pointer' }}>
          <g transform={`translate(${(mm.w - mb.w * ms) / 2}, ${(mm.h - mb.h * ms) / 2}) scale(${ms}) translate(${-mb.x}, ${-mb.y})`}>
            {flow.nodes.map((n) => <rect key={n.key} x={pos[n.key].x} y={pos[n.key].y} width={CARD.w} height={cardHeight(routesFrom(flow, n.key).length)} rx={12} fill={selected === n.key ? GREEN : 'var(--line, #d4d4d8)'} />)}
            <rect x={-view.x / view.k} y={-view.y / view.k} width={free.w / view.k} height={free.h / view.k} fill="none" stroke={GREEN} strokeWidth={2 / ms} rx={6 / ms} />
          </g>
        </svg>
      ) : null}

      {/* The selected node */}
      {panelOpen ? (
        <aside data-flow-panel aria-label={`Edit ${flow.nodes[sel].title}`}
          style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: narrow ? '100%' : PANEL_W, display: 'flex', flexDirection: 'column', background: 'var(--surface, #fff)', borderLeft: '1px solid var(--edge, #dde2ea)', boxShadow: 'var(--elev-3)', userSelect: 'text', touchAction: 'auto', zIndex: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--band-line, #e3e8ef)', background: 'var(--band, #f6f8fb)' }}>
            <h3 style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 13.5, fontWeight: 600, color: INK, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{flow.nodes[sel].title || 'Untitled step'}</h3>
            {canEdit ? (
              <>
                <button type="button" className="va-btn va-ghost" style={square} aria-label="Duplicate this step" disabled={off || full} onClick={() => duplicate(flow.nodes[sel].key)}><Copy size={14} aria-hidden="true" /></button>
                <button type="button" className="va-btn va-ghost" style={{ ...square, color: RED }} aria-label="Delete this step and its routes" disabled={off} onClick={() => setDoomed(flow.nodes[sel].key)}><Trash2 size={14} aria-hidden="true" /></button>
              </>
            ) : null}
            <button type="button" className="va-btn va-ghost" style={square} aria-label="Close the step panel" onClick={() => setSelected(null)}><X size={14} aria-hidden="true" /></button>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '14px 14px 20px', overscrollBehavior: 'contain' }}>
            <NodeFields flow={flow} index={sel} edit={edit} off={off} canEdit={canEdit} narrow />
          </div>
        </aside>
      ) : null}
    </div>
    {doomed ? (
      <ConfirmDialog title="Delete this step?" titleId="va-flow-delete" confirmLabel="Delete step" onConfirm={() => removeNode(doomed)} onClose={() => setDoomed(null)}>
        {(() => { const n = flow.nodes.find((x) => x.key === doomed); const lost = flow.routes.filter((r) => r.from === doomed || r.to === doomed).length; return `${n?.title || 'This step'} and ${lost} ${lost === 1 ? 'route' : 'routes'} to or from it are removed. Nothing changes on calls until you save and publish.`; })()}
      </ConfirmDialog>
    ) : null}
    </>
  );
}

const chip: React.CSSProperties = { flex: 'none', fontSize: 10.5, fontWeight: 600, color: 'var(--muted, #52525b)', background: 'var(--inset, #eef1f6)', border: '1px solid var(--inset-line, #dde3ec)', borderRadius: 5, padding: '1px 5px' };
const row: React.CSSProperties = { height: CARD.row, display: 'flex', alignItems: 'center', padding: '0 10px', fontSize: 11.5, color: 'var(--ink-3, #3f3f46)', borderTop: '1px solid var(--divider-2, #f0f0f1)' };
const srOnly: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
