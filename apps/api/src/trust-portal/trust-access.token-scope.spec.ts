import { NotFoundException } from '@nestjs/common';
import { db, TrustFramework } from '@db';
import { NdaPdfService } from './nda-pdf.service';
import { TrustEmailService } from './email.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { PolicyPdfRendererService } from './policy-pdf-renderer.service';
import { TrustCustomFrameworkService } from './trust-custom-framework.service';
import { TrustAccessService } from './trust-access.service';

jest.mock('@trigger.dev/sdk', () => ({ tasks: { trigger: jest.fn() } }));

jest.mock('@db', () => ({
  db: {
    trust: { findUnique: jest.fn(), update: jest.fn() },
    trustNDAAgreement: { findUnique: jest.fn() },
    trustAccessGrant: { findUnique: jest.fn() },
    trustResource: { findMany: jest.fn(), findUnique: jest.fn() },
    trustCustomFramework: { findMany: jest.fn(), findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
  Prisma: {},
  TrustFramework: {
    iso_27001: 'iso_27001',
    soc2_type2: 'soc2_type2',
    gdpr: 'gdpr',
  },
}));

jest.mock('../app/s3', () => ({
  APP_AWS_ORG_ASSETS_BUCKET: 'org-assets',
  s3Client: { send: jest.fn() },
  getSignedUrl: jest.fn(),
}));

const mockDb = jest.mocked(db, { shallow: false });

const ndaPdfService = {
  generateNdaPdf: jest.fn().mockResolvedValue(Buffer.from('pdf')),
  uploadNdaPdf: jest.fn().mockResolvedValue('org_1/nda/nda_1.pdf'),
  getSignedUrl: jest.fn().mockResolvedValue('https://s3.example.com/nda.pdf'),
};
const emailService = { sendAccessGrantedEmail: jest.fn() };

const service = new TrustAccessService(
  ndaPdfService as unknown as NdaPdfService,
  emailService as unknown as TrustEmailService,
  {} as AttachmentsService,
  {} as PolicyPdfRendererService,
  {} as TrustCustomFrameworkService,
);
jest
  .spyOn(
    service as unknown as { buildPortalAccessUrl: () => Promise<string> },
    'buildPortalAccessUrl',
  )
  .mockResolvedValue('https://portal.example.com/access/token');

const activeGrant = {
  id: 'tag_1',
  status: 'active',
  subjectEmail: 'reviewer@client.com',
  expiresAt: new Date(Date.now() + 86_400_000),
  accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
  accessRequest: { organizationId: 'org_1', name: 'Reviewer' },
};

describe('TrustAccessService signNda signer identity', () => {
  const grantCreate = jest.fn();
  const ndaUpdate = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    grantCreate.mockResolvedValue({ id: 'tag_1', expiresAt: new Date() });
    ndaUpdate.mockResolvedValue({ id: 'nda_1' });
    mockDb.trustNDAAgreement.findUnique.mockResolvedValue({
      id: 'nda_1',
      organizationId: 'org_1',
      accessRequestId: 'tar_1',
      status: 'pending',
      signTokenExpiresAt: new Date(Date.now() + 86_400_000),
      grant: null,
      accessRequest: {
        email: 'Approved@Client.com',
        requestedDurationDays: 30,
        organization: { name: 'Acme Security' },
      },
    } as never);
    mockDb.$transaction.mockImplementation(((
      cb: (tx: unknown) => Promise<unknown>,
    ) =>
      cb({
        trustAccessGrant: { create: grantCreate },
        trustNDAAgreement: { update: ndaUpdate },
      })) as never);
  });

  it('ignores a differing body email and binds everything to the approved email', async () => {
    await service.signNda(
      'tok',
      'Mallory',
      'attacker@evil.com',
      '1.1.1.1',
      'ua',
    );

    expect(ndaPdfService.generateNdaPdf).toHaveBeenCalledWith(
      expect.objectContaining({ signerEmail: 'Approved@Client.com' }),
    );
    expect(grantCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ subjectEmail: 'Approved@Client.com' }),
    });
    expect(ndaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ signerEmail: 'Approved@Client.com' }),
      }),
    );
    expect(emailService.sendAccessGrantedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: 'Approved@Client.com' }),
    );
    const allCalls = JSON.stringify([
      ndaPdfService.generateNdaPdf.mock.calls,
      grantCreate.mock.calls,
      ndaUpdate.mock.calls,
      emailService.sendAccessGrantedEmail.mock.calls,
    ]);
    expect(allCalls).not.toContain('attacker@evil.com');
  });

  it('signs with the approved email when the body matches case-insensitively', async () => {
    await service.signNda(
      'tok',
      'Chang Liu',
      ' approved@client.COM ',
      '1.1.1.1',
      'ua',
    );

    expect(ndaPdfService.generateNdaPdf).toHaveBeenCalledWith(
      expect.objectContaining({ signerEmail: 'Approved@Client.com' }),
    );
    expect(grantCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ subjectEmail: 'Approved@Client.com' }),
    });
    expect(ndaUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ signerEmail: 'Approved@Client.com' }),
      }),
    );
    expect(emailService.sendAccessGrantedEmail).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: 'Approved@Client.com' }),
    );
  });
});

