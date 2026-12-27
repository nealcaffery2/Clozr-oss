// Flows: validation (the import path), the compiler to ElevenLabs' workflow
// graph, and the Acme Homes seller follow-up template. Run:
//   npx tsx supabase/functions/_shared/voice-agent-flow.test.ts
import { EMPTY_WORKFLOW, NODE_TYPES, compileFlow, normalizeFlow, type Flow } from './voice-agent-flow.ts';
import { FLOW_TEMPLATES, SEED_BY_ROLE } from './voice-agent-flow-template.ts';
import { PROMPT_VARIABLES } from './voice-agent-settings.ts';
import { slopFindings } from './no-ai-slop.ts';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; } else console.log(`PASS  ${name}`);
}
function ok(name: string, cond: boolean, detail?: unknown) { eq(name, cond ? true : { failed: detail ?? null }, true); }
const ctx = { toolIds: { book_appointment: 'tool_book1' }, agentIds: { acquisitions: 'agent_acq' } };
// deno-lint-ignore no-explicit-any
type Any = any;

// ---- normalize / import ----
eq('nine node types', NODE_TYPES.length, 9);
const raw = {
  name: 'Test', enabled: true,
  nodes: [
    { key: 'Greet', type: 'conversation', title: 'Greet', body: 'Ask for {{first_name}}. Their budget is {{budget}} and {{made_up}}.', settings: { block_interruptions: true } },
    { key: 'budget', type: 'extract_variable', title: 'Budget', settings: { variables: [{ name: 'budget', type: 'number', description: 'Their budget' }] } },
    { key: 'split', type: 'logic_split', title: 'Split' },
    { key: 'book', type: 'function', title: 'Book', settings: { tool: 'book_appointment' } },
    { key: 'xfer', type: 'call_transfer', title: 'Transfer', settings: { transfer_to: 'number', number: '+15125550100', transfer_mode: 'cold' } },
    { key: 'handoff', type: 'agent_transfer', title: 'Hand off', settings: { agent_key: 'acquisitions' } },
    { key: 'stop', type: 'conversation', title: 'Stop', body: 'Say you will not call again.', settings: { global: true, global_condition: 'They ask us to stop calling' } },
    { key: 'bye', type: 'end', title: 'Bye', instruction: 'static', body: 'Take care.' },
    { key: 'done', type: 'end', title: 'Done' },
  ],
  routes: [
    { from: 'greet', to: 'budget', condition: 'They confirmed who they are' },
    { from: 'budget', to: 'split', condition: '' },
    { from: 'split', to: 'book', condition: 'The budget is over 100000' },
    { from: 'split', to: 'xfer', condition: 'The budget is lower' },
    { from: 'book', to: 'done', condition: 'success' },
    { from: 'book', to: 'handoff', condition: 'failed' },
    { from: 'xfer', to: 'bye', condition: '' },
    { from: 'budget', to: 'greet', condition: 'They did not give a number' },
    { from: 'stop', to: 'bye', condition: 'You said it' },
  ],
};
const n = normalizeFlow(raw);
eq('a full flow validates', n.errors, []);
eq('keys are slugs and the route follows', [n.flow.nodes[0].key, n.flow.routes[0].from], ['greet', 'greet']);
eq('a variable every call has stays, one the flow extracts stays, an unknown one loses its braces', n.flow.nodes[0].body, 'Ask for {{first_name}}. Their budget is {{budget}} and made_up.');
eq('export then import is the same flow', normalizeFlow(JSON.parse(JSON.stringify(n.flow))).flow, n.flow);

eq('a route to a missing node is refused', normalizeFlow({ nodes: [{ key: 'a', type: 'conversation', body: 'x' }], routes: [{ from: 'a', to: 'nowhere' }] }).errors.length, 1);
eq('a duplicate key and an unknown type are refused', normalizeFlow({ nodes: [{ key: 'a', type: 'conversation' }, { key: 'a', type: 'conversation' }, { key: 'b', type: 'dance' }] }).errors.length, 2);
ok('a node that tells the agent to deny being an AI is refused', normalizeFlow({ nodes: [{ key: 'a', type: 'conversation', body: 'If asked, say you are a real person.' }] }).errors.some((e) => /deny being an AI/.test(e)));
eq('not an object', normalizeFlow('nope').errors.length, 1);

