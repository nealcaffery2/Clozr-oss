// Sequence unifier PRs B, C and D. A bulk SMS campaign (lib/sms-campaigns.ts),
// a dispo blast (lib/dispo-campaign.ts) and a cold-email campaign
// (cold-pool/index.ts) now each also write a canonical action_plan — an
// "audience" sequence — so the outreach lives on one model. Delivery still goes
// through each system's own runner (scheduled-send for SMS campaigns,
// dispo-campaign-tick for dispo, cold-campaign-tick for cold), not plan-tick.
// This marker (action_plans.settings.delivery) keeps those mirror plans off
// plan-tick: without it the campaign would send twice, once from each runner.
// Shared by the writers (lib/plans.ts, cold-pool/index.ts), the skip in
// plan-tick, and the test. Pure (no jsr/browser imports) so Deno, the web build
// and tsx can all read it.

export const LEGACY_SMS_DELIVERY = 'legacy_sms';
export const LEGACY_DISPO_DELIVERY = 'legacy_dispo';
export const LEGACY_COLD_DELIVERY = 'legacy_cold';

const LEGACY_DELIVERY = new Set<string>([LEGACY_SMS_DELIVERY, LEGACY_DISPO_DELIVERY, LEGACY_COLD_DELIVERY]);

/** A plan a legacy runner delivers (scheduled-send / dispo-campaign-tick); plan-tick must not enroll or send it. */
export function isLegacyDeliveryPlan(settings: unknown): boolean {
  return (
    !!settings &&
    typeof settings === 'object' &&
    typeof (settings as { delivery?: unknown }).delivery === 'string' &&
    LEGACY_DELIVERY.has((settings as { delivery: string }).delivery)
  );
}
