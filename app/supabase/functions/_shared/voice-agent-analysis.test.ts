// Post-call analysis: the default fields, the ElevenLabs data_collection body,
// reading the results back, and what a call's results write (the post-call
// writer), plus the call memory variables. Run:
//   npx tsx supabase/functions/_shared/voice-agent-analysis.test.ts
import {
  DISPOSITIONS, SALES_STAGES, callbackDue, dataCollectionBody, defaultAnalysisFields, normalizeAnalysisFields, postCallPlan, readResults, stageAfterDisposition,
} from './voice-agent-analysis.ts';
import { defaultSettings, normalizeSettings } from './voice-agent-settings.ts';
import { callMemory, parsePostCall } from './voice-agent.ts';
import { agentBody } from './voice-agent-admin.ts';
import { assemblePrompt } from './voice-agent-prompt.ts';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; } else console.log(`PASS  ${name}`);
}
function ok(name: string, cond: boolean, detail?: unknown) { eq(name, cond ? true : { failed: detail ?? null }, true); }

// ---- fields ----
const fields = defaultAnalysisFields();
eq('the default fields', fields.map((x) => x.key), [
  'call_disposition', 'interest_level', 'call_summary', 'spoke_with_owner', 'gatekeeper', 'callback_requested_time', 'sales_stage_reached',
  'extracted_name', 'extracted_phone', 'extracted_email', 'extracted_property_address', 'extracted_mailing_address',
]);
eq('ten dispositions, do_not_call first', [DISPOSITIONS.length, DISPOSITIONS[0], fields[0].options[0]], [10, 'do_not_call', 'do_not_call']);
eq('seven stages after no_conversation', SALES_STAGES.length - 1, 7);
const dc = dataCollectionBody(fields);
eq('a selector is a string with an enum', [dc.call_disposition.type, dc.call_disposition.enum?.length], ['string', 10]);
eq('yes/no is a boolean, text a plain string', [dc.spoke_with_owner, dc.call_summary.type, 'enum' in dc.call_summary], [{ type: 'boolean', description: fields[3].description }, 'string', false]);
eq('a field switched off is not sent', Object.keys(dataCollectionBody(fields.map((x, i) => (i === 1 ? { ...x, enabled: false } : x)))).includes('interest_level'), false);
ok('no description has an em dash', fields.every((x) => !x.description.includes('\u2014')));

const errs: string[] = [];
eq('undefined keeps the base', normalizeAnalysisFields(undefined, fields, errs).length, 12);
const custom = normalizeAnalysisFields([{ key: 'has_tenant', type: 'yes_no', description: 'True if a tenant lives there.' }, { key: 'Bad Key', type: 'text', description: 'x' }, { key: 'pick', type: 'selector', description: 'x', options: ['a'] }], fields, errs);
eq('a custom field is kept, a bad key and a one-option selector are refused', [custom.map((x) => x.key), errs.length], [['has_tenant'], 2]);

