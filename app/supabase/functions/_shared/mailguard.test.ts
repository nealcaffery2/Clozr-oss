// Unsubscribe tokens, and the verification gate on a send.
// Run:  deno run --allow-env supabase/functions/_shared/mailguard.test.ts
import { blockUnverified, emailSafety, guardSend, guardSendMany, guardSendResend, readUnsubscribeToken, unsubscribeToken, verificationBlock, verifyDeps, type GuardOptions } from './mailguard.ts';
import type { SendKind } from './deliverability-rules.ts';

Deno.env.set('UNSUBSCRIBE_SECRET', 'test-secret');
const t = await unsubscribeToken({ w: 11, e: 'kara@example.com', a: 3 });
const back = await readUnsubscribeToken(t);
if (JSON.stringify(back) !== JSON.stringify({ w: 11, e: 'kara@example.com', a: 3 })) throw new Error(`round-trip failed: ${JSON.stringify(back)}`);
const [, sig] = t.split('.');
const forged = `${btoa(JSON.stringify({ w: 11, e: 'someone@else.com', a: 3 })).replace(/=+$/, '')}.${sig}`;
if (await readUnsubscribeToken(forged)) throw new Error('a token with an edited address was accepted');
if (await readUnsubscribeToken('garbage')) throw new Error('garbage accepted');
Deno.env.set('UNSUBSCRIBE_SECRET', 'rotated');
if (await readUnsubscribeToken(t)) throw new Error('a token signed with another secret was accepted');
console.log('mailguard tokens: ok');

// ---------------------------------------------------------------- gate
// No DNS or Reoon unless a test says so: DNS cannot answer, so verify-at-send leaves addresses unverified.
verifyDeps.resolveDns = () => Promise.reject(new Error('offline'));
let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; }
  else console.log(`PASS  ${name}`);
}

eq('no rows is unverified', emailSafety([]), 'unverified');
eq('null is unverified', emailSafety([null, null]), 'unverified');
eq('a true anywhere is safe', emailSafety([false, null, true]), 'safe');
eq('every row false is unsafe', emailSafety([false, false]), 'unsafe');
eq('false mixed with null is not known-bad', emailSafety([false, null]), 'unverified');

eq('unsafe bulk is refused', blockUnverified('unsafe', 'bulk', {}), true);
eq('unsafe one-to-one still sends (a rep\'s own email is never verification-gated)', blockUnverified('unsafe', 'one_to_one', {}), false);
eq('unverified bulk still sends', blockUnverified('unverified', 'bulk', {}), false);
eq('unverified one-to-one still sends', blockUnverified('unverified', 'one_to_one', {}), false);
eq('require_verified_email refuses a null on bulk', blockUnverified('unverified', 'bulk', { requireVerified: true }), true);
eq('require_verified_email leaves one-to-one alone', blockUnverified('unverified', 'one_to_one', { requireVerified: true }), false);
eq('allowUnverified sends a known-bad address', blockUnverified('unsafe', 'bulk', { allowUnverified: true, requireVerified: true }), false);
eq('transactional mail is exempt', blockUnverified('unsafe', 'transactional', { requireVerified: true }), false);
eq('a safe address is not refused', blockUnverified('safe', 'bulk', { requireVerified: true }), false);

type Row = { id?: number; email?: string; email_key?: string; email_safe_to_send?: boolean | null; email_status?: string | null; buyer_id?: number; safe?: boolean | null };
type TableSpec = Row[] | { error: string };

const MAILBOX = {
  account_id: 3, workspace_id: 7, daily_cap: 500, hourly_cap: 100, min_gap_seconds: 0,
  window_start: 0, window_end: 24, window_days: [0, 1, 2, 3, 4, 5, 6], timezone: 'UTC',
  ramp_enabled: false, ramp_start: 50, ramp_increase_pct: 0, ramp_target: 500, ramp_started_on: '2020-01-01',
  paused: false, paused_reason: null, paused_at: null, paused_auto: false,
};
const account = { id: 3, workspace_id: 7, email: 'rep@gmail.com' };

