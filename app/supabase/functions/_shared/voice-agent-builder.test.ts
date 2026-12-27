// The agent builder's server pieces: an agent's own variables, prompt packs,
// the node settings the drawer edits, the three flow templates, the draft tool,
// and the canvas layout math. Run:
//   npx tsx supabase/functions/_shared/voice-agent-builder.test.ts
import { defaultSettings, normalizeSettings } from './voice-agent-settings.ts';
import { assemblePrompt } from './voice-agent-prompt.ts';
import { agentBody, SESSION_OVERRIDES } from './voice-agent-admin.ts';
import { PACKS, PACK_GROUPS, normalizePacks, packTokens, packsBlock } from './voice-agent-packs.ts';
import { DRAFT_SYSTEM, DRAFT_TOOL, compileFlow, draftToFlow, normalizeFlow } from './voice-agent-flow.ts';
import { FLOW_TEMPLATES } from './voice-agent-flow-template.ts';
import { slopFindings } from './no-ai-slop.ts';
import { flowFromSections } from '../../../lib/voice-agent-flow-layout.ts';
import { CARD, autoArrange, bounds, cardHeight, duplicateNode, fitView, flowTexts, moveRoute, positions, variablesIn, wires, withPositions } from '../../../lib/voice-agent-flow-layout.ts';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; } else console.log(`PASS  ${name}`);
}
function ok(name: string, cond: boolean, detail?: unknown) { eq(name, cond ? true : { failed: detail ?? null }, true); }
// deno-lint-ignore no-explicit-any
type Any = any;
const wiring = { toolId: null, webhookId: null, personalizeUrl: 'https://x/p', personalizeSecret: 'secretsecret' };

// ---- an agent's own variables ----
const withVars = normalizeSettings({
  variables: [{ name: 'office_hours', source: 'fixed', test: '9 to 5' }, { name: 'sell_timeline', source: 'seller.timeline', test: '60 days' }],
  script: { sections: [{ id: 'a', title: 'Hours', body: 'We are open {{office_hours}}. They said {{sell_timeline}}. Ignore {{nonsense}}.' }] },
});
eq('own variables validate', [withVars.errors, withVars.settings.variables.length], [[], 2]);
eq('a text may use them; an unknown name still loses its braces', withVars.settings.script.sections[0].body, 'We are open {{office_hours}}. They said {{sell_timeline}}. Ignore nonsense.');
eq('without them declared the braces go', normalizeSettings({ script: { sections: [{ id: 'a', title: 'x', body: '{{office_hours}}' }] } }).settings.script.sections[0].body, 'office_hours');
eq('a later partial save keeps them and their text', normalizeSettings({ identity: { name: 'Riley' } }, withVars.settings).settings.script.sections[0].body, withVars.settings.script.sections[0].body);
const badVars = normalizeSettings({ variables: [{ name: 'first_name' }, { name: 'Bad Name' }, { name: 'ok_one' }, { name: 'ok_one' }, { name: 'system__x' }] });
eq('a built-in name, a bad name, a duplicate and a system name are refused', [badVars.errors.length, badVars.settings.variables.map((v) => v.name)], [4, ['ok_one']]);
const body = agentBody(withVars.settings, {}, wiring).body;
const ph = body.conversation_config.agent.dynamic_variables.dynamic_variable_placeholders as Record<string, unknown>;
eq('their test values are the placeholders ElevenLabs gets', [ph.office_hours, ph.sell_timeline, ph.first_name], ['9 to 5', '60 days', 'Sam']);
ok('a test may run as text only', (SESSION_OVERRIDES as Any).conversation.text_only === true && (body.platform_settings.overrides.conversation_config_override as Any).conversation.text_only === true);

