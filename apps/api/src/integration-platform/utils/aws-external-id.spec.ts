import { HttpException } from '@nestjs/common';
import { resolveAwsExternalId } from './aws-external-id';

describe('resolveAwsExternalId', () => {
  describe('new connection', () => {
    it("defaults to the org's own id", () => {
      expect(
        resolveAwsExternalId({ organizationId: 'org_a', supplied: undefined }),
      ).toBe('org_a');
      expect(
        resolveAwsExternalId({ organizationId: 'org_a', supplied: '  ' }),
      ).toBe('org_a');
    });

    it("accepts the org's own id", () => {
      expect(
        resolveAwsExternalId({ organizationId: 'org_a', supplied: ' org_a ' }),
      ).toBe('org_a');
    });

    it("rejects another org's id", () => {
      expect(() =>
        resolveAwsExternalId({ organizationId: 'org_a', supplied: 'org_victim' }),
      ).toThrow(HttpException);
    });

    it('rejects a value the org picked itself', () => {
      expect(() =>
        resolveAwsExternalId({ organizationId: 'org_a', supplied: 'my-secret' }),
      ).toThrow(/must be your Comp AI organization ID \(org_a\)/);
    });
  });

  describe('credential update', () => {
    it('keeps a stored custom value when none is sent', () => {
      expect(
        resolveAwsExternalId({
          organizationId: 'org_a',
          supplied: undefined,
          stored: 'legacy-custom',
        }),
      ).toBe('legacy-custom');
    });

    it('keeps a stored custom value re-sent unchanged by the configure form', () => {
      expect(
        resolveAwsExternalId({
          organizationId: 'org_a',
          supplied: 'legacy-custom',
          stored: 'legacy-custom',
        }),
      ).toBe('legacy-custom');
    });

    it("allows moving to the org's own id", () => {
      expect(
        resolveAwsExternalId({
          organizationId: 'org_a',
          supplied: 'org_a',
          stored: 'legacy-custom',
        }),
      ).toBe('org_a');
    });

    it("rejects switching to another org's id", () => {
      expect(() =>
        resolveAwsExternalId({
          organizationId: 'org_a',
          supplied: 'org_victim',
          stored: 'org_a',
        }),
      ).toThrow(HttpException);
    });
  });
});
