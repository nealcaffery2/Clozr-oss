// Signing email, text and page branding: npx tsx tools/branding.test.ts
import assert from 'node:assert/strict';
import { BRAND_DEFAULTS, brandKit, brandProblems, cleanBrand, contrast, emailText, fillBrand, pageBrand, smsText } from '../supabase/functions/_shared/branding';
import { completedEmail, noticeEmail, signingEmail } from '../supabase/functions/_shared/emails';

const vals = { company: 'Acme Homes', first_name: 'Jordan', document: 'PSA', link: 'https://x.test/s' };

// Nothing saved, or junk saved, is the default look.
assert.deepEqual(brandKit(null), brandKit({ action: 'red', heading: '#fff', page: 'url(x)', logo_url: 'javascript:alert(1)' }));
assert.equal(brandKit(null).action, BRAND_DEFAULTS.action);
// The button label stays readable on any button color.
for (const c of ['#FFFFFF', '#FFEB3B', '#777777', '#0A8560', '#000000']) {
  const k = brandKit({ action: c });
  assert.ok(contrast(k.action, k.actionInk) >= 3, c);
}
assert.equal(brandKit({ heading: '#FFEB3B' }).heading, BRAND_DEFAULTS.heading, 'a heading that cannot be read on white falls back');
assert.equal(pageBrand({}).accent, null);
assert.equal(pageBrand({ action: '#FFEB3B' }).accent?.text, BRAND_DEFAULTS.heading);

// Fields
assert.equal(fillBrand('{{company}}: {{first_name}}, please sign', vals), 'Acme Homes: Jordan, please sign');
assert.equal(fillBrand('{{company}}: {{first_name}}, please sign', { ...vals, first_name: '' }), 'Acme Homes: Please sign');
assert.equal(fillBrand('Reminder, {{first_name}}: please', { first_name: null }), 'Reminder: please');

// Texts: the saved wording is used only while it still carries the link or the code.
assert.equal(smsText({ sms: { request: 'Hi {{first_name}}, sign here: {{link}}' } }, 'request', vals), 'Hi Jordan, sign here: https://x.test/s');
assert.match(smsText({ sms: { request: 'Please sign' } }, 'request', vals), /https:\/\/x\.test\/s$/);
assert.equal(emailText({ email: { request: { subject: 'Sign\n{{document}}' } } }, 'request', vals).subject, 'Sign PSA');

// Save checks
assert.deepEqual(brandProblems({}), {});
assert.ok(brandProblems({ action: 'blue' }).action);
assert.ok(brandProblems({ heading: '#FFFF00' }).heading);
assert.ok(brandProblems({ logo_url: 'http://x.test/a.png' }).logo_url);
assert.ok(brandProblems({ sms: { code: 'Your code' } })['sms.code']);
assert.match(brandProblems({ email: { request: { subject: '{{price}}' } } })['email.request.subject'], /price/);
assert.equal(cleanBrand({ action: ' ', credit: BRAND_DEFAULTS.credit, email: { request: { subject: '' } }, sms: { code: '' } }), undefined);
assert.deepEqual(cleanBrand({ credit: '' }), { credit: '' }, 'an empty footer line means hide it');

// The emails wear it, and escape it.
const company = { name: 'Acme Homes', brand: { action: '#123456', heading: '#654321', page: '#FAFAFA', logo_url: 'https://x.test/logo.png', credit: '', email: { request: { subject: 'Please sign {{document}}', heading: '<b>{{company}}</b>', intro: 'Hello {{first_name}}', button: 'Open it' } } } };
const m = signingEmail({ company, contractName: 'PSA', signerName: 'Jordan Lee', url: 'https://x.test/s' });
assert.equal(m.subject, 'Please sign PSA');
for (const want of ['#123456', '#654321', '#FAFAFA', 'https://x.test/logo.png', 'Open it', 'Hello Jordan', '&lt;b&gt;Acme Homes&lt;/b&gt;']) assert.ok(m.html.includes(want), want);
assert.ok(!m.html.includes('Sent with Signr') && !m.html.includes('<b>Acme'));
assert.match(m.html, /ESIGN|E-Sign|electronic/i, 'the legal notice stays');
const plain = signingEmail({ company: { name: 'Acme Homes' }, contractName: 'PSA', url: 'https://x.test/s' });
assert.ok(plain.html.includes('Sent with Signr') && plain.html.includes(BRAND_DEFAULTS.action));
const done = completedEmail({ company, contractName: 'PSA', recipientName: 'Jordan', pdfUrl: null, url: 'https://x.test/s', sha256: null, offlineSigners: true, signers: [] });
assert.match(done.subject, /^Online signing is complete/);
assert.ok(noticeEmail(company, { heading: 'Code', body: 'a <i>', code: '123456' }).includes('a &lt;i&gt;'));
console.log('branding ok');
