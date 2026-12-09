import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthContext } from '@/auth/types';
import { EvidenceFormsService } from './evidence-forms.service';
import type { AttachmentsService } from '@/attachments/attachments.service';
import { db } from '@db';

jest.mock(
  '@/attachments/attachments.service',
  () => ({
    AttachmentsService: class AttachmentsService {},
  }),
  { virtual: true },
);

jest.mock('../frameworks/frameworks-timeline.helper', () => ({
  checkAutoCompletePhases: jest.fn().mockResolvedValue(undefined),
}));

const assertCanSubmitMock = jest.fn().mockResolvedValue(undefined);
jest.mock('./evidence-form-submit-access', () => ({
  assertCanSubmitEvidenceForm: (...args: unknown[]) =>
    assertCanSubmitMock(...args),
}));

jest.mock('../timelines/timelines.service', () => ({
  TimelinesService: class TimelinesService {},
}));

jest.mock('@db', () => {
  const evidenceFormTypeEnum = {
    board_meeting: 'board_meeting',
    it_leadership_meeting: 'it_leadership_meeting',
    risk_committee_meeting: 'risk_committee_meeting',
    meeting: 'meeting',
    access_request: 'access_request',
    whistleblower_report: 'whistleblower_report',
    penetration_test: 'penetration_test',
    rbac_matrix: 'rbac_matrix',
    infrastructure_inventory: 'infrastructure_inventory',
    employee_performance_evaluation: 'employee_performance_evaluation',
    network_diagram: 'network_diagram',
    tabletop_exercise: 'tabletop_exercise',
  };

  return {
    EvidenceFormType: evidenceFormTypeEnum,
    db: {
      evidenceSubmission: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        groupBy: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
        delete: jest.fn(),
      },
      evidenceFormSetting: {
        findMany: jest.fn(),
        upsert: jest.fn(),
      },
    },
  };
});

type MockDb = {
  evidenceSubmission: {
    findFirst: jest.Mock;
    findMany: jest.Mock;
    groupBy: jest.Mock;
    update: jest.Mock;
    create: jest.Mock;
    delete: jest.Mock;
  };
  evidenceFormSetting: {
    findMany: jest.Mock;
    upsert: jest.Mock;
  };
};

