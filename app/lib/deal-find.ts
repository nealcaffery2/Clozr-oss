// One deal's search text: what the Deals table, the board, the phone cards
// and the ⌘K bar all match a deal on, so one search means one thing
// everywhere. Matching itself is lib/command.ts (every word, any order,
// "street" = "st", phone digits however typed).
//
// Pure. tools/deal-find.test.ts runs it.

type S = string | null | undefined;

export type FindDealPerson = {
  name: string; phone: string; email: string; source?: string; market?: string;
  property: { addr: string; city: string; st?: string; zip?: string; apn?: string };
};

export type FindDeal = {
  addr?: string; city?: string; st?: string; zip?: string; stage?: string; leadStage?: string | null;
  structure?: string | null; buyerId?: string; partyFind?: string;
  facts?: { titleContact?: S; titleEmail?: S; titlePhone?: S; titleVendorId?: S };
  tracker?: { no?: number | null; acqAgent?: S; dispoAgent?: S; leadSource?: S; leadManager?: S; coordinator?: S; transactionType?: S; contractStatus?: S } | null;
  vendorSellers?: { name: string; company: string; phone: string; email: string }[];
};

export type DealFindLook = {
  buyer?: (id: string) => { name?: S; company?: S; phone?: S; email?: S } | undefined;
  /** The closing file on this deal: title company, escrow officer, lender, buyer as typed there. */
  tx?: { titleCo?: S; titleContact?: S; titleEmail?: S; titlePhone?: S; lender?: S; buyerName?: S } | null;
  vendorName?: (id: string) => S;
};

const digits = (s: S) => { const d = (s ?? '').replace(/\D/g, ''); return d.length >= 3 ? d : ''; };

export function dealFind(p: FindDealPerson | undefined, d: FindDeal | undefined, look: DealFindLook = {}): string {
  const own = !!d?.addr;
  const T = d?.tracker;
  const b = d?.buyerId ? look.buyer?.(d.buyerId) : undefined;
  const tx = look.tx;
  const f = d?.facts;
  const parts: S[] = [
    d?.addr || p?.property.addr,
    own ? d!.city : p?.property.city,
    own ? d!.st : p?.property.st,
    own ? d!.zip : p?.property.zip,
    own ? '' : p?.property.apn,
    p?.name, p?.phone, digits(p?.phone), p?.email, p?.source, p?.market,
    d?.stage, d?.stage === 'Prospect' ? d.leadStage : '',
    d?.structure || T?.transactionType, T?.contractStatus,
    T?.acqAgent, T?.dispoAgent, T?.leadSource, T?.leadManager, T?.coordinator,
    T?.no != null ? `property ${T.no} #${T.no}` : '',
    b?.name, b?.company, b?.phone, digits(b?.phone), b?.email,
    f?.titleContact, f?.titleEmail, f?.titlePhone, f?.titleVendorId ? look.vendorName?.(f.titleVendorId) : '',
    tx?.titleCo, tx?.titleContact, tx?.titleEmail, tx?.titlePhone, tx?.lender, tx?.buyerName,
    ...(d?.vendorSellers ?? []).flatMap((v) => [v.name, v.company, v.phone, digits(v.phone), v.email]),
    d?.partyFind,
  ];
  return parts.filter((x): x is string => !!x && x !== '—').join(' ');
}
