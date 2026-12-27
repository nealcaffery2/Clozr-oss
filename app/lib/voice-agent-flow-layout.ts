// The flow canvas's geometry, with no React in it: where a node card sits, where
// each wire leaves and lands, the auto-arrange, and the variables a flow's text
// uses. Pure, so tools/voice-agent-flow-layout.test.ts can pin it.
//
// A card has a fixed shape (header, a two-line preview, one row per route), so
// a wire's start can be computed from the route's index without measuring the DOM.
import type { Flow, FlowNode, FlowRoute } from '../supabase/functions/_shared/voice-agent-flow';

export const CARD = { w: 264, head: 40, preview: 44, row: 26, pad: 8, gapX: 96, gapY: 28 };
/** Auto-arrange wraps after this many columns, so a long call does not become one unreadable ribbon. */
export const WRAP = 5;
export type Point = { x: number; y: number };
export type Positions = Record<string, Point>;

export const routesFrom = (flow: Flow, key: string): { r: FlowRoute; at: number }[] => flow.routes.map((r, at) => ({ r, at })).filter((x) => x.r.from === key);
/** Card height: header, preview, and a row per route (one empty row when it has none, so every card can take a wire). */
export const cardHeight = (routes: number) => CARD.head + CARD.preview + Math.max(1, routes) * CARD.row + CARD.pad;

/**
 * Columns by distance from the first node (breadth first), rows in the order
 * the nodes are listed, wrapping to a new band every WRAP columns. Nodes
 * nothing leads to go in a last column, so they are easy to spot. ponytail: no crossing minimisation; reach for dagre only
 * if flows grow past what a person can untangle by dragging.
 */
export function autoArrange(flow: Flow): Positions {
  const depth = new Map<string, number>();
  const first = flow.nodes[0]?.key;
  if (first) depth.set(first, 0);
  for (let queue = first ? [first] : []; queue.length;) {
    const k = queue.shift()!;
    for (const { r } of routesFrom(flow, k)) if (!depth.has(r.to)) { depth.set(r.to, depth.get(k)! + 1); queue.push(r.to); }
  }
  const last = Math.max(0, ...depth.values()) + 1;
  const cols = new Map<number, FlowNode[]>();
  for (const n of flow.nodes) { const d = depth.get(n.key) ?? last; cols.set(d, [...(cols.get(d) ?? []), n]); }
  const colHeight = (nodes: FlowNode[]) => nodes.reduce((h, n) => h + cardHeight(routesFrom(flow, n.key).length) + CARD.gapY, 0);
  // Each band is as tall as its tallest column, plus room for the wires that run back to the left.
  const bandTop: number[] = [0];
  for (let band = 0; band * WRAP <= last; band++) {
    let tallest = 0;
    for (let c = 0; c < WRAP; c++) tallest = Math.max(tallest, colHeight(cols.get(band * WRAP + c) ?? []));
    bandTop.push(bandTop[band] + tallest + 72);
  }
  const out: Positions = {};
  for (const [d, nodes] of cols) {
    let y = bandTop[Math.floor(d / WRAP)];
    for (const n of nodes) {
      out[n.key] = { x: (d % WRAP) * (CARD.w + CARD.gapX), y };
      y += cardHeight(routesFrom(flow, n.key).length) + CARD.gapY;
    }
  }
  return out;
}

/** Every node's place: the one saved on it, else where auto-arrange would put it. */
export function positions(flow: Flow): Positions {
  const auto = flow.nodes.some((n) => n.settings.x === undefined || n.settings.y === undefined) ? autoArrange(flow) : {};
  return Object.fromEntries(flow.nodes.map((n) => [n.key, n.settings.x !== undefined && n.settings.y !== undefined ? { x: n.settings.x, y: n.settings.y } : auto[n.key] ?? { x: 0, y: 0 }]));
}

/** The flow with these positions written onto its nodes. */
export const withPositions = (flow: Flow, pos: Positions): Flow => ({
  ...flow, nodes: flow.nodes.map((n) => (pos[n.key] ? { ...n, settings: { ...n.settings, x: Math.round(pos[n.key].x), y: Math.round(pos[n.key].y) } } : n)),
});

export type Wire = { at: number; from: string; to: string; d: string; mid: Point };

/** One wire per route: out of the route's row on the right edge, into the target card's header on the left. */
export function wires(flow: Flow, pos: Positions): Wire[] {
  const out: Wire[] = [];
  for (const n of flow.nodes) {
    routesFrom(flow, n.key).forEach(({ r, at }, i) => {
      const a = pos[r.from]; const b = pos[r.to];
      if (!a || !b) return;
      const x1 = a.x + CARD.w; const y1 = a.y + CARD.head + CARD.preview + i * CARD.row + CARD.row / 2;
      const x2 = b.x; const y2 = b.y + CARD.head / 2;
      // A wire going back to the left loops out wider, so it does not run through the cards between.
      const bend = Math.max(48, Math.abs(x2 - x1) / 2, x2 < x1 ? 120 : 0);
      out.push({ at, from: r.from, to: r.to, d: `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`, mid: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 } });
    });
  }
  return out;
}