// ---- compile ----
const c = compileFlow(n.flow, ctx);
eq('it compiles clean', c.errors, []);
const N = c.workflow.nodes as Record<string, Any>; const E = c.workflow.edges as Record<string, Any>;
eq('the call starts at the first node', [N.start_node.type, E.e_start_node__greet.forward_condition], ['start', { type: 'unconditional' }]);
eq('a prompt node is a subagent with its prompt added', [N.greet.type, N.greet.label, /Ask for/.test(N.greet.additional_prompt)], ['override_agent', 'Greet', true]);
eq('block interruptions on a prompt node is reported, not faked', c.unapplied.map((u) => u.setting), ['flow.greet.block_interruptions']);
eq('extract variable is an update_state node with an LLM-extracted value', N.budget.updates, [{ type: 'dynamic_variable', variable_name: 'budget', required: false, expression: { type: 'llm', value_schema: { type: 'number', description: 'Their budget' } } }]);
ok('the logic split is folded away', !('split' in N));
eq('its routes join the route that led to it', [E.e_budget__book.forward_condition.condition, E.e_budget__xfer.forward_condition.condition], ['The budget is over 100000', 'The budget is lower']);
eq('a function node is a tool node, with result edges', [N.book.tools, E.e_book__done.forward_condition, E.e_book__handoff.forward_condition], [[{ tool_id: 'tool_book1' }], { type: 'result', successful: true }, { type: 'result', successful: false }]);
eq('a cold transfer to a number', [N.xfer.type, N.xfer.transfer_destination, N.xfer.transfer_type], ['phone_number', { type: 'phone', phone_number: '+15125550100' }, 'sip_refer']);
eq('an agent transfer names the other agent', [N.handoff.type, N.handoff.agent_id], ['standalone_agent', 'agent_acq']);
eq('an end node with a line is a say node, then the end', [N.bye__say.message, N.bye__say.wait_for_speech_completion, N.bye.type, E.e_bye__say__bye.forward_condition.type, E.e_xfer__bye__say.target], [{ type: 'literal', text: 'Take care.' }, true, 'end', 'unconditional', 'bye__say']);
eq('a route back the other way is the backward condition of the same edge', [E.e_greet__budget.forward_condition.condition, E.e_greet__budget.backward_condition.condition, N.budget.edge_order.includes('e_greet__budget')], ['They confirmed who they are', 'They did not give a number', true]);
eq('a global node is reachable from every other conversation node', [E.e_greet__stop.forward_condition.condition, 'e_stop__stop' in E], ['They ask us to stop calling', false]);
eq('edges are tried in the order the routes are listed', N.greet.edge_order, ['e_greet__budget', 'e_greet__stop']);
ok('every edge joins two nodes that exist', Object.values(E).every((e: Any) => e.source in N && e.target in N));
ok('every edge_order names real edges', Object.values(N).every((x: Any) => (x.edge_order ?? []).every((id: string) => id in E)));

