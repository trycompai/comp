import { describe, expect, it } from 'vitest';
import { chunkInvites, MAX_INVITES_PER_REQUEST } from './invite-batches';

describe('chunkInvites', () => {
  it('keeps a small list in one batch', () => {
    expect(chunkInvites([1, 2, 3])).toEqual([[1, 2, 3]]);
  });

  it('splits a large CSV import into batches the API accepts', () => {
    const invites = Array.from({ length: MAX_INVITES_PER_REQUEST * 2 + 5 }, (_, i) => i);
    const batches = chunkInvites(invites);
    expect(batches.map((b) => b.length)).toEqual([
      MAX_INVITES_PER_REQUEST,
      MAX_INVITES_PER_REQUEST,
      5,
    ]);
    expect(batches.flat()).toEqual(invites);
  });

  it('returns no batch for an empty list', () => {
    expect(chunkInvites([])).toEqual([]);
  });
});
