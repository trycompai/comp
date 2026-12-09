import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreatePolicyDto } from './dto/create-policy.dto';
import { UpdatePolicyDto } from './dto/update-policy.dto';
import { pickEditablePolicyFields } from './policy-write-fields';

const validationOptions = { whitelist: true, forbidNonWhitelisted: true };

describe('policy write fields', () => {
  it('rejects signedBy on create', async () => {
    const dto = plainToInstance(CreatePolicyDto, {
      name: 'Policy',
      content: [],
      signedBy: ['mem_forged'],
    });
    const errors = await validate(dto, validationOptions);
    expect(errors.map((e) => e.property)).toContain('signedBy');
  });

  it('rejects signedBy on update', async () => {
    const dto = plainToInstance(UpdatePolicyDto, { signedBy: [] });
    const errors = await validate(dto, validationOptions);
    expect(errors.map((e) => e.property)).toContain('signedBy');
  });

  it('keeps only editable columns', () => {
    const picked = pickEditablePolicyFields({
      name: 'Policy',
      signedBy: ['mem_forged'],
      currentVersionId: 'ver_1',
    } as unknown as UpdatePolicyDto);
    expect(picked).toEqual({ name: 'Policy' });
  });
});
