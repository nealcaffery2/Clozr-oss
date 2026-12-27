type MarketProfile = {
  markets?: string[] | null;
  criteria?: {
    location_prefs?: { type?: string; name?: string; state?: string; restricted?: boolean }[];
    locations?: { zips?: string[] };
  } | null;
};
export type RealtorBuyer = MarketProfile & {
  tags?: string[] | null;
  source?: string | null;
  buyerType?: string | null;
};
export type DealMarket = { city?: string | null; state?: string | null; zip?: string | null };

export const REALTOR_MARKET_MISMATCH = 'realtor has no confirmed market for this deal';

export const isRealtor = (b: RealtorBuyer) =>
  b.source === 'dispogenius-free-agents' || /^realtors?$/i.test(b.buyerType?.trim() ?? '')
  || b.tags?.some((tag) => /^realtors?$/i.test(tag.trim())) === true;

const clean = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
const zip5 = (value: unknown) => /^(\d{5})(?:-\d{4})?$/.exec(clean(value))?.[1];

export function realtorInMarket(buyer: MarketProfile, deal: DealMarket): boolean {
  const city = clean(deal.city);
  const state = clean(deal.state);
  const zip = zip5(deal.zip);
  const markets = buyer.markets ?? [];
  const prefs = Array.isArray(buyer.criteria?.location_prefs) ? buyer.criteria.location_prefs : [];
  const zips = buyer.criteria?.locations?.zips;
  if (zip && [...markets, ...(Array.isArray(zips) ? zips : [])].some((market) => zip5(market) === zip)) return true;
  if (city && state && markets.some((market) => {
    const [marketCity, marketState] = clean(market).split(',');
    return clean(marketCity) === city && clean(marketState) === state;
  })) return true;
  return prefs.some((p) => p && !p.restricted && (
    (p.type === 'zip' && !!zip && zip5(p.name) === zip)
    || (p.type === 'city' && !!city && !!state && clean(p.name) === city && clean(p.state) === state)
  ));
}

export function realtorMarketBlock(buyer: RealtorBuyer, deal: DealMarket): string | null {
  return isRealtor(buyer) && !realtorInMarket(buyer, deal) ? REALTOR_MARKET_MISMATCH : null;
}