/** The box around every card, for fit-to-view and the minimap. */
export function bounds(flow: Flow, pos: Positions): { x: number; y: number; w: number; h: number } {
  if (!flow.nodes.length) return { x: 0, y: 0, w: CARD.w, h: 200 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of flow.nodes) {
    const p = pos[n.key] ?? { x: 0, y: 0 };
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + CARD.w); y1 = Math.max(y1, p.y + cardHeight(routesFrom(flow, n.key).length));
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const ZOOM = { min: 0.25, max: 1.5 };
export type View = { x: number; y: number; k: number };
/** The pan and zoom that shows the whole flow inside a `w` by `h` viewport, never zoomed past 100%. */
export function fitView(b: { x: number; y: number; w: number; h: number }, w: number, h: number, margin = 40): View {
  const k = Math.max(ZOOM.min, Math.min(1, (w - margin * 2) / Math.max(1, b.w), (h - margin * 2) / Math.max(1, b.h)));
  return { k, x: (w - b.w * k) / 2 - b.x * k, y: (h - b.h * k) / 2 - b.y * k };
}

/**
 * Where a canvas opens: the whole flow when that is readable, else a readable
 * zoom on the first step, with the rest a pan away (Fit still shows it all).
 */
export function openView(flow: Flow, pos: Positions, w: number, h: number, left = 0, top = 64): View {
  const v = fitView(bounds(flow, pos), w - left, h);
  if (v.k >= 0.55) return { ...v, x: v.x + left };
  const first = pos[flow.nodes[0]?.key ?? ''] ?? { x: 0, y: 0 };
  return { k: 0.7, x: left + 24 - first.x * 0.7, y: top - first.y * 0.7 };
}

/** A copy of a node under a new key, placed beside the original, with its routes out copied too. */
export function duplicateNode(flow: Flow, key: string, newKey: string): Flow {
  const i = flow.nodes.findIndex((n) => n.key === key);
  if (i < 0) return flow;
  const n = flow.nodes[i];
  const copy: FlowNode = { ...structuredClone(n), key: newKey, title: `${n.title} copy`.slice(0, 80), settings: { ...structuredClone(n.settings), ...(n.settings.x !== undefined && n.settings.y !== undefined ? { x: n.settings.x + 32, y: n.settings.y + 32 } : {}) } };
  return { ...flow, nodes: [...flow.nodes.slice(0, i + 1), copy, ...flow.nodes.slice(i + 1)], routes: [...flow.routes, ...flow.routes.filter((r) => r.from === key).map((r) => ({ ...r, from: newKey }))] };
}

/** Move one of a node's routes up or down among that node's routes (the order they are tried in). */
export function moveRoute(flow: Flow, at: number, dir: -1 | 1): Flow {
  const mine = routesFrom(flow, flow.routes[at]?.from ?? '').map((x) => x.at);
  const j = mine[mine.indexOf(at) + dir];
  if (j === undefined) return flow;
  const routes = [...flow.routes];
  [routes[at], routes[j]] = [routes[j], routes[at]];
  return { ...flow, routes };
}

/**
 * A starter flow from an agent's script: one conversation step per section
 * that is switched on, in order, each leading to the next once it is covered,
 * with an end step after the last. The section's text becomes the step's
 * prompt as written; the routes are a first guess for a person to sharpen.
 */
export function flowFromSections(sections: { id: string; title: string; body: string; enabled: boolean }[], name = ''): Flow {
  const used = sections.filter((s) => s.enabled && (s.title.trim() || s.body.trim()));
  const keys: string[] = [];
  for (const [i, s] of used.entries()) {
    const base = (s.title || s.id).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '').slice(0, 32) || `step_${i + 1}`;
    let k = base; let n = 2;
    while (keys.includes(k) || k === 'wrap_up' || k === 'start_node') k = `${base}_${n++}`;
    keys.push(k);
  }
  const nodes: FlowNode[] = used.map((s, i) => ({ key: keys[i], type: 'conversation', title: s.title.trim().slice(0, 80) || `Step ${i + 1}`, instruction: 'prompt', body: s.body.trim().slice(0, 6000), settings: {} }));
  if (nodes.length) nodes.push({ key: 'wrap_up', type: 'end', title: 'Wrap up', instruction: 'prompt', body: 'Say what happens next in one sentence, thank them and say goodbye.', settings: { outcome: 'success' } });
  const routes: FlowRoute[] = nodes.slice(0, -1).map((n, i) => ({ from: n.key, to: nodes[i + 1].key, condition: `${n.title} is covered` }));
  return { version: 1, name: name.slice(0, 80), enabled: false, nodes, routes };
}

// ---- Variables ------------------------------------------------------------------------

/** Every {{name}} in these texts, in first-seen order. */
export function variablesIn(texts: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const m of String(t ?? '').matchAll(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}
/** The texts of a flow a variable can appear in. */
export const flowTexts = (flow: Flow | null): string[] => (flow ? [...flow.nodes.flatMap((n) => [n.body, n.settings.knowledge, n.settings.examples, n.settings.global_condition].filter((x): x is string => !!x)), ...flow.routes.map((r) => r.condition)] : []);
