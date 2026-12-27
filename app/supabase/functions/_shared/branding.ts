/**
 * How a workspace's signing emails, texts and signing page look and read.
 *
 * Saved at workspaces.settings.company.brand by Settings > Contracts, so every
 * sender that already loads the company gets it. Everything is optional: a
 * blank or unusable value falls back to the default here, so a bad save can
 * never stop a contract from going out.
 *
 * The ESIGN Act notice in the footer is not a template and cannot be edited.
 */

export type BrandText = { subject?: string; heading?: string; intro?: string; button?: string };
export type MailBrand = {
  /** The button, and the signing page's accent. #rrggbb. */
  action?: string;
  /** Headings and the company name. #rrggbb, dark enough to read on white. */
  heading?: string;
  /** The page behind the email card. #rrggbb. */
  page?: string;
  /** An https image. Mail apps do not show the uploaded letterhead logo, which is stored inline. */
  logo_url?: string;
  /** Footer credit. Unset is "Sent with Signr"; an empty string hides it. */
  credit?: string;
  email?: Partial<Record<EmailKey, BrandText>>;
  sms?: Partial<Record<SmsKey, string>>;
};
export type EmailKey = 'request' | 'reminder' | 'completed';
export type SmsKey = 'request' | 'reminder' | 'approval' | 'code';

export const BRAND_DEFAULTS = { action: '#E8590C', heading: '#0B1F3A', page: '#F8F8F6', credit: 'Sent with Signr' } as const;

/** The default wording. `intro` may be blank: the email then writes its own opening line for the person. */
export const EMAIL_DEFAULTS: Record<EmailKey, Required<BrandText>> = {
  request: { subject: 'Signature requested: {{document}}', heading: '{{document}}', intro: '', button: 'Review and sign' },
  reminder: { subject: 'Reminder: please sign {{document}}', heading: '{{document}}', intro: '', button: 'Sign now' },
  completed: { subject: 'All parties have signed: {{document}}', heading: 'All parties have signed', intro: '', button: 'Download the signed copy' },
};
export const SMS_DEFAULTS: Record<SmsKey, string> = {
  request: '{{company}}: {{first_name}}, please review and sign {{document}}: {{link}}',
  reminder: '{{company}}: Reminder, {{first_name}}: please review and sign {{document}}: {{link}}',
  approval: '{{company}}: {{first_name}}, please review and approve {{document}}: {{link}}',
  code: '{{company}}: your code to open {{document}} is {{code}}. It expires in 10 minutes.',
};
/** What a text cannot go out without. */
export const SMS_NEEDS: Record<SmsKey, 'link' | 'code'> = { request: 'link', reminder: 'link', approval: 'link', code: 'code' };

export const EMAIL_FIELDS = ['first_name', 'name', 'document', 'company', 'sender', 'due_date'] as const;
export const smsFields = (k: SmsKey) => ['first_name', 'document', 'company', SMS_NEEDS[k]];