// ---- settings carry them ----
const s = defaultSettings();
eq('settings default to the twelve fields', s.analysis.fields.length, 12);
const kept = normalizeSettings({ identity: { name: 'Riley' } }, s);
eq('a partial save keeps the fields', [kept.errors, kept.settings.analysis.fields.length], [[], 12]);
const older = normalizeSettings({ identity: { name: 'Riley' }, call_handling: { voicemail: { action: 'ai_message' }, call_screening: 'hang_up' } });
eq('AI voicemail and call screening validate', [older.errors, older.settings.call_handling.voicemail.action, older.settings.call_handling.call_screening], [[], 'ai_message', 'hang_up']);
const body = agentBody(s, {}, { toolId: null, webhookId: null, personalizeUrl: 'https://x/p', personalizeSecret: 'secretsecret' }).body;
eq('the agent body carries data_collection', Object.keys(body.platform_settings.data_collection).length, 12);
ok('no workflow key without a flow', !('workflow' in body));
ok('a fixed voicemail message keeps the tool', !!body.conversation_config.agent.prompt.built_in_tools.voicemail_detection);
const ai = agentBody(older.settings, {}, { toolId: null, webhookId: null, personalizeUrl: 'https://x/p', personalizeSecret: 'secretsecret', workflow: { nodes: {}, edges: {} } }).body;
eq('AI voicemail drops the tool, and a flow is sent as workflow', [ai.conversation_config.agent.prompt.built_in_tools.voicemail_detection, 'workflow' in ai], [null, true]);
const prompt = assemblePrompt(older.settings, {});
ok('the prompt tells the agent to leave its own voicemail and to hang up on a screener', /# Voicemail\n/.test(prompt) && /Say nothing to it and end the call/.test(prompt));
ok('the default prompt has the call memory variables', /\{\{attempt_number\}\}/.test(assemblePrompt(s, {})) && /\{\{prior_calls\}\}/.test(assemblePrompt(s, {})));

// ---- reading results ----
const event = {
  type: 'post_call_transcription',
  data: {
    conversation_id: 'conv_1', agent_id: 'agent_1', transcript: [{ role: 'agent', message: 'Hey Dana' }, { role: 'user', message: 'Call me tomorrow' }],
    metadata: { start_time_unix_secs: 1_800_000_000, call_duration_secs: 40, phone_call: { direction: 'outbound', agent_number: '+15125550100', external_number: '+15125550199' } },
    analysis: {
      transcript_summary: 'Dana asked for a call back.',
      data_collection_results: {
        call_disposition: { data_collection_id: 'call_disposition', value: 'callback_requested', rationale: 'asked' },
        interest_level: { value: 'Warm' }, spoke_with_owner: { value: true }, gatekeeper: { value: false },
        callback_requested_time: { value: '2027-01-16T15:00:00-06:00' }, sales_stage_reached: { value: 'intent to sell' },
        extracted_email: { value: 'Dana@Example.com' }, extracted_name: { value: 'None' }, extracted_mailing_address: { value: 'PO Box 9, Waco TX' },
      },
    },
  },
};
const pc = parsePostCall(event)!;
eq('results are read as plain values, "None" as null', [pc.analysis.call_disposition, pc.analysis.spoke_with_owner, pc.analysis.extracted_name], ['callback_requested', true, null]);
eq('a payload without analysis reads as {}', readResults(undefined), {});

// ---- the post-call writer ----
const callAt = Date.parse(pc.occurredAt);
const plan = postCallPlan({ results: pc.analysis, agentName: 'Riley', recordName: 'Dana Seller', callAtMs: callAt, seller: { name: 'Dana Seller', email: null, property_address: '9 Elm St', lead_stage: 'Lead', intake: { beds: 3 } } });
eq('the call columns', [plan.call.disposition, plan.call.interest_level, plan.call.sales_stage, plan.call.callback_at], ['callback_requested', 'warm', 'intent_to_sell', '2027-01-16T21:00:00.000Z']);
eq('blanks are filled, what is on file is kept', plan.sellerPatch, { email: 'dana@example.com', intake: { beds: 3, mailing_address: 'PO Box 9, Waco TX', ai_interest_level: 'warm' } });
eq('a lead that asked for a callback moves to follow up', plan.stage, 'Contacted - Follow Up Needed');
eq('a callback task at the time they named', [plan.task?.due_at, /Dana Seller/.test(plan.task?.title ?? '')], ['2027-01-16T21:00:00.000Z', true]);
ok('the timeline line names the disposition and the stage move', /Callback requested/.test(plan.activity?.title ?? '') && /Stage moved to Contacted - Follow Up Needed/.test(plan.activity?.body ?? ''));
eq('the call row gets the disposition label', plan.commDisposition, 'Callback requested');

const vague = postCallPlan({ results: { call_disposition: 'callback_requested', callback_requested_time: 'next week sometime' }, agentName: 'Riley', recordName: null, callAtMs: callAt, seller: null });
eq('no clear time: the task lands a day after the call and says what they said', [vague.task?.due_at, /next week sometime/.test(vague.task?.notes ?? ''), vague.stage, vague.sellerPatch], [new Date(callAt + 86_400_000).toISOString(), true, null, {}]);
eq('a time already past is not used', callbackDue('2020-01-01T10:00:00Z', callAt)?.exact, false);
eq('no callback asked: no task', postCallPlan({ results: { call_disposition: 'qualified_interested' }, agentName: 'Riley', recordName: 'Dana', callAtMs: callAt, seller: null }).task, null);

const dnc = postCallPlan({ results: { call_disposition: 'do_not_call', callback_requested_time: '2027-01-16T15:00:00-06:00' }, agentName: 'Riley', recordName: 'Dana', callAtMs: callAt, seller: { lead_stage: 'Contacted - Follow Up Needed' } });
eq('do not call: flagged, stage Dead, and never a callback task', [dnc.dnc, dnc.stage, dnc.task], [true, 'Dead', null]);
const wrong = postCallPlan({ results: { call_disposition: 'wrong_number' }, agentName: 'Riley', recordName: 'Dana', callAtMs: callAt, seller: { lead_stage: 'Lead' } });
eq('a wrong number is written as the disposition the bad-contact trigger reads, and the stage is left to it', [wrong.commDisposition, wrong.stage], ['Wrong number', null]);
const name = postCallPlan({ results: { extracted_name: '123 Main St', extracted_property_address: '55 Oak Ave' }, agentName: 'Riley', recordName: null, callAtMs: callAt, seller: { name: '', property_address: '' } });
eq('an address is never written as a name', name.sellerPatch, { property_address: '55 Oak Ave' });
eq('an unknown disposition is dropped', postCallPlan({ results: { call_disposition: 'sold_the_house' }, agentName: 'Riley', recordName: null, callAtMs: callAt, seller: null }).call.disposition, null);

// ---- stage rules ----
eq('a missed call parks a new lead and leaves a worked one', [stageAfterDisposition('no_answer_voicemail', 'Lead'), stageAfterDisposition('no_answer_voicemail', 'Offer Made')], ['Lead - No Contact', 'Offer Made']);
eq('under contract never moves', [stageAfterDisposition('do_not_call', 'Under Contract - Seller'), stageAfterDisposition('qualified_not_interested', 'Under Contract - Seller')], ['Under Contract - Seller', 'Under Contract - Seller']);
eq('hostile and incomplete move nothing', [stageAfterDisposition('hostile', 'Lead'), stageAfterDisposition('incomplete', 'Lead'), stageAfterDisposition(null, 'Lead')], ['Lead', 'Lead', 'Lead']);

// ---- call memory ----
const rows = [
  { occurred_at: '2026-11-12T16:00:00Z', direction: 'outbound', status: 'completed', duration_s: 95, summary: 'Dana wants 180. Asked to call Friday.', disposition: 'Callback requested', call_origin: 'ai_agent' },
  { occurred_at: '2026-11-10T16:00:00Z', direction: 'outbound', status: 'no-answer', duration_s: 0, summary: null, call_origin: 'rep' },
  { occurred_at: '2026-11-08T16:00:00Z', direction: 'inbound', status: 'completed', duration_s: 30, summary: 'Asked who called.' },
  { occurred_at: '2026-11-01T16:00:00Z', direction: 'outbound', status: 'no-answer', duration_s: 0, summary: null },
];
const mem = callMemory(rows, 'outbound');
eq('the fourth call we placed is attempt 4', mem.attempt_number, '4');
eq('three calls, newest first, one line each', mem.prior_calls, 'Nov 12: we called (AI agent), callback requested. Dana wants 180. Asked to call Friday. | Nov 10: we called (rep), no answer | Nov 8: they called, talked. Asked who called.');
eq('an inbound call has no attempt number, and no history is empty', [callMemory(rows, 'inbound').attempt_number, callMemory([], 'outbound')], ['', { attempt_number: '1', prior_calls: '' }]);

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