function fakeAdmin(tables: Record<string, TableSpec>, settings: Record<string, unknown> = {}) {
  const seen: string[] = [];
  let claims = 0;
  const from = (name: string) => {
    seen.push(name);
    const q: {
      select: () => typeof q; eq: () => typeof q; in: () => typeof q; or: () => typeof q; upsert: () => typeof q; update: () => typeof q;
      maybeSingle: () => Promise<{ data: unknown; error: { message: string } | null }>;
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise<unknown>;
    } = {
      select: () => q, eq: () => q, in: () => q, or: () => q, upsert: () => q, update: () => q,
      maybeSingle: () => Promise.resolve(finish()),
      then: (res, rej) => Promise.resolve(finish()).then(res, rej),
    };
    const finish = () => {
      const spec = tables[name];
      if (spec && !Array.isArray(spec)) return { data: null, error: { message: spec.error } };
      if (name === 'workspaces') return { data: { settings }, error: null };
      if (name === 'mailbox_settings') return { data: MAILBOX, error: null };
      return { data: spec ?? [], error: null };
    };
    return q;
  };
  // email_safety_flags (migration 276) answers from tables.email_safety_flags; without it the RPC is
  // "missing" and the guard reads the tables one by one. Only email_send_claim is a claim.
  const rpc = (fn: string) => {
    if (fn === 'email_safety_flags') {
      const spec = tables.email_safety_flags;
      return Promise.resolve(Array.isArray(spec) ? { data: spec, error: null } : { data: null, error: { message: spec?.error ?? 'function email_safety_flags does not exist' } });
    }
    claims++;
    return Promise.resolve({ data: { ok: true, ids: [9], today: 0, last_hour: 0, hour_oldest: null, last_sent_at: null }, error: null });
  };
  return { seen, claims: () => claims, from, rpc };
}

const BAD = [{ email: 'bad@example.com', email_safe_to_send: false, email_status: 'invalid' }];
const CATCH_ALL = [{ email: 'bad@example.com', email_safe_to_send: false, email_status: 'catch_all' }];
const SAFE = [{ email: 'ok@example.com', email_safe_to_send: true }];
const NULLS = [{ email: 'new@example.com', email_safe_to_send: null }];

async function send(kind: SendKind, tables: Record<string, TableSpec>, opts: GuardOptions = {}, settings: Record<string, unknown> = {}, to = 'bad@example.com') {
  const admin = fakeAdmin(tables, settings);
  const guard = await guardSend(admin as never, account, [to], kind, opts);
  return { guard, admin };
}