// ---- prompt packs ----
eq('twelve packs in three groups', [PACKS.length, PACK_GROUPS.map((g) => PACKS.filter((p) => p.group === g).length)], [12, [4, 4, 4]]);
eq('unknown ids are dropped, order is the catalog\'s', normalizePacks(['no_pressure', 'bogus', 'plain_talk', 'plain_talk'], []), ['plain_talk', 'no_pressure']);
eq('no packs, no block', packsBlock([]), '');
const packed = normalizeSettings({ packs: ['plain_talk', 'scam_worries'] }).settings;
const prompt = assemblePrompt(packed, {});
ok('the prompt carries the packs that are on, and only those', /# Habits on every call/.test(prompt) && /Plain talk:/.test(prompt) && /Scam worries:/.test(prompt) && !/Hard days:/.test(prompt));
ok('the default prompt has no packs block', !/# Habits on every call/.test(assemblePrompt(defaultSettings(), {})));
ok('every pack is short', PACKS.every((p) => packTokens(p) < 140), PACKS.map((p) => [p.id, packTokens(p)]));
eq('no pack reads as AI slop', PACKS.flatMap((p) => slopFindings(p.body).map((f) => `${p.id}: ${f.pattern} "${f.quote}"`)), []);
ok('no em dash in any pack', PACKS.every((p) => !`${p.title}${p.summary}${p.body}`.includes('\u2014')));

// ---- node settings the drawer edits ----
const f = normalizeFlow({
  nodes: [
    { key: 'hello', type: 'conversation', instruction: 'static', body: 'This call may be recorded.', settings: { skip_response: true, x: 40.6, y: -10, knowledge: 'ignored on static? no, kept' } },
    { key: 'ask', type: 'conversation', body: 'Ask about {{office_hours}}.', settings: { knowledge: 'We close in 10 days.', examples: 'Agent: When works?\nSeller: Friday.', x: 400, y: 0 } },
    { key: 'bye', type: 'end', settings: { skip_response: true } },
  ],
  routes: [{ from: 'hello', to: 'ask', condition: '' }, { from: 'ask', to: 'bye', condition: 'Done' }],
}, ['office_hours']);
eq('it validates, positions are whole numbers, and the agent\'s own variable stays', [f.errors, f.flow.nodes[0].settings.x, f.flow.nodes[1].body], [[], 41, 'Ask about {{office_hours}}.']);
eq('skip response is a conversation setting only', [f.flow.nodes[0].settings.skip_response, f.flow.nodes[2].settings.skip_response], [true, undefined]);
const c = compileFlow(f.flow, { toolIds: {}, agentIds: {} });
const N = c.workflow.nodes as Record<string, Any>;
eq('a static line with skip response does not wait for an answer, and is said in full', [N.hello.wait_for_user_response, N.hello.wait_for_speech_completion], [false, true]);
ok('knowledge and the example ride in the node prompt', /Facts you can use on this step:\nWe close in 10 days\./.test(N.ask.additional_prompt) && /a sample, not a script\):\nAgent: When works\?/.test(N.ask.additional_prompt));
eq('positions go to ElevenLabs', [N.hello.position, N.ask.position, 'position' in N.bye], [{ x: 41, y: -10 }, { x: 400, y: 0 }, false]);

// ---- templates ----
eq('four templates', Object.keys(FLOW_TEMPLATES).sort(), ['buyer_check_in', 'inbound_seller', 'receptionist', 'seller_follow_up']);
for (const [id, t] of Object.entries(FLOW_TEMPLATES)) {
  const flow = t.flow();
  const n = normalizeFlow(flow);
  const cc = compileFlow(n.flow, { toolIds: {}, agentIds: {} });
  eq(`${id}: validates unchanged and compiles with no errors or warnings`, [n.errors, JSON.stringify(n.flow) === JSON.stringify(flow), cc.errors, cc.warnings], [[], true, [], []]);
  eq(`${id}: prompts pass the no-AI-slop check`, flow.nodes.flatMap((x) => slopFindings(x.body).map((s) => `${x.key}: ${s.pattern} "${s.quote}"`)), []);
  ok(`${id}: has a do-not-call global step and no em dash`, flow.nodes.some((x) => x.key === 'do_not_call' && x.settings.global) && !JSON.stringify(flow).includes('\u2014'));
}

// ---- drafting from a description ----
ok('the draft tool only offers node types that need no setup', JSON.stringify(DRAFT_TOOL.input_schema.properties.nodes.items.properties.type.enum) === '["conversation","call_transfer","end"]');
ok('the drafting rules forbid denying being an AI and quoting prices', /Never tell the agent to deny being an AI/.test(DRAFT_SYSTEM) && /No price or offer/.test(DRAFT_SYSTEM) && !DRAFT_SYSTEM.includes('\u2014'));
const drafted = normalizeFlow(draftToFlow({
  name: 'Callback', nodes: [
    { key: 'greet', type: 'conversation', title: 'Greet', body: 'Goal: confirm it is {{first_name}}.' },
    { key: 'stop', type: 'conversation', title: 'Stop', body: 'Say you will not call again.', global: true, global_condition: 'They ask us to stop' },
    { key: 'bye', type: 'end', title: 'Bye', body: 'Say goodbye.', outcome: 'failure' },
  ],
  routes: [{ from: 'greet', to: 'bye', condition: 'They confirmed' }, { from: 'stop', to: 'bye', condition: 'Said' }, { from: 'greet', to: 'ghost', condition: 'x' }],
}));
eq('a model\'s flat draft becomes a flow; a route to a node it never made is reported', [drafted.flow.nodes.length, drafted.flow.nodes[1].settings.global, drafted.flow.nodes[2].settings.outcome, drafted.flow.routes.length, drafted.errors.length, drafted.flow.enabled], [3, true, 'failure', 2, 1, false]);
eq('a draft that is not an object is an empty flow', normalizeFlow(draftToFlow('nope')).flow.nodes, []);

// ---- canvas layout ----
const t = FLOW_TEMPLATES.receptionist.flow();
const auto = autoArrange(t);
eq('the first node is at the origin and its targets one column over', [auto.greet, auto.sort.x], [{ x: 0, y: 0 }, CARD.w + CARD.gapX]);
ok('no two cards in a column overlap', Object.keys(auto).every((a) => Object.keys(auto).every((b) => a === b || auto[a].x !== auto[b].x || Math.abs(auto[a].y - auto[b].y) >= cardHeight(t.routes.filter((r) => r.from === (auto[a].y < auto[b].y ? a : b)).length))));
const placed = withPositions(t, auto);
eq('saved positions win over auto-arrange', positions({ ...placed, nodes: placed.nodes.map((n, i) => (i === 0 ? { ...n, settings: { ...n.settings, x: 500, y: 7 } } : n)) }).greet, { x: 500, y: 7 });
const w = wires(placed, positions(placed));
eq('one wire per route, leaving the source card\'s right edge', [w.length, w[0].d.startsWith(`M${CARD.w},`)], [t.routes.length, true]);
const b = bounds(placed, positions(placed));
const v = fitView(b, 800, 500);
ok('fit shows the whole flow and never zooms past 100%', v.k <= 1 && b.w * v.k <= 800 && b.h * v.k <= 500, v);
const dup = duplicateNode(placed, 'sort', 'sort_2');
eq('duplicate copies the node beside the original with its routes out', [dup.nodes.length, dup.nodes[2].key, dup.nodes[2].settings.x, dup.routes.filter((r) => r.from === 'sort_2').length], [t.nodes.length + 1, 'sort_2', (auto.sort.x) + 32, 5]);
const first = t.routes.findIndex((r) => r.from === 'sort');
eq('a route moves down among its own node\'s routes only', moveRoute(t, first, 1).routes.filter((r) => r.from === 'sort').map((r) => r.to).slice(0, 2), ['buyer', 'seller']);
eq('the first route cannot move up', moveRoute(t, first, -1), t);
eq('variables are found once each, in order', variablesIn(['Hi {{first_name}}, {{ company }}', '{{first_name}} {{Bad}} {{x}}']), ['first_name', 'company', 'x']);
ok('a flow\'s texts include its conditions', flowTexts(t).includes('Anything else') && flowTexts(null).length === 0);

// ---- script sections into starter nodes ----
const fromScript = flowFromSections([
  { id: 'a', title: 'Intro and intent', body: 'Confirm they still want to sell {{property_address}}.', enabled: true },
  { id: 'b', title: 'Price', body: 'Ask what they want for it.', enabled: true },
  { id: 'c', title: 'Old part', body: 'Unused.', enabled: false },
  { id: 'd', title: 'Price', body: 'Ask how they got the number.', enabled: true },
], 'Riley script');
eq('one step per section that is on, in order, then an end step', [fromScript.nodes.map((n) => n.key), fromScript.nodes[3].type], [['intro_and_intent', 'price', 'price_2', 'wrap_up'], 'end']);
eq('each step leads to the next', fromScript.routes.map((r) => `${r.from}>${r.to}`), ['intro_and_intent>price', 'price>price_2', 'price_2>wrap_up']);
const fsN = normalizeFlow(fromScript); const fsC = compileFlow(fsN.flow, { toolIds: {}, agentIds: {} });
eq('it validates unchanged, compiles clean, starts switched off and keeps the section text', [fsN.errors, JSON.stringify(fsN.flow) === JSON.stringify(fromScript), fsC.errors, fsC.warnings, fromScript.enabled, fromScript.nodes[0].body], [[], true, [], [], false, 'Confirm they still want to sell {{property_address}}.']);
eq('no sections, no steps', flowFromSections([{ id: 'x', title: '', body: '', enabled: true }]).nodes, []);

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