describe('TrustAccessService compliance resources by access token', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.trustAccessGrant.findUnique.mockResolvedValue(activeGrant as never);
    mockDb.trust.findUnique.mockResolvedValue({
      iso27001: false,
      soc2type2: false,
      soc2: false,
      gdpr: true,
    } as never);
  });

  it('download of a disabled native framework is not-found and never writes Trust', async () => {
    mockDb.trustResource.findUnique.mockResolvedValue({
      s3Key: 'k',
      fileName: 'iso.pdf',
    } as never);

    await expect(
      service.getComplianceResourceUrlByAccessToken(
        'tok',
        TrustFramework.iso_27001,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mockDb.trust.update).not.toHaveBeenCalled();
  });

  it('download of an enabled native framework proceeds without writing Trust', async () => {
    mockDb.trustResource.findUnique.mockResolvedValue({
      s3Key: 'k',
      fileName: 'gdpr.pdf',
    } as never);
    const watermark = jest
      .spyOn(
        service as unknown as {
          watermarkAndSignTrustResource: () => Promise<unknown>;
        },
        'watermarkAndSignTrustResource',
      )
      .mockResolvedValue({ signedUrl: 'https://signed' });

    await expect(
      service.getComplianceResourceUrlByAccessToken('tok', TrustFramework.gdpr),
    ).resolves.toEqual({ signedUrl: 'https://signed' });
    expect(watermark).toHaveBeenCalled();
    expect(mockDb.trust.update).not.toHaveBeenCalled();
  });

  it('download of a disabled custom framework is not-found', async () => {
    mockDb.trustResource.findUnique.mockResolvedValue({
      s3Key: 'k',
      fileName: 'c.pdf',
    } as never);
    mockDb.trustCustomFramework.findFirst.mockResolvedValue(null);

    await expect(
      service.getCustomComplianceResourceUrlByAccessToken('tok', 'cf_1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mockDb.trustCustomFramework.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org_1', customFrameworkId: 'cf_1', enabled: true },
      }),
    );
  });

  it('list only queries frameworks the portal currently shows', async () => {
    mockDb.trustCustomFramework.findMany.mockResolvedValue([
      { customFrameworkId: 'cf_on' },
    ] as never);
    mockDb.trustResource.findMany.mockResolvedValue([]);

    await service.getComplianceResourcesByAccessToken('tok');

    expect(mockDb.trustResource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'org_1',
          OR: [
            { framework: { in: ['gdpr'] } },
            { customFrameworkId: { in: ['cf_on'] } },
          ],
        },
      }),
    );
  });

  it('legacy soc2 flag keeps soc2_type2 listed', async () => {
    mockDb.trust.findUnique.mockResolvedValue({ soc2: true } as never);
    mockDb.trustCustomFramework.findMany.mockResolvedValue([]);
    mockDb.trustResource.findMany.mockResolvedValue([]);

    await service.getComplianceResourcesByAccessToken('tok');

    expect(mockDb.trustResource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { framework: { in: ['soc2_type2'] } },
            { customFrameworkId: { in: [] } },
          ],
        }),
      }),
    );
  });
});
