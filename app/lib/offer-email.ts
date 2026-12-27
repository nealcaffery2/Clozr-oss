// The offer email and the decline email on a seller record's Email tab.
//
// The offer email carries Accept offer and Counter buttons. Each opens
// /offer/?t=<token>, a public page for that one offer (app/offer/page.tsx).
// The token is an offer_links row made when the rep puts the template in the
// box (createOfferLink); the page asks before it acts, then
// offer_link_respond logs the accept or counter on the deal's offers, moves
// the stage, and notifies the rep and the owner.
//
// Fields only these two use: {{greeting}} (Good morning / Good afternoon in
// Central time when the template goes in, then the contact's first name; a
// business gets the greeting alone), {{rehab}}, {{rehab_condition}}
// ("(light cosmetic)" from the COMPR note, blank when there is none),
// {{report_link}}, {{offer_accept_link}}, {{offer_counter_link}},
// {{decline_reason}}. {{offer}}, {{arv}} and the rest are the record's.

import { type Block, blocksToEmail, fieldsUsed } from './message-templates';
import { MAIL_KIT } from '../supabase/functions/_shared/emails';
import { supabase } from './supabase';

export const OFFER_CATEGORY = 'Offer';
export const OFFER_TEMPLATE = 'Offer';
export const DECLINE_TEMPLATE = 'Offer declined';
export const TC_FEE_URL = 'https://www.yourcompany.com/tc-fee';
const BUY_BOX_URL = 'https://www.yourcompany.com/dealsubmit#buybox';

let n = 0;
const p = (text: string): Block => ({ id: `of${++n}`, type: 'paragraph', text });
const btn = (label: string, url: string): Block => ({ id: `of${++n}`, type: 'button', label, url });

/** The terms, as /dealsubmit and the owner state them. */
export const OFFER_TERMS = [
  '21 day close',
  '5 day option',
  'Assignment contract',
  'Possession at closing',
  'As is',
  'Cash',
  'Leasebacks need a $10,000 escrow holdback',
  `$500 TC fee (${TC_FEE_URL})`,
];

// The look: the e-sign emails' (supabase/functions/_shared/emails.ts). The
// body below is only what goes inside that frame; google-sync wraps every
// template send in brandedEmail (logo header, company footer), so it carries no
// page, card or footer of its own. The blocks give the plain-text part.
const { NAVY, ACT, INK, MUTE, LINE, FONT, SERIF } = MAIL_KIT;
const P = `margin:0 0 16px;font-family:${FONT};font-size:15.5px;line-height:24px;color:${INK};`;
const para = (inner: string) => `<p style="${P}">${inner}</p>`;
const label = (t: string) => `<p style="margin:0 0 4px;font-family:${FONT};font-size:15px;line-height:22px;font-weight:700;color:${NAVY};">${t}</p>`;
/** One line of the offer sheet: what it is on the left, the figure on the right, a hairline over it. */
const row = (name: string, value: string) => `<tr><td valign="top" style="padding:11px 0;border-top:1px solid ${LINE};font-family:${FONT};font-size:15px;line-height:22px;color:${MUTE};">${name}</td>`
  + `<td align="right" valign="top" style="padding:11px 0;border-top:1px solid ${LINE};font-family:${FONT};font-size:16px;line-height:22px;font-weight:700;color:${NAVY};">${value}</td></tr>`;
const term = (t: string) => `<p style="margin:0 0 6px;font-family:${FONT};font-size:15px;line-height:22px;color:${INK};">${t}</p>`;