{
  const { guard, admin } = await send('one_to_one', { buyers: SAFE, buyer_emails: [], buyer_contacts: [], sellers: [] }, {}, {}, 'ok@example.com');
  eq('a safe address is claimed', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard, admin } = await send('bulk', { buyers: BAD, buyer_emails: BAD, buyer_contacts: [], sellers: BAD });
  eq('known-bad is unverified_unsafe and not claimed', [guard.ok, !guard.ok && guard.code, admin.claims()], [false, 'unverified_unsafe', 0]);
}
{
  const { guard, admin } = await send('one_to_one', { buyers: NULLS, buyer_emails: [], buyer_contacts: [], sellers: [] }, {}, {}, 'new@example.com');
  eq('a null address still sends', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard, admin } = await send('bulk', {}, {}, {}, 'nobody@example.com');
  eq('an address on no row still sends', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard, admin } = await send('bulk', { buyers: BAD, buyer_emails: [], buyer_contacts: [], sellers: [] }, { allowUnverified: true });
  eq('allowUnverified overrides a known-bad address', [guard.ok, admin.claims(), admin.seen.includes('buyers')], [true, 1, false]);
}
{
  const { guard, admin } = await send('transactional', { buyers: BAD, buyer_emails: BAD, buyer_contacts: BAD, sellers: BAD });
  eq('transactional mail ignores a known-bad address', [guard.ok, admin.claims(), admin.seen.includes('buyers')], [true, 1, false]);
}
{
  const { guard, admin } = await send('bulk', { buyers: NULLS, buyer_emails: [], buyer_contacts: [], sellers: [] }, {}, { require_verified_email: true }, 'new@example.com');
  eq('require_verified_email refuses a null bulk recipient', [guard.ok, !guard.ok && guard.code, admin.claims()], [false, 'unverified_unsafe', 0]);
}
{
  const { guard, admin } = await send('one_to_one', { buyers: NULLS }, {}, { require_verified_email: true }, 'new@example.com');
  eq('require_verified_email does not refuse one-to-one', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard } = await send('one_to_one', {
    buyers: [{ email: 'mix@example.com', email_safe_to_send: false }],
    sellers: [{ email: 'mix@example.com', email_safe_to_send: null }],
  }, {}, {}, 'mix@example.com');
  eq('one false row is not enough when another is null', guard.ok, true);
}
{
  const { guard, admin } = await send('bulk', { buyers: { error: 'column email_safe_to_send does not exist' } }, {}, {}, 'ok@example.com');
  eq('a failed verification read holds a bulk send (check_failed, nothing claimed)', [guard.ok, !guard.ok && guard.code, admin.claims()], [false, 'check_failed', 0]);
}
{
  const { guard, admin } = await send('one_to_one', { sellers: { error: 'timeout' } }, {}, {}, 'ok@example.com');
  eq('a one-to-one send never reads verification, so a failed read does not hold it', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard, admin } = await send('bulk', { workspaces: { error: 'timeout' } }, {}, {}, 'ok@example.com');
  eq('a failed require_verified_email read holds a bulk send', [guard.ok, !guard.ok && guard.code, admin.claims()], [false, 'check_failed', 0]);
}
{
  const { guard, admin } = await send('bulk', { email_suppressions: { error: 'timeout' } }, {}, {}, 'ok@example.com');
  eq('a failed suppression read holds the send', [guard.ok, !guard.ok && guard.code, admin.claims()], [false, 'check_failed', 0]);
}
{
  const { guard, admin } = await send('transactional', { email_suppressions: { error: 'timeout' } }, {}, {}, 'ok@example.com');
  eq('transactional mail still goes when the suppression read fails (as with the claim)', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard, admin } = await send('bulk', { email_safety_flags: [{ email: 'bad@example.com', safe: false }] });
  eq('the email_safety_flags path refuses a known-bad address', [guard.ok, !guard.ok && guard.code, admin.claims(), admin.seen.includes('buyers')], [false, 'unverified_unsafe', 0, false]);
}
{
  const { guard, admin } = await send('bulk', { email_safety_flags: [{ email: 'new@example.com', safe: null }] }, { requireVerified: true }, {}, 'new@example.com');
  eq('requireVerified from the caller refuses a null and skips the workspaces read', [guard.ok, !guard.ok && guard.code, admin.seen.includes('workspaces')], [false, 'unverified_unsafe', false]);
}
{
  const admin = fakeAdmin({ sellers: { error: 'timeout' } });
  const got = await verificationBlock(admin as never, 7, ['ok@example.com'], 'bulk').then(() => 'resolved', (e: Error) => e.message);
  eq('verificationBlock throws on a failed read, so cold-campaign-tick and plan-tick hold the row', /unread/.test(got), true);
}
{
  const admin = fakeAdmin({ email_suppressions: { error: 'timeout' } });
  const many = await guardSendMany(admin as never, account, ['a@example.com', 'b@example.com'], 'bulk');
  eq('guardSendMany refuses the whole batch when a read fails', [many.ok, !many.ok && many.code, admin.claims()], [false, 'check_failed', 0]);
}
{
  const admin = fakeAdmin({ buyers: BAD, buyer_emails: [], buyer_contacts: [], sellers: [] });
  const guard = await guardSendResend(admin as never, { id: 4, workspace_id: 7 } as never, ['bad@example.com'], 'one_to_one');
  eq('resend guard sends a one-to-one to a known-bad address', [guard.ok, admin.claims()], [true, 1]);
}
{
  const admin = fakeAdmin({ email_suppressions: { error: 'timeout' } });
  const guard = await guardSendResend(admin as never, { id: 4, workspace_id: 7 } as never, ['ok@example.com'], 'bulk');
  eq('resend guard holds on a failed suppression read', [guard.ok, !guard.ok && guard.code, admin.claims()], [false, 'check_failed', 0]);
}