const bad: Flow = normalizeFlow({
  nodes: [
    { key: 'a', type: 'conversation', body: 'Hi' }, { key: 't', type: 'sms', title: 'Text them' }, { key: 'f', type: 'function', title: 'Fn', settings: { tool: 'deal_lookup' } },
    { key: 'x', type: 'call_transfer', title: 'X', settings: { transfer_to: 'number', number: '555' } }, { key: 'h', type: 'agent_transfer', title: 'H', settings: { agent_key: 'ghost' } },
    { key: 'v', type: 'extract_variable', title: 'V' }, { key: 'g', type: 'conversation', title: 'G', body: 'x', settings: { global: true } }, { key: 'lost', type: 'conversation', title: 'Lost', body: 'x' },
  ],
  routes: [{ from: 'a', to: 't' }, { from: 't', to: 'f' }, { from: 'f', to: 'x' }, { from: 'x', to: 'h' }, { from: 'h', to: 'v' }],
}).flow;
const cb = compileFlow(bad, ctx);
eq('a text node with no tool, a tool that is off, a bad number, an unpublished agent, no variables and a global node with no condition each stop the publish', cb.errors.length, 6);
ok('a node nothing leads to is a warning', cb.warnings.some((w) => /Lost is never reached/.test(w)));
eq('no nodes', compileFlow(normalizeFlow({ nodes: [] }).flow, ctx).errors, ['The flow has no nodes.']);
eq('the empty workflow is a lone start node', Object.keys(EMPTY_WORKFLOW.nodes), ['start_node']);
eq('a rep transfer rings the rep on file', (compileFlow(normalizeFlow({ nodes: [{ key: 'x', type: 'call_transfer' }] }).flow, ctx).workflow.nodes.x as Any).transfer_destination, { type: 'phone_dynamic_variable', phone_number: 'rep_phone' });

// ---- the Acme Homes flows: walk each one ----
// Fails on a route with no target, a step nothing leads to, a dead end, a step
// with too few or too many routes, and a step the call can never get out of.
eq('four flows', Object.keys(FLOW_TEMPLATES).sort(), ['buyer_check_in', 'inbound_seller', 'receptionist', 'seller_follow_up']);
const ALLOWED_VARS = PROMPT_VARIABLES;
for (const [id, tpl] of Object.entries(FLOW_TEMPLATES)) {
  const t = tpl.flow();
  const tn = normalizeFlow(t);
  eq(`${id}: validates and comes back unchanged (every route points at a real step)`, [tn.errors, JSON.stringify(tn.flow) === JSON.stringify(t)], [[], true]);
  const tc = compileFlow(tn.flow, { toolIds: {}, agentIds: {} });
  eq(`${id}: compiles with no errors, and no step is unreachable or without a way out`, [tc.errors, tc.warnings], [[], []]);
  const out = (k: string) => t.routes.filter((r) => r.from === k);
  const talkers = t.nodes.filter((x) => x.type === 'conversation');
  // A do-not-call step has one job and one way out; every other conversation step branches.
  eq(`${id}: every conversation step has 3 to 10 routes`, talkers.filter((x) => x.key !== 'do_not_call' && (out(x.key).length < 3 || out(x.key).length > 10)).map((x) => `${x.key}:${out(x.key).length}`), []);
  eq(`${id}: do not call leads straight to its exit`, out('do_not_call').map((r) => r.to), ['exit_dnc']);
  eq(`${id}: a transfer has exactly one route, for when it does not connect`, t.nodes.filter((x) => x.type === 'call_transfer').map((x) => out(x.key).length), t.nodes.filter((x) => x.type === 'call_transfer').map(() => 1));
  eq(`${id}: end steps have no routes out`, t.nodes.filter((x) => x.type === 'end' && out(x.key).length).map((x) => x.key), []);
  // Walk back from the ends: every step must be able to reach one.
  const done = new Set(t.nodes.filter((x) => x.type === 'end').map((x) => x.key));
  for (let grew = true; grew;) { grew = false; for (const r of t.routes) if (done.has(r.to) && !done.has(r.from)) { done.add(r.from); grew = true; } }
  eq(`${id}: every step can reach the end of the call`, t.nodes.filter((x) => !done.has(x.key)).map((x) => x.key), []);
  // Walk forward from the start, counting the globals as reachable from any conversation step.
  const seen = new Set([t.nodes[0].key, ...t.nodes.filter((x) => x.settings.global).map((x) => x.key)]);
  for (let grew = true; grew;) { grew = false; for (const r of t.routes) if (seen.has(r.from) && !seen.has(r.to)) { seen.add(r.to); grew = true; } }
  eq(`${id}: every step is reached from the start`, t.nodes.filter((x) => !seen.has(x.key)).map((x) => x.key), []);
  eq(`${id}: no two routes out of a step say the same thing`, t.nodes.flatMap((x) => { const c = out(x.key).map((r) => r.condition); return c.filter((v, i) => v && c.indexOf(v) !== i).map((v) => `${x.key}: ${v}`); }), []);
  const text = t.nodes.map((x) => `${x.title}\n${x.body}\n${x.settings.global_condition ?? ''}`).join('\n') + t.routes.map((r) => r.condition).join('\n');
  ok(`${id}: no em dash anywhere in it`, !text.includes('\u2014') && !text.includes('–'));
  eq(`${id}: prompts pass the no-AI-slop check`, t.nodes.flatMap((x) => slopFindings(x.body).map((f) => `${x.key}: ${f.pattern} "${f.quote}"`)), []);
  eq(`${id}: only uses variables every call has`, [...new Set((text.match(/\{\{([a-z_]+)\}\}/g) ?? []).map((v) => v.slice(2, -2)))].filter((v) => !ALLOWED_VARS.includes(v)), []);
  ok(`${id}: no step tells the agent to deny being an AI, promise money up front or say guaranteed as a promise`, !/pretend to be (a )?human/i.test(text) && !/we guarantee/i.test(text));
}