const OFFER_HTML = [
  para('{{greeting}},'),
  para('Our offer is below:'),
  // The offer sheet: the price is the headline, the numbers behind it are a ledger.
  `<p style="margin:0 0 14px;font-family:${SERIF};font-size:52px;line-height:56px;color:${NAVY};">{{offer}}</p>`,
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 26px;border-bottom:1px solid ${LINE};">`
    + row('Our ARV', '{{arv}}')
    + row('Our rehab', `{{rehab}} <span style="font-weight:400;color:${MUTE};">{{rehab_condition}}</span>`)
    + row('Our numbers', `<a href="{{report_link}}" target="_blank" style="color:${NAVY};font-weight:700;">View the full report</a>`)
    + `</table>`,
  label('Terms'),
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>`
    + `<td class="stack" width="42%" valign="top" style="padding:0 12px 0 0;">${OFFER_TERMS.slice(0, 4).map(term).join('')}</td>`
    + `<td class="stack" width="58%" valign="top">${OFFER_TERMS.slice(4, -1).map(term).join('')}${term(`$500 TC fee (<a href="${TC_FEE_URL}" target="_blank" style="color:${NAVY};font-weight:700;">what it covers</a>)`)}</td>`
    + `</tr></table>`,
  para('Please let me know if you would like to accept the offer.'),
  // Accept is the one thing to press (orange, as the signing button is); Counter sits beside it in navy outline.
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;"><tr>`
    + `<td align="center" bgcolor="${ACT}" style="background:${ACT};border-radius:8px;"><a href="{{offer_accept_link}}" target="_blank" style="display:inline-block;padding:15px 28px;font-family:${FONT};font-size:19px;line-height:22px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">Accept offer</a></td>`
    + `<td width="10" style="width:10px;font-size:1px;line-height:1px;">&nbsp;</td>`
    + `<td align="center" bgcolor="#FFFFFF" style="background:#FFFFFF;border:2px solid ${NAVY};border-radius:8px;"><a href="{{offer_counter_link}}" target="_blank" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:19px;line-height:22px;font-weight:700;color:${NAVY};text-decoration:none;border-radius:8px;">Counter</a></td>`
    + `</tr></table>`,
  para('Best Regards,'),
].join('\n');

const DECLINE_HTML = [
  para('{{greeting}},'),
  para('Thank you for sending us {{address}}. We are going to pass on this one.'),
  label('Why we are passing'),
  `<p style="${P}white-space:pre-line;">{{decline_reason}}</p>`,
  para(`If the price or the details change, send it back and we will take another look. <a href="${BUY_BOX_URL}" target="_blank" style="color:${NAVY};font-weight:700;">See what we buy, by market</a>.`),
  para('Best Regards,'),
].join('\n');

export const OFFER_TEMPLATES: Array<{ name: string; subject: string; html: string; blocks: Block[] }> = [
  {
    name: OFFER_TEMPLATE,
    subject: 'Our offer for {{address}}',
    html: OFFER_HTML,
    blocks: [
      p('{{greeting}},'),
      p('Our offer is below:'),
      p('Price: {{offer}}\nOur ARV: {{arv}}\nOur Rehab: {{rehab}} {{rehab_condition}}\nReport: {{report_link}}'),
      p('Terms:\n' + OFFER_TERMS.map((t) => '• ' + t).join('\n')),
      p('Please let me know if you would like to accept the offer.'),
      btn('Accept offer', '{{offer_accept_link}}'),
      btn('Counter', '{{offer_counter_link}}'),
      p('Best Regards,'),
    ],
  },
  {
    name: DECLINE_TEMPLATE,
    subject: '{{address}}',
    html: DECLINE_HTML,
    blocks: [
      p('{{greeting}},'),
      p('Thank you for sending us {{address}}. We are going to pass on this one.'),
      p('{{decline_reason}}'),
      p(`If the price or the details change, send it back and we will take another look. What we buy, by market: ${BUY_BOX_URL}`),
      p('Best Regards,'),
    ],
  },
];

/** Each template as a message_templates row (shared, seller audience): its own HTML, the blocks' plain text. */
export function offerTemplateRows() {
  return OFFER_TEMPLATES.map((t) => {
    const text = blocksToEmail(t.blocks).text;
    return {
      name: t.name, channel: 'email' as const, audience: 'seller' as const, category: OFFER_CATEGORY, subject: t.subject,
      body_text: text, body_html: t.html, blocks: t.blocks, merge_fields: fieldsUsed(t.subject, t.html, text),
    };
  });
}

/** A name that is a business, not a person ("Cedarhouse Realty LLC"): no first name to greet. */
export const isCompanyName = (name: string) =>
  /\b(llc|l\.l\.c|inc|corp|corporation|co|company|ltd|lp|llp|pllc|trust|realty|properties|property|holdings|group|investments?|investors|homes|capital|ventures|partners|enterprises|solutions|estate|management|development|acquisitions)\b\.?/i.test(name);

