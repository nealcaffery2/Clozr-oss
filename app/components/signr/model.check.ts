// Self-check for Signr's read of a contract. Run: node --experimental-strip-types components/signr/model.check.ts
import assert from 'node:assert/strict';
import { readContract, age, waitWord, expiringSoon, type Signer } from './model.ts';
import type { ContractRow } from '@/lib/contracts';

const H = 36e5, now = Date.parse('2026-11-26T18:00:00Z');
const iso = (h: number) => new Date(now - h * H).toISOString();
const row = (p: Partial<ContractRow>) => ({ id: 1, status: 'sent', sent_at: iso(48), created_at: iso(50), updated_at: iso(48), completed_at: null, viewed_at: null, ...p }) as ContractRow;
const sig = (p: Partial<Signer>): Signer => ({ contract_id: 1, role: 'r', label: 'Seller', name: 'Maria Delgado', email: null, status: 'pending', signed_at: null, viewed_at: null, view_seconds: null, recipient_type: 'signer', ...p });

// We signed as we sent; the seller has not opened it: Sent, not Signing.
const r = readContract(row({}), [sig({ role: 'us', name: 'Sam', status: 'signed', viewed_at: iso(48), signed_at: iso(48) }), sig({})]);
assert.equal(r.stage, 1); assert.equal(r.view, 'waiting'); assert.equal(r.on, 'Maria Delgado');
assert.equal(waitWord(row({}), r), 'not opened');
// The seller opened it, then signed: Opened, then Signing.
assert.equal(readContract(row({}), [sig({ viewed_at: iso(10) })]).stage, 2);
assert.equal(readContract(row({}), [sig({ status: 'signed', viewed_at: iso(10), signed_at: iso(5) }), sig({ role: 'us', name: 'Sam' })]).stage, 3);
// Done, dead, drafts and bounces land in the right views.
assert.equal(readContract(row({ status: 'completed', completed_at: iso(1) }), []).view, 'done');
assert.equal(readContract(row({ status: 'voided' }), []).view, 'closed');
assert.equal(readContract(row({ status: 'draft', sent_at: null }), []).view, 'needs');
assert.equal(readContract(row({}), [sig({ last_delivery_status: 'bounced' })]).view, 'needs');
// CC never holds a contract up.
assert.equal(readContract(row({}), [sig({ recipient_type: 'cc' })]).total, 0);
assert.equal(age(90 * 60e3), '2h'); assert.equal(age(3 * 24 * H), '3d'); assert.equal(age(5 * 60e3), '5m');
// Expiring soon: out for signature and inside three days; drafts and signed ones never are.
assert.equal(expiringSoon(row({ expires_at: new Date(now + 2 * 24 * H).toISOString() }), now), true);
assert.equal(expiringSoon(row({ expires_at: new Date(now + 5 * 24 * H).toISOString() }), now), false);
assert.equal(expiringSoon(row({ status: 'completed', expires_at: new Date(now + H).toISOString() }), now), false);
console.log('signr model: ok');
