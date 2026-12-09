const send = jest.fn();

jest.mock('../app/s3', () => ({
  s3Client: { send: (...args: unknown[]) => send(...args) },
  APP_AWS_ORG_ASSETS_BUCKET: 'org-assets',
  BUCKET_NAME: undefined,
  APP_AWS_KNOWLEDGE_BASE_BUCKET: undefined,
  APP_AWS_QUESTIONNAIRE_UPLOAD_BUCKET: undefined,
}));
jest.mock('@trigger.dev/sdk', () => ({ tasks: { trigger: jest.fn() } }));
jest.mock('../stripe/stripe.service', () => ({ StripeService: class {} }));

import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { PurgeOrganizationExternalService } from './purge-organization-external.service';
import type { PurgeSnapshot } from './purge-organization.types';
import type { StripeService } from '../stripe/stripe.service';

const snapshot = {
  s3KeysByBucket: {
    orgAssets: [
      'org_b/trust-documents/1-victim.pdf',
      'org_a/logo/1-own.png',
      'legacy/trust-documents/3.pdf',
    ],
  },
  tenantWrittenS3Keys: {
    orgAssets: ['org_b/trust-documents/1-victim.pdf'],
  },
} as unknown as PurgeSnapshot;

function notFound() {
  return Object.assign(new Error('NotFound'), { name: 'NotFound' });
}

function makeService() {
  return new PurgeOrganizationExternalService({} as StripeService);
}

describe('PurgeOrganizationExternalService S3 ownership', () => {
  beforeEach(() => send.mockReset());

  it('never deletes a tenant-written key under another prefix but deletes server-written keys', async () => {
    send.mockImplementation(async (cmd: unknown) => {
      if (cmd instanceof ListObjectsV2Command)
        return { Contents: [{ Key: 'org_a/trust-documents/2.pdf' }] };
      return { Errors: [] };
    });

    await makeService().cleanupS3('org_a', snapshot);

    const deletes = send.mock.calls
      .map(([cmd]) => cmd)
      .filter((cmd): cmd is DeleteObjectsCommand => cmd instanceof DeleteObjectsCommand);
    const deletedKeys = deletes.flatMap(
      (cmd) => cmd.input.Delete?.Objects?.map((o) => o.Key) ?? [],
    );
    expect(deletedKeys.sort()).toEqual([
      'legacy/trust-documents/3.pdf',
      'org_a/logo/1-own.png',
      'org_a/trust-documents/2.pdf',
    ]);
  });

  it('passes verification while the foreign tenant-written object still exists', async () => {
    send.mockImplementation(async (cmd: unknown) => {
      if (cmd instanceof ListObjectsV2Command) return { Contents: [] };
      if (cmd instanceof HeadObjectCommand) {
        if (cmd.input.Key === 'org_b/trust-documents/1-victim.pdf') return {};
        throw notFound();
      }
      throw new Error('unexpected command');
    });

    await expect(makeService().verifyS3Clean('org_a', snapshot)).resolves.toBe(
      true,
    );
    const headed = send.mock.calls
      .map(([cmd]) => cmd)
      .filter((cmd): cmd is HeadObjectCommand => cmd instanceof HeadObjectCommand)
      .map((cmd) => cmd.input.Key);
    expect(headed).toEqual(['legacy/trust-documents/3.pdf']);
  });

  it('fails verification while a server-written key outside the prefix remains', async () => {
    send.mockImplementation(async (cmd: unknown) => {
      if (cmd instanceof ListObjectsV2Command) return { Contents: [] };
      if (cmd instanceof HeadObjectCommand) return {};
      throw new Error('unexpected command');
    });

    await expect(makeService().verifyS3Clean('org_a', snapshot)).resolves.toBe(
      false,
    );
  });

  it('fails verification while own-prefix objects remain', async () => {
    send.mockResolvedValue({ Contents: [{ Key: 'org_a/logo/1-own.png' }] });
    await expect(makeService().verifyS3Clean('org_a', snapshot)).resolves.toBe(
      false,
    );
  });
});
