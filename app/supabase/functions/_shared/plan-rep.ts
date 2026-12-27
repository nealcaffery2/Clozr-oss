// Who an action plan's email or text goes out from. Pure, so it runs under tsx.

export type RosterRow = { user_id: string; role: string | null; email: string | null; full_name: string | null };

/** The contact's own rep, else the workspace's named one, else the first SDR, else the owner. Only a current member counts. */
export function pickRep(i: { assignedTo?: string | null; settingRep?: string | null; roster: readonly RosterRow[]; ownerId: string | null }): RosterRow | null {
  const member = (id: string | null | undefined) => (id ? i.roster.find((r) => r.user_id === id) ?? null : null);
  return member(i.assignedTo) ?? member(i.settingRep) ?? i.roster.find((r) => r.role === 'sdr') ?? member(i.ownerId) ?? i.roster[0] ?? null;
}
