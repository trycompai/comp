import { describe, expect, it } from 'vitest';
import { isOwnLogoKey } from './logo-key';

describe('isOwnLogoKey', () => {
  it('accepts a key under the organization prefix', () => {
    expect(isOwnLogoKey({ organizationId: 'org_a', key: 'org_a/logo/1-x.png' })).toBe(true);
  });

  it('rejects another organization key, a lookalike prefix and empty values', () => {
    expect(isOwnLogoKey({ organizationId: 'org_a', key: 'org_b/trust-documents/1-x.pdf' })).toBe(
      false,
    );
    expect(isOwnLogoKey({ organizationId: 'org_a', key: 'org_ab/logo/x.png' })).toBe(false);
    expect(isOwnLogoKey({ organizationId: 'org_a', key: null })).toBe(false);
    expect(isOwnLogoKey({ organizationId: '', key: '/logo/x.png' })).toBe(false);
  });
});