describe('EvidenceFormsService', () => {
  const authContext: AuthContext = {
    organizationId: 'org_123',
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userRoles: ['admin'],
    userId: 'usr_reviewer',
    userEmail: 'reviewer@example.com',
  };

  const getPresignedDownloadUrlMock = jest.fn();
  const attachmentsServiceMock = {
    uploadToS3: jest.fn(),
    getPresignedDownloadUrl: getPresignedDownloadUrlMock,
  } as unknown as AttachmentsService;

  const timelinesServiceMock =
    {} as unknown as import('../timelines/timelines.service').TimelinesService;

  const evidenceFormsNotifierMock = {
    notifyAccessRequestSubmitted: jest.fn().mockResolvedValue(undefined),
  };

  const service = new EvidenceFormsService(
    attachmentsServiceMock,
    timelinesServiceMock,
    evidenceFormsNotifierMock as unknown as import('./evidence-forms-notifier.service').EvidenceFormsNotifierService,
  );
  const mockedDb = db as unknown as MockDb;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('file uploads', () => {
    const toBase64 = (text: string) => Buffer.from(text).toString('base64');

    it.each([
      ['page.html', 'text/html', '<html><script>alert(1)</script></html>'],
      ['evil.svg', 'image/svg+xml', '<svg onload="alert(1)"/>'],
      ['run.js', 'text/javascript', 'alert(1)'],
      ['notes.pdf', 'text/html', '<script>alert(1)</script>'],
      ['report.pdf', 'application/pdf', '<script>alert(1)</script>'],
    ])(
      'rejects %s (%s) on both upload endpoints before storing it',
      async (fileName, fileType, content) => {
        const payload = { fileName, fileType, fileData: toBase64(content) };

        await expect(
          service.uploadFile({
            organizationId: 'org_123',
            authContext,
            payload: { formType: 'meeting', ...payload },
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          service.uploadSubmission({
            organizationId: 'org_123',
            formType: 'meeting',
            userId: 'usr_reviewer',
            payload,
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(attachmentsServiceMock.uploadToS3).not.toHaveBeenCalled();
      },
    );

    it('stores a valid PDF evidence file', async () => {
      (attachmentsServiceMock.uploadToS3 as jest.Mock).mockResolvedValue(
        'org_123/attachments/evidence-forms/meeting/key-report.pdf',
      );
      getPresignedDownloadUrlMock.mockResolvedValue('https://signed/file');

      const result = await service.uploadFile({
        organizationId: 'org_123',
        authContext,
        payload: {
          formType: 'meeting',
          fileName: 'report.pdf',
          fileType: 'application/pdf',
          fileData: toBase64('%PDF-1.4 minutes'),
        },
      });

      expect(attachmentsServiceMock.uploadToS3).toHaveBeenCalledTimes(1);
      expect(result.fileKey).toContain('report.pdf');
    });
  });

  describe('getFormStatuses', () => {
    it('includes relevance settings alongside latest submission dates', async () => {
      mockedDb.evidenceSubmission.groupBy.mockResolvedValue([
        {
          formType: 'meeting',
          _max: { submittedAt: new Date('2026-01-01T00:00:00.000Z') },
        },
      ]);
      mockedDb.evidenceFormSetting.findMany.mockResolvedValue([
        { formType: 'meeting', isNotRelevant: true },
      ]);

      const result = await service.getFormStatuses('org_123');

      expect(mockedDb.evidenceFormSetting.findMany).toHaveBeenCalledWith({
        where: { organizationId: 'org_123' },
        select: { formType: true, isNotRelevant: true },
      });
      expect(result.meeting).toEqual({
        lastSubmittedAt: '2026-01-01T00:00:00.000Z',
        isNotRelevant: true,
      });
      expect(result['access-request']).toEqual({
        lastSubmittedAt: null,
        isNotRelevant: false,
      });
    });
  });

  describe('getFormSettings', () => {
    it('returns one setting entry for every document form', async () => {
      mockedDb.evidenceFormSetting.findMany.mockResolvedValue([
        {
          formType: 'access_request',
          isNotRelevant: true,
          updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        },
      ]);

      const result = await service.getFormSettings('org_123');

      expect(result).toContainEqual({
        formType: 'access-request',
        isNotRelevant: true,
        updatedAt: '2026-01-02T00:00:00.000Z',
      });
      expect(result).toContainEqual({
        formType: 'meeting',
        isNotRelevant: false,
        updatedAt: null,
      });
    });
  });

  describe('updateFormSetting', () => {
    it('upserts a document relevance setting', async () => {
      mockedDb.evidenceFormSetting.upsert.mockResolvedValue({
        formType: 'meeting',
        isNotRelevant: true,
        updatedAt: new Date('2026-01-03T00:00:00.000Z'),
      });

      const result = await service.updateFormSetting({
        organizationId: 'org_123',
        formType: 'meeting',
        payload: { isNotRelevant: true },
      });

      expect(mockedDb.evidenceFormSetting.upsert).toHaveBeenCalledWith({
        where: {
          organizationId_formType: {
            organizationId: 'org_123',
            formType: 'meeting',
          },
        },
        create: {
          organizationId: 'org_123',
          formType: 'meeting',
          isNotRelevant: true,
        },
        update: { isNotRelevant: true },
        select: {
          formType: true,
          isNotRelevant: true,
          updatedAt: true,
        },
      });
      expect(result).toEqual({
        formType: 'meeting',
        isNotRelevant: true,
        updatedAt: '2026-01-03T00:00:00.000Z',
      });
    });
  });

  describe('permission-guarded access (no role-token checks)', () => {
    const customRoleSession: AuthContext = {
      ...authContext,
      userRoles: ['risk-owner'],
    };
    const evidenceApiKey: AuthContext = {
      organizationId: 'org_123',
      authType: 'api-key',
      isApiKey: true,
      isPlatformAdmin: false,
      userRoles: null,
      apiKeyScopes: ['evidence:create', 'evidence:delete'],
    };

    it.each([
      ['a custom-role session', customRoleSession],
      ['an evidence-scoped API key', evidenceApiKey],
    ])('deletes a submission for %s', async (_label, ctx) => {
      mockedDb.evidenceSubmission.findFirst.mockResolvedValue({ id: 'sub_1' });
      mockedDb.evidenceSubmission.delete.mockResolvedValue({ id: 'sub_1' });

      await expect(
        service.deleteSubmission({
          organizationId: 'org_123',
          authContext: ctx,
          formType: 'meeting',
          submissionId: 'sub_1',
        }),
      ).resolves.toEqual({ success: true, id: 'sub_1' });
      expect(mockedDb.evidenceSubmission.delete).toHaveBeenCalledWith({
        where: { id: 'sub_1' },
      });
    });

    it('submits a company form for an API key, attributed to the acting user', async () => {
      mockedDb.evidenceSubmission.create.mockResolvedValue({
        id: 'sub_api',
        formType: 'meeting',
        submittedBy: null,
      });

      await service.submitForm({
        organizationId: 'org_123',
        formType: 'meeting',
        payload: {
          submissionDate: '2026-01-01T00:00:00.000Z',
          attendees: 'Board members',
          date: '2026-01-01',
          meetingMinutes: 'Discussed Q1 roadmap',
          meetingMinutesApprovedBy: 'CEO',
          approvedDate: '2026-01-02',
        },
        authContext: evidenceApiKey,
        actingUserId: 'usr_owner',
      });

      expect(assertCanSubmitMock).toHaveBeenCalledWith(
        expect.objectContaining({ authContext: evidenceApiKey }),
      );
      expect(mockedDb.evidenceSubmission.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ submittedById: 'usr_owner' }),
        }),
      );
    });

    it('uploads a companion file for an API key', async () => {
      (attachmentsServiceMock.uploadToS3 as jest.Mock).mockResolvedValue(
        'org_123/attachments/evidence-forms/meeting/key-a.pdf',
      );
      getPresignedDownloadUrlMock.mockResolvedValue('https://signed/file');

      await expect(
        service.uploadFile({
          organizationId: 'org_123',
          authContext: evidenceApiKey,
          payload: {
            formType: 'meeting',
            fileName: 'a.pdf',
            fileType: 'application/pdf',
            fileData: Buffer.from('%PDF-1.4 x').toString('base64'),
          },
        }),
      ).resolves.toMatchObject({ fileName: 'a.pdf' });
      expect(assertCanSubmitMock).toHaveBeenCalledWith(
        expect.objectContaining({ authContext: evidenceApiKey }),
      );
    });
  });

  describe('submitForm', () => {
    const accessRequestPayload = {
      submissionDate: '2026-01-01T00:00:00.000Z',
      userName: 'Jane Employee',
      accountsNeeded: 'GitHub (org: engineering)',
      permissionsNeeded: 'write',
      reasonForRequest: 'Needs write access for a new project',
      accessGrantedBy: 'IT Admin',
      dateAccessGranted: '2026-01-01',
    };

    it('creates no row when the caller may not submit this form', async () => {
      assertCanSubmitMock.mockRejectedValueOnce(
        new ForbiddenException('Submitting this form requires the evidence:create permission'),
      );
      mockedDb.evidenceSubmission.create.mockClear();

      await expect(
        service.submitForm({
          organizationId: 'org_123',
          formType: 'board-meeting',
          payload: {},
          authContext,
          actingUserId: 'usr_reviewer',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(assertCanSubmitMock).toHaveBeenCalledWith({
        organizationId: 'org_123',
        formType: 'board-meeting',
        authContext,
      });
      expect(mockedDb.evidenceSubmission.create).not.toHaveBeenCalled();
    });

    it('notifies owners/admins after an access-request submission', async () => {
      mockedDb.evidenceSubmission.create.mockResolvedValue({
        id: 'sub_access_1',
        formType: 'access_request',
        data: accessRequestPayload,
        submittedBy: {
          id: 'usr_reviewer',
          name: 'Jane Employee',
          email: 'reviewer@example.com',
        },
      });

      await service.submitForm({
        organizationId: 'org_123',
        formType: 'access-request',
        payload: accessRequestPayload,
        authContext,
        actingUserId: 'usr_reviewer',
      });

      expect(
        evidenceFormsNotifierMock.notifyAccessRequestSubmitted,
      ).toHaveBeenCalledWith({
        organizationId: 'org_123',
        submitterUserId: 'usr_reviewer',
        submitterName: 'Jane Employee',
        submissionId: 'sub_access_1',
        data: accessRequestPayload,
      });
    });

    it('does not notify owners/admins for non access-request submissions', async () => {
      const meetingPayload = {
        submissionDate: '2026-01-01T00:00:00.000Z',
        attendees: 'Board members',
        date: '2026-01-01',
        meetingMinutes: 'Discussed Q1 roadmap',
        meetingMinutesApprovedBy: 'CEO',
        approvedDate: '2026-01-02',
      };

      mockedDb.evidenceSubmission.create.mockResolvedValue({
        id: 'sub_meeting_1',
        formType: 'meeting',
        data: meetingPayload,
        submittedBy: {
          id: 'usr_reviewer',
          name: 'Jane Employee',
          email: 'reviewer@example.com',
        },
      });

      await service.submitForm({
        organizationId: 'org_123',
        formType: 'meeting',
        payload: meetingPayload,
        authContext,
        actingUserId: 'usr_reviewer',
      });

      expect(
        evidenceFormsNotifierMock.notifyAccessRequestSubmitted,
      ).not.toHaveBeenCalled();
    });
  });

  describe('file field organization guard', () => {
    const pentestPayload = (fileKey: string) => ({
      submissionDate: '2026-01-01T00:00:00.000Z',
      testDate: '2026-01-01',
      vendorName: 'Acme Security',
      summary: 'No critical findings',
      pentestReport: {
        fileName: 'report.pdf',
        fileKey,
        downloadUrl: 'https://example.com/stale-signed-url',
      },
    });

    describe('submitForm', () => {
      it("rejects a fileKey belonging to another organization's attachments", async () => {
        await expect(
          service.submitForm({
            organizationId: 'org_123',
            formType: 'penetration-test',
            payload: pentestPayload(
              'org_999/attachments/evidence-forms/penetration-test/evil.pdf',
            ),
            authContext,
            actingUserId: 'usr_reviewer',
          }),
        ).rejects.toThrow(
          'Submitted file does not belong to this organization',
        );

        expect(mockedDb.evidenceSubmission.create).not.toHaveBeenCalled();
      });

      it("accepts a fileKey belonging to the caller's own organization", async () => {
        const fileKey =
          'org_123/attachments/evidence-forms/penetration-test/report.pdf';

        mockedDb.evidenceSubmission.create.mockResolvedValue({
          id: 'sub_pentest_1',
          formType: 'penetration_test',
          data: pentestPayload(fileKey),
          submittedBy: {
            id: 'usr_reviewer',
            name: 'Jane Employee',
            email: 'reviewer@example.com',
          },
        });

        await expect(
          service.submitForm({
            organizationId: 'org_123',
            formType: 'penetration-test',
            payload: pentestPayload(fileKey),
            authContext,
            actingUserId: 'usr_reviewer',
          }),
        ).resolves.toMatchObject({ id: 'sub_pentest_1' });
      });
    });

    describe('getSubmission (refreshFileUrls)', () => {
      it('does not presign a stored fileKey outside the organization and clears its download URL', async () => {
        mockedDb.evidenceSubmission.findFirst.mockResolvedValue({
          id: 'sub_pentest_2',
          formType: 'penetration_test',
          data: pentestPayload(
            'org_999/attachments/evidence-forms/penetration-test/evil.pdf',
          ),
          submittedBy: null,
          reviewedBy: null,
        });

        const result = await service.getSubmission({
          organizationId: 'org_123',
          authContext,
          formType: 'penetration-test',
          submissionId: 'sub_pentest_2',
        });

        expect(getPresignedDownloadUrlMock).not.toHaveBeenCalled();
        expect(result.submission.data).toMatchObject({
          pentestReport: { downloadUrl: null },
        });
      });

      it("presigns a stored fileKey that belongs to the caller's organization", async () => {
        getPresignedDownloadUrlMock.mockResolvedValue(
          'https://example.com/fresh-signed-url',
        );
        const fileKey =
          'org_123/attachments/evidence-forms/penetration-test/report.pdf';

        mockedDb.evidenceSubmission.findFirst.mockResolvedValue({
          id: 'sub_pentest_3',
          formType: 'penetration_test',
          data: pentestPayload(fileKey),
          submittedBy: null,
          reviewedBy: null,
        });

        const result = await service.getSubmission({
          organizationId: 'org_123',
          authContext,
          formType: 'penetration-test',
          submissionId: 'sub_pentest_3',
        });

        expect(getPresignedDownloadUrlMock).toHaveBeenCalledWith(fileKey);
        expect(result.submission.data).toMatchObject({
          pentestReport: {
            downloadUrl: 'https://example.com/fresh-signed-url',
          },
        });
      });
    });

    describe('exportCsv', () => {
      const exportSubmission = (fileKey: string) => ({
        id: 'sub_export_1',
        submittedAt: new Date('2026-01-01T00:00:00.000Z'),
        submittedBy: { name: 'Jane Employee', email: 'jane@example.com' },
        data: pentestPayload(fileKey),
      });

      it('does not presign a stored fileKey outside the organization', async () => {
        mockedDb.evidenceSubmission.findMany.mockResolvedValue([
          exportSubmission(
            'org_999/attachments/evidence-forms/penetration-test/evil.pdf',
          ),
        ]);

        const csv = await service.exportCsv({
          organizationId: 'org_123',
          formType: 'penetration-test',
          authContext,
        });

        expect(getPresignedDownloadUrlMock).not.toHaveBeenCalled();
        expect(csv).not.toContain('org_999');
        expect(csv).toContain('sub_export_1');
      });

      it("presigns a stored fileKey that belongs to the caller's organization", async () => {
        getPresignedDownloadUrlMock.mockResolvedValue(
          'https://example.com/fresh-signed-url',
        );
        const fileKey =
          'org_123/attachments/evidence-forms/penetration-test/report.pdf';
        mockedDb.evidenceSubmission.findMany.mockResolvedValue([
          exportSubmission(fileKey),
        ]);

        const csv = await service.exportCsv({
          organizationId: 'org_123',
          formType: 'penetration-test',
          authContext,
        });

        expect(getPresignedDownloadUrlMock).toHaveBeenCalledWith(fileKey);
        expect(csv).toContain('https://example.com/fresh-signed-url');
      });
    });
  });

  describe('reviewSubmission', () => {
    it('includes submittedBy and reviewedBy relations on review update', async () => {
      mockedDb.evidenceSubmission.findFirst.mockResolvedValue({
        id: 'sub_123',
        status: 'pending',
      });
      mockedDb.evidenceSubmission.update.mockResolvedValue({
        id: 'sub_123',
        formType: 'meeting',
        submittedBy: {
          id: 'usr_submitter',
          name: 'Submitter',
          email: 'submitter@example.com',
        },
        reviewedBy: {
          id: 'usr_reviewer',
          name: 'Reviewer',
          email: 'reviewer@example.com',
        },
      });

      const result = await service.reviewSubmission({
        organizationId: 'org_123',
        formType: 'meeting',
        submissionId: 'sub_123',
        payload: {
          action: 'approved',
        },
        authContext,
      });

      expect(mockedDb.evidenceSubmission.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sub_123' },
          include: {
            submittedBy: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
            reviewedBy: {
              select: {
                id: true,
                name: true,
                email: true,
              },
            },
          },
        }),
      );
      expect(result).toMatchObject({
        submittedBy: {
          id: 'usr_submitter',
          name: 'Submitter',
          email: 'submitter@example.com',
        },
        reviewedBy: {
          id: 'usr_reviewer',
          name: 'Reviewer',
          email: 'reviewer@example.com',
        },
        formType: 'meeting',
      });
    });
  });

  describe('exportCsv', () => {
    it('neutralizes spreadsheet formula prefixes in submitted free text (GH-097)', async () => {
      mockedDb.evidenceSubmission.findMany.mockResolvedValue([
        {
          id: 'sub_attack',
          submittedAt: new Date('2026-09-18T00:00:00.000Z'),
          submittedBy: { name: 'Mallory', email: 'mallory@example.com' },
          data: {
            submissionDate: '2026-09-18',
            incidentDate: '2026-09-18',
            complaintDetails: "=cmd|' /C calc'!A0",
            individualsInvolved: '+SUM(A1:A2)',
            evidence: '-10+20',
          },
        },
        {
          id: 'sub_newline',
          submittedAt: new Date('2026-09-18T00:30:00.000Z'),
          submittedBy: { name: 'Mallory', email: 'mallory@example.com' },
          data: {
            submissionDate: '2026-09-18',
            incidentDate: '2026-09-18',
            complaintDetails: '\n=HYPERLINK("https://evil.example","x")',
            individualsInvolved: 'Mallory',
            evidence: 'x',
          },
        },
        {
          id: 'sub_fullwidth',
          submittedAt: new Date('2026-09-18T00:45:00.000Z'),
          submittedBy: { name: 'Mallory', email: 'mallory@example.com' },
          data: {
            submissionDate: '2026-09-18',
            incidentDate: '2026-09-18',
            // Full-width formula prefixes (U+FF1D etc.): OWASP notes some
            // locales may treat these as formula starters.
            complaintDetails: '\uFF1DSUM(A1:A2)',
            individualsInvolved: '\uFF0B1+2',
            evidence: '\uFF0D10',
          },
        },
        {
          id: 'sub_benign',
          submittedAt: new Date('2026-09-18T01:00:00.000Z'),
          submittedBy: { name: 'Alice', email: 'alice@example.com' },
          data: {
            submissionDate: '2026-09-18',
            incidentDate: '2026-09-18',
            complaintDetails: '@channel please review',
            individualsInvolved: 'Bob and Carol',
            evidence: 'He said "hi"',
          },
        },
      ]);

      const csv = await service.exportCsv({
        organizationId: 'org_123',
        formType: 'whistleblower-report',
        authContext,
      });

      // The sub_newline row carries an embedded newline inside a quoted
      // cell, so a naive split on \n yields 6 pieces, not 5.
      const lines = csv.split('\n');
      expect(lines).toHaveLength(6);
      // Every formula-leading value is prefixed with a single quote so
      // Excel/Sheets render it as text instead of evaluating it.
      expect(lines[1]).toContain(`"'=cmd|' /C calc'!A0"`);
      expect(lines[1]).toContain('"\'+SUM(A1:A2)"');
      expect(lines[1]).toContain('"\'-10+20"');
      // A leading line feed must not smuggle a formula past the check:
      // the quote prefix lands before the \n so nothing evaluates it.
      expect(lines[2].endsWith(',"\'')).toBe(true);
      expect(lines[3]).toContain('=HYPERLINK(""https://evil.example"",""x"")');
      expect(lines[4]).toContain(`"'\uFF1DSUM(A1:A2)"`);
      expect(lines[4]).toContain(`"'\uFF0B1+2"`);
      expect(lines[4]).toContain(`"'\uFF0D10"`);
      expect(lines[5]).toContain(`"'@channel please review"`);
      // Benign values stay untouched; embedded-quote escaping is unchanged.
      expect(lines[5]).toContain('"Bob and Carol"');
      expect(lines[5]).toContain('He said ""hi""');
    });

    it('rejects export for reviewers without privileged evidence access', async () => {
      await expect(
        service.exportCsv({
          organizationId: 'org_123',
          formType: 'whistleblower-report',
          authContext: { ...authContext, userRoles: ['employee'] },
        }),
      ).rejects.toThrow();
      expect(mockedDb.evidenceSubmission.findMany).not.toHaveBeenCalled();
    });
  });
});
