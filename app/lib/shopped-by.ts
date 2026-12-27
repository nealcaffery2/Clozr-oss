// One row of "Also shopped by" (components/ShoppedBy, migration 506 deal_shop_history).

export type ShopRow = {
  deal_id: number; seller_id: number | null; submitted_at: string; asking_price: number | null;
  offer_amount: number | null; stage: string | null; lead_stage: string | null; archived_at: string | null;
  archived_reason: string | null; lead_source: string | null; vendor_id: number | null; company: string | null; contact: string | null;
};

const usd = (n: number | null) => (n == null ? null : '$' + Math.round(Number(n)).toLocaleString('en-US'));
const day = (s: string) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Maplegrove Estates LLC · asks $170,000 · Nov 18, 2026" plus where that deal stands. */
export function shopLine(r: ShopRow): { who: string; detail: string; status: string } {
  const who = r.company || r.contact || r.lead_source || `Deal ${r.deal_id}`;
  const detail = [r.asking_price != null ? `asks ${usd(r.asking_price)}` : null, day(r.submitted_at)].filter(Boolean).join(' · ');
  const status = r.archived_at
    ? `Archived${r.archived_reason ? `: ${r.archived_reason}` : ''}`
    : [r.lead_stage || r.stage, r.offer_amount != null ? `we offered ${usd(r.offer_amount)}` : null].filter(Boolean).join(' · ');
  return { who, detail, status };
}
