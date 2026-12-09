import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { InvitePeopleDto, MAX_INVITES_PER_REQUEST } from './invite-people.dto';

function buildDto(count: number): InvitePeopleDto {
  return plainToInstance(InvitePeopleDto, {
    invites: Array.from({ length: count }, (_, i) => ({
      email: `user${i}@example.com`,
      roles: ['employee'],
    })),
  });
}

describe('InvitePeopleDto', () => {
  it('accepts the maximum number of invites', async () => {
    const errors = await validate(buildDto(MAX_INVITES_PER_REQUEST));
    expect(errors).toHaveLength(0);
  });

  it('rejects more than the maximum number of invites', async () => {
    const errors = await validate(buildDto(MAX_INVITES_PER_REQUEST + 1));
    expect(errors.map((e) => e.property)).toContain('invites');
    expect(errors[0].constraints).toHaveProperty('arrayMaxSize');
  });
});