// ------------------------------------------------- verify at send
{
  verifyDeps.resolveDns = () => Promise.reject(new Deno.errors.NotFound('nxdomain'));
  const { guard, admin } = await send('bulk', {}, {}, {}, 'sam@deadco-nowhere.com');
  eq('a domain with no mail server is refused before the first send and cached', [guard.ok, !guard.ok && guard.code, admin.claims(), admin.seen.includes('email_verifications')], [false, 'unverified_unsafe', 0, true]);
}
{
  verifyDeps.resolveDns = (_n, type) => Promise.resolve(type === 'MX' ? [{ preference: 0, exchange: '.' }] : []);
  const { guard } = await send('one_to_one', {}, {}, {}, 'sam@nullmx.com');
  eq('a one-to-one is not verified at send, even on a null MX', guard.ok, true);
}
{
  verifyDeps.resolveDns = () => Promise.resolve([{ preference: 10, exchange: 'mx.ok.com' }]);
  verifyDeps.reoon = { env: { get: () => 'k' }, fetch: (() => Promise.resolve(new Response(JSON.stringify({ email: 'gone@yahoo.com', status: 'invalid' })))) as typeof fetch };
  const { guard, admin } = await send('bulk', {}, {}, {}, 'gone@yahoo.com');
  eq('Reoon invalid refuses the send and writes the verdict', [guard.ok, !guard.ok && guard.code, admin.claims(), admin.seen.includes('email_verifications')], [false, 'unverified_unsafe', 0, true]);
}
{
  verifyDeps.reoon = { env: { get: () => 'k' }, fetch: (() => Promise.resolve(new Response(JSON.stringify({ email: 'real@yahoo.com', status: 'safe' })))) as typeof fetch };
  const { guard, admin } = await send('bulk', {}, {}, {}, 'real@yahoo.com');
  eq('Reoon safe sends', [guard.ok, admin.claims()], [true, 1]);
}
{
  let calls = 0;
  verifyDeps.reoon = { env: { get: () => 'k' }, fetch: (() => { calls++; return Promise.resolve(new Response('{}')); }) as typeof fetch };
  const { guard } = await send('bulk', { email_safety_flags: [{ email: 'known@yahoo.com', safe: true }] }, {}, {}, 'known@yahoo.com');
  eq('an address with a verdict is not verified again', [guard.ok, calls], [true, 0]);
}
{
  verifyDeps.reoon = { env: { get: () => 'k' }, fetch: (() => Promise.reject(new Error('down'))) as typeof fetch };
  const { guard, admin } = await send('bulk', {}, {}, {}, 'maybe@yahoo.com');
  eq('Reoon down leaves the address unverified and it still sends', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard, admin } = await send('transactional', {}, {}, {}, 'sam@deadco-nowhere.com');
  eq('transactional mail is never verified at send', [guard.ok, admin.seen.includes('email_verifications')], [true, false]);
}

if (failed) { console.log(`\n${failed} FAILED`); Deno.exit(1); }
console.log('\nmailguard: ok');

{
  const { guard, admin } = await send('one_to_one', { sellers: CATCH_ALL });
  eq('a catch_all address takes a one-to-one email', [guard.ok, admin.claims()], [true, 1]);
}
{
  const { guard } = await send('bulk', { sellers: CATCH_ALL });
  eq('a catch_all address is still refused bulk', guard.ok, false);
}
{
  const { guard } = await send('one_to_one', { sellers: BAD });
  eq('an invalid address still takes a one-to-one email', guard.ok, true);
}
