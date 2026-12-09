// Matches MAX_INVITES_PER_REQUEST in apps/api/src/people/dto/invite-people.dto.ts.
export const MAX_INVITES_PER_REQUEST = 1000;

export function chunkInvites<T>(invites: T[]): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < invites.length; i += MAX_INVITES_PER_REQUEST) {
    batches.push(invites.slice(i, i + MAX_INVITES_PER_REQUEST));
  }
  return batches;
}
