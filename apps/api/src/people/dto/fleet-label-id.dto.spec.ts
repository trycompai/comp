import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateOrganizationDto } from '../../organization/dto/update-organization.dto';
import { BulkCreatePeopleDto } from './bulk-create-people.dto';
import { CreatePeopleDto } from './create-people.dto';
import { UpdatePeopleDto } from './update-people.dto';

jest.mock('@db', () => ({ Departments: { it: 'it' } }));

/**
 * FleetDM label ids are shared across tenants, so only server-side flows may
 * assign them. Mirrors the global ValidationPipe (whitelist +
 * forbidNonWhitelisted): a client-supplied fleetDmLabelId must be rejected.
 */
async function errorsFor<T extends object>(
  dto: new () => T,
  plain: Record<string, unknown>,
) {
  return validate(plainToInstance(dto, plain), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

describe('fleetDmLabelId is not client-settable', () => {
  it('rejects it on POST /v1/people', async () => {
    const errors = await errorsFor(CreatePeopleDto, {
      userId: 'usr_1',
      role: 'employee',
      fleetDmLabelId: 1,
    });
    expect(errors.map((error) => error.property)).toContain('fleetDmLabelId');
  });

  it('rejects it on POST /v1/people/bulk', async () => {
    const errors = await errorsFor(BulkCreatePeopleDto, {
      members: [{ userId: 'usr_1', role: 'employee', fleetDmLabelId: 1 }],
    });
    expect(JSON.stringify(errors)).toContain('fleetDmLabelId');
  });

  it('rejects it on PATCH /v1/people/:id', async () => {
    const errors = await errorsFor(UpdatePeopleDto, { fleetDmLabelId: 1 });
    expect(errors.map((error) => error.property)).toEqual(['fleetDmLabelId']);
  });

  it('rejects it on PATCH /v1/organization', async () => {
    const errors = await errorsFor(UpdateOrganizationDto, {
      fleetDmLabelId: 1,
    });
    expect(errors.map((error) => error.property)).toEqual(['fleetDmLabelId']);
  });
});