/** "Good morning James" before noon Central, "Good afternoon James" after; a business or no name gets the greeting alone. */
export function greetingAt(at: Date = new Date(), name = ''): string {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(at));
  const hello = hour < 12 ? 'Good morning' : 'Good afternoon';
  const first = name.trim() && !isCompanyName(name) ? name.trim().split(/\s+/)[0] : '';
  return first ? `${hello} ${first}` : hello;
}

/** COMPR's grade (from the deal's "COMPR · condition cosmetic · …" note, or a rehab tier) as words. */
const CONDITION_WORDS: Record<string, string> = {
  move_in: 'move-in ready', clean_rental_turn: 'move-in ready',
  cosmetic: 'light cosmetic', cosmetic_rental_rehab: 'light cosmetic',
  medium: 'medium rehab', heavy_cosmetic: 'medium rehab',
  heavy: 'heavy rehab', full_interior_rehab: 'heavy rehab', full_rehab_with_mechanicals: 'heavy rehab',
  gut: 'full gut', major_distress_structural: 'full gut', tear_down_land_value: 'tear down',
};
export function conditionLabel(notes: string | null | undefined): string {
  const m = /condition\s+([a-z_]+)/i.exec(notes ?? '');
  return m ? CONDITION_WORDS[m[1].toLowerCase()] ?? m[1].replace(/_/g, ' ') : '';
}

/** Why we pass, worded for the seller, matching what /dealsubmit says we do not buy. */
export const DECLINE_REASONS = [
  { key: 'zero', label: 'Offer would be $0', text: 'Our numbers put the offer at $0. Once the repairs and our costs come off the resale value, there is no cash price we can stand behind.' },
  { key: 'listed', label: 'Listed on the MLS', text: 'The property is listed on the MLS, and we only buy off-market houses that are under contract.' },
  { key: 'flood', label: 'Flood zone', text: 'The property is in a flood zone, and flood zones are outside what we buy.' },
  { key: 'location', label: 'Road, tracks or creek', text: 'The property sits on a double yellow road, by train tracks or on a creek, and those are outside what we buy.' },
  { key: 'buybox', label: 'Outside the buy box', text: 'The property is outside our buy box for that market (location, size, year built or price).' },
] as const;
export type DeclineKey = (typeof DECLINE_REASONS)[number]['key'];
export const declineText = (k: DeclineKey) => DECLINE_REASONS.find((r) => r.key === k)!.text;

/** The likeliest reason, from the deal: COMPR's MAO, its notes and red flags, the stage. The rep can change it. */
export function guessDecline(d: { mao: number | null; arv: number | null; notes: string | null; stage: string | null }): DeclineKey {
  const text = `${d.notes ?? ''} ${d.stage ?? ''}`;
  if (/\bmls\b|listed|on[- ]market/i.test(text)) return 'listed';
  if (/flood/i.test(text)) return 'flood';
  if (/double yellow|train|rail|creek/i.test(text)) return 'location';
  if (d.arv != null && (d.mao == null || d.mao <= 0)) return 'zero';
  return 'buybox';
}

/** The public accept / counter page for one offer link. */
export const offerLinkUrl = (token: string, action: 'accept' | 'counter', origin = typeof window !== 'undefined' ? window.location.origin : '') =>
  `${origin}/offer/?t=${encodeURIComponent(token)}&a=${action}`;

/** One offer link for this seller (and house) at this amount: its token. */
export async function createOfferLink(workspaceId: number, p: { sellerId: number; dealId: number | null; amount: number }): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  if (!supabase) return { ok: false, message: 'Not connected.' };
  const { data, error } = await supabase.from('offer_links' as never)
    .insert({ workspace_id: workspaceId, seller_id: p.sellerId, deal_id: p.dealId, amount: p.amount } as never)
    .select('token').single();
  if (error || !data) return { ok: false, message: error?.message ?? 'The offer link did not save.' };
  return { ok: true, token: (data as { token: string }).token };
}
