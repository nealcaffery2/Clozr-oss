/**
 * The "please sign" email: it reads as a signature request, carries the
 * sender's own message (escaped, line breaks kept) in both parts, and has the
 * one big button to the signer's link.
 * Run with: deno test app/supabase/functions/_shared/emails.test.ts
 */
import { assertEquals, assertMatch, assertNotMatch } from 'jsr:@std/assert@1';
import { signingEmail } from './emails.ts';

const base = {
  company: { name: 'Acme Homes', legal: 'Acme Holdings, LLC' },
  contractName: '486 Scott Rd PSA', signerName: 'Ronald Moore', role: 'Seller',
  url: 'https://clozr.app/sign/?t=abc', senderName: 'Sam Carter',
};

Deno.test('signing request carries the sender message and the button', () => {
  const m = signingEmail({ ...base, message: 'Price is $142k.\nCall me <now>' });
  assertEquals(m.subject, 'Signature requested: 486 Scott Rd PSA');
  assertMatch(m.html, />486 Scott Rd PSA<\/h1>/);
  assertMatch(m.html, /Ronald, <strong[^>]*>Sam Carter at Acme Homes<\/strong> sent you this document to sign/);
  assertMatch(m.html, /Message from Sam Carter/);
  assertMatch(m.html, /Price is \$142k\.<br>Call me &lt;now&gt;/);
  assertMatch(m.html, /href="https:\/\/clozr\.app\/sign\/\?t=abc"[^>]*>Review and sign/);
  assertMatch(m.text, /Message from Sam Carter:\nPrice is \$142k\.\nCall me <now>/);
});

Deno.test('no message, no sender: no empty message box, company asks', () => {
  const m = signingEmail({ ...base, message: '  ', senderName: null });
  assertNotMatch(m.html, /Message from/);
  assertMatch(m.html, /<strong[^>]*>Acme Homes<\/strong> sent you this document to sign/);
});

Deno.test('reminder reads as a reminder', () => {
  const r = signingEmail({ ...base, reminder: true });
  assertEquals(r.subject, 'Reminder: please sign 486 Scott Rd PSA');
  assertMatch(r.html, />Sign now/);
});

Deno.test('signing your own document does not say you sent it to yourself; the others show who has signed', () => {
  const m = signingEmail({ ...base, signerName: 'Sam Carter', others: [{ name: 'Ronald Moore', label: 'Seller', status: 'signed' }] });
  assertMatch(m.html, /Sam, your signature is needed on this document/);
  assertNotMatch(m.html, /sent you this document/);
  assertMatch(m.html, />Signed<\/td>[\s\S]*Ronald Moore/);
});
