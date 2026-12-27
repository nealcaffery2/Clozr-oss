/**
 * Audience → record ids, server side (migration 577). The action-plan engine
 * learned bulk-audience enrolment, so plan-tick resolves a plan's `audience`
 * to the seller ids to enrol. This is the server twin of the browser resolver
 * in lib/sms-campaigns.ts `resolveAudience`: same `Audience` shape, same
 * `people_page` read (ids_only returns every match, not one page).
 *
 * It resolves the kinds a sequence stores: `ids` (the ids themselves),
 * `filter` (a ready people_page spec), and `none`. A `smart_list` (a list by
 * name) or `followup` is a browser/legacy concept — the builder turns a chosen
 * list into a `filter` spec before saving, so those are not resolved here.
 *
 * Pure except for the one people_page RPC, so tools/audience-resolve.test.ts
 * can run peoplePageArgs and resolveAudience against a fake client.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

/** A people_page spec as lib/people-page.ts `serverFilters` produces it. */
export type AudienceSpec = { filters?: Record<string, unknown>; sort?: string; dir?: string };

export type Audience =
  | { kind: 'ids'; ids: number[] }
  | { kind: 'filter'; spec: AudienceSpec }
  | { kind: 'smart_list'; list: string }
  | { kind: 'followup'; campaign_id: number }
  | { kind: 'none' };

/** The people_page arguments for a filter audience; ids_only makes it return every match. */
export function peoplePageArgs(workspaceId: number, spec: AudienceSpec) {
  return {
    p_ws: workspaceId,
    p_filters: { ...(spec.filters ?? {}), ids_only: true },
    p_sort: spec.sort ?? 'created',
    p_dir: spec.dir ?? 'desc',
    p_lim: 50,
    p_off: 0,
  };
}

const cleanIds = (ids: unknown): number[] =>
  Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];

/** The record ids an audience resolves to, read now. Throws for a kind a sequence cannot carry. */
export async function resolveAudience(admin: SupabaseClient, workspaceId: number, audience: Audience): Promise<number[]> {
  switch (audience.kind) {
    case 'ids':
      return cleanIds(audience.ids);
    case 'none':
      return [];
    case 'filter': {
      const { data, error } = await admin.rpc('people_page', peoplePageArgs(workspaceId, audience.spec));
      if (error) throw new Error(`people_page: ${error.message}`);
      return cleanIds((data as { ids?: unknown } | null)?.ids);
    }
    default:
      throw new Error(`audience "${(audience as { kind?: string }).kind}" cannot be resolved from a sequence; build it from a People filter`);
  }
}