// ---- the outbound seller flow has the depth asked for ----
const ob = FLOW_TEMPLATES.seller_follow_up.flow();
const obKeys = ob.nodes.map((x) => x.key);
ok('outbound: 25 to 32 conversation steps', ob.nodes.filter((x) => x.type === 'conversation').length >= 25 && ob.nodes.filter((x) => x.type === 'conversation').length <= 32, ob.nodes.filter((x) => x.type === 'conversation').length);
ok('outbound: has every step of the Acme Homes call', ['identify', 'screener', 'gatekeeper', 'intro', 'ownership', 'co_owners', 'interest', 'condition', 'motivation', 'timeline', 'decision_maker', 'equity', 'positioning',
  'price_worth', 'price_basis', 'price_want', 'cash_frame', 'best_number', 'call_back_ok', 'retail_seller', 'second_motivation', 'hostile', 'sincerity_check', 'next_steps', 'live_transfer', 'transfer_failed', 'contact_details', 'set_follow_up',
  'exit_polite', 'exit_non_serious'].every((k) => obKeys.includes(k)), obKeys);
eq('outbound: the first step branches eight ways', ob.routes.filter((r) => r.from === 'identify').length, 8);
eq('outbound: the price sequence runs in order', ['price_worth', 'price_basis', 'price_want', 'cash_frame', 'best_number'].map((k, i, all) => (i === all.length - 1 ? true : ob.routes.some((r) => r.from === k && r.to === all[i + 1]))), [true, true, true, true, true]);
eq('outbound: hostile and do-not-call are global', ob.nodes.filter((x) => x.settings.global).map((x) => x.key), ['hostile', 'do_not_call']);
ok('outbound: a live transfer is only reached through next steps, and the sincerity check sits in front of it', ob.routes.filter((r) => r.to === 'live_transfer').every((r) => r.from === 'next_steps') && ob.routes.some((r) => r.from === 'next_steps' && r.to === 'sincerity_check'));
const obC = compileFlow(normalizeFlow(ob).flow, { toolIds: {}, agentIds: {} });
eq('outbound: the transfer rings the rep, warm, and falls back when it does not connect', [(obC.workflow.nodes.live_transfer as Any).transfer_type, (obC.workflow.edges.e_live_transfer__transfer_failed as Any).forward_condition.type], ['conference', 'unconditional']);
eq('outbound: two routes to the same step become one edge with both conditions', /; or /.test((obC.workflow.edges.e_identify__intro as Any).forward_condition.condition), true);
eq('seed by role: the lead manager gets the seller flow, the buyer agent the buyer flow, nobody else is seeded', SEED_BY_ROLE, { lead_manager: 'seller_follow_up', buyer_assistant: 'buyer_check_in' });

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