const HEX = /^#[0-9a-f]{6}$/i;
export const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v.trim());
export const isHttps = (v: unknown): v is string => typeof v === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(v.trim());

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio of two #rrggbb colors. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** `part` of `a` over `b`, as #rrggbb. */
export function mix(a: string, b: string, part: number): string {
  const [x, y] = [channels(a), channels(b)];
  return '#' + x.map((c, i) => Math.round(c * part + y[i] * (1 - part)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

export type BrandKit = { action: string; actionInk: string; actionDark: string; actionSoft: string; heading: string; headingSoft: string; page: string; logo: string; credit: string };

/** Colors ready to print. Text on the button is white where that reads (3:1 at the button's size), else near black. */
export function brandKit(brand: MailBrand | null | undefined): BrandKit {
  const action = isHex(brand?.action) ? brand.action.trim() : BRAND_DEFAULTS.action;
  const heading = isHex(brand?.heading) && contrast(brand.heading.trim(), '#FFFFFF') >= 4.5 ? brand.heading.trim() : BRAND_DEFAULTS.heading;
  return {
    action, heading,
    actionInk: contrast(action, '#FFFFFF') >= 3 ? '#FFFFFF' : '#0B0B0C',
    actionDark: mix(action, '#000000', 0.8),
    actionSoft: mix(action, '#FFFFFF', 0.08),
    headingSoft: mix(heading, '#FFFFFF', 0.07),
    page: isHex(brand?.page) ? brand.page.trim() : BRAND_DEFAULTS.page,
    logo: isHttps(brand?.logo_url) ? brand.logo_url.trim() : '',
    credit: typeof brand?.credit === 'string' ? brand.credit.trim().slice(0, 80) : BRAND_DEFAULTS.credit,
  };
}

/** What the public signing page needs. Accent colors only when the workspace picked one; the page keeps its own otherwise. */
export function pageBrand(brand: MailBrand | null | undefined) {
  const k = brandKit(brand);
  const accent = isHex(brand?.action) ? { go: k.action, ink: k.actionInk, dark: k.actionDark, soft: k.actionSoft, text: contrast(k.action, '#FFFFFF') >= 4.5 ? k.action : k.heading } : null;
  return { accent, logo: k.logo, credit: k.credit };
}

/** Fill {{fields}}. A field with no value drops out, with the comma or space it leaves behind. */
export function fillBrand(template: string, values: Record<string, string | null | undefined>): string {
  return template
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => String(values[k] ?? '').trim() || '\u0000')
    .replace(/(^|: )\u0000,? ?([a-z])/g, (_, lead: string, c: string) => lead + c.toUpperCase())
    .replace(/,? ?\u0000/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** One email's wording: the workspace's own where it wrote some, the default where it did not. */
export function emailText(brand: MailBrand | null | undefined, key: EmailKey, values: Record<string, string | null | undefined>): Required<BrandText> {
  const own = brand?.email?.[key] ?? {};
  const pick = (f: keyof BrandText) => fillBrand(String(own[f] ?? '').trim() || EMAIL_DEFAULTS[key][f], values);
  // A subject is one line: a line break in it would be read as another header.
  return { subject: pick('subject').replace(/\s+/g, ' '), heading: pick('heading'), intro: pick('intro'), button: pick('button') };
}

/** One text. A saved text that lost its link or code is not used: the recipient could do nothing with it. */
export function smsText(brand: MailBrand | null | undefined, key: SmsKey, values: Record<string, string | null | undefined>): string {
  const own = String(brand?.sms?.[key] ?? '').trim();
  const usable = own && new RegExp(`\\{\\{\\s*${SMS_NEEDS[key]}\\s*\\}\\}`).test(own);
  return fillBrand(usable ? own : SMS_DEFAULTS[key], values);
}

const unknown = (text: string, allowed: readonly string[]) =>
  [...new Set([...text.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]))].filter((f) => !allowed.includes(f));

/** What is wrong with a brand before it is saved, by field. Empty means it can be saved. */
export function brandProblems(b: MailBrand): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['action', 'heading', 'page'] as const) if (b[k]?.trim() && !isHex(b[k])) out[k] = 'Use a six-digit color such as #1F6FEB.';
  if (!out.heading && isHex(b.heading) && contrast(b.heading.trim(), '#FFFFFF') < 4.5) out.heading = 'Too light to read on white. Pick a darker color.';
  if (b.logo_url?.trim() && !isHttps(b.logo_url)) out.logo_url = 'Use a link that starts with https:// and points to the image.';
  for (const [k, t] of Object.entries(b.email ?? {})) {
    for (const [f, v] of Object.entries(t ?? {})) {
      const bad = unknown(String(v ?? ''), EMAIL_FIELDS);
      if (bad.length) out[`email.${k}.${f}`] = `Nothing fills {{${bad[0]}}}. Pick a field from the list.`;
    }
  }
  for (const [k, v] of Object.entries(b.sms ?? {}) as [SmsKey, string | undefined][]) {
    const text = String(v ?? '').trim();
    if (!text) continue;
    const bad = unknown(text, smsFields(k));
    if (bad.length) out[`sms.${k}`] = `Nothing fills {{${bad[0]}}}. Pick a field from the list.`;
    else if (!new RegExp(`\\{\\{\\s*${SMS_NEEDS[k]}\\s*\\}\\}`).test(text)) out[`sms.${k}`] = `Keep {{${SMS_NEEDS[k]}}} in the text. Without it nobody can open the document.`;
  }
  return out;
}

/** Drop blanks, so a cleared box goes back to the default. An empty credit stays: it means hide. */
export function cleanBrand(b: MailBrand): MailBrand | undefined {
  const out: MailBrand = {};
  for (const k of ['action', 'heading', 'page', 'logo_url'] as const) if (b[k]?.trim()) out[k] = b[k]!.trim();
  if (typeof b.credit === 'string' && b.credit.trim() !== BRAND_DEFAULTS.credit) out.credit = b.credit.trim();
  const email: NonNullable<MailBrand['email']> = {};
  for (const [k, t] of Object.entries(b.email ?? {}) as [EmailKey, BrandText | undefined][]) {
    const kept = Object.fromEntries(Object.entries(t ?? {}).map(([f, v]) => [f, String(v ?? '').trim()]).filter(([f, v]) => v && v !== EMAIL_DEFAULTS[k][f as keyof BrandText]));
    if (Object.keys(kept).length) email[k] = kept;
  }
  if (Object.keys(email).length) out.email = email;
  const sms = Object.fromEntries(Object.entries(b.sms ?? {}).map(([k, v]) => [k, String(v ?? '').trim()]).filter(([k, v]) => v && v !== SMS_DEFAULTS[k as SmsKey]));
  if (Object.keys(sms).length) out.sms = sms;
  return Object.keys(out).length ? out : undefined;
}
