jest.mock('@db', () => ({
  db: { integrationConnection: { findFirst: jest.fn() } },
  Prisma: {},
}));
jest.mock('@trigger.dev/sdk', () => ({
  ...jest.requireActual('@trigger.dev/sdk'),
  runs: { retrieve: jest.fn() },
  tasks: { trigger: jest.fn() },
}));

import { db } from '@db';
import { NotFoundError, runs, tasks } from '@trigger.dev/sdk';
import {
  CloudSecurityService,
  RunNotFoundError,
} from './cloud-security.service';

type Ctor = ConstructorParameters<typeof CloudSecurityService>;

const ORG_ID = 'org_b';
const CONNECTION_ID = 'icn_b';

const findFirst = (
  db as unknown as { integrationConnection: { findFirst: jest.Mock } }
).integrationConnection.findFirst;
const retrieve = runs.retrieve as unknown as jest.Mock;
const trigger = tasks.trigger as unknown as jest.Mock;

const ownScanRun = {
  taskIdentifier: 'run-cloud-security-scan',
  tags: [`org:${ORG_ID}`],
  payload: { connectionId: CONNECTION_ID, organizationId: ORG_ID },
  isCompleted: true,
  isSuccess: true,
  output: { success: true, findingsCount: 3 },
};

describe('CloudSecurityService.getRunStatus', () => {
  const service = new CloudSecurityService(
    ...(Array.from({ length: 12 }, () => ({})) as unknown as Ctor),
  );

  beforeEach(() => {
    jest.clearAllMocks();
    findFirst.mockResolvedValue({ id: CONNECTION_ID });
  });

  it('tags a triggered scan with the org so its status can be read back', async () => {
    trigger.mockResolvedValue({ id: 'run_new' });

    await service.triggerScan(CONNECTION_ID, ORG_ID);

    expect(trigger).toHaveBeenCalledWith(
      'run-cloud-security-scan',
      expect.objectContaining({
        connectionId: CONNECTION_ID,
        organizationId: ORG_ID,
      }),
      { tags: [`org:${ORG_ID}`] },
    );
  });

  it("returns the output of the caller's own cloud scan run", async () => {
    retrieve.mockResolvedValue(ownScanRun);

    await expect(
      service.getRunStatus('run_own', CONNECTION_ID, ORG_ID),
    ).resolves.toEqual({
      completed: true,
      success: true,
      output: ownScanRun.output,
    });
  });

  it.each([
    [
      'another org',
      {
        tags: ['org:org_a'],
        payload: { connectionId: 'icn_a', organizationId: 'org_a' },
      },
    ],
    [
      'another task in the same org',
      {
        taskIdentifier: 'export-organization-evidence',
        output: { downloadUrl: 'https://s3/evidence.zip' },
      },
    ],
    [
      'the questionnaire parser in the same org',
      {
        taskIdentifier: 'internal-parse-questionnaire',
        output: { questions: ['q1'] },
      },
    ],
    [
      'another connection in the same org',
      { payload: { connectionId: 'icn_other', organizationId: ORG_ID } },
    ],
    ['a run without the org tag', { tags: [] }],
  ])('rejects a run from %s without leaking output', async (_, override) => {
    retrieve.mockResolvedValue({ ...ownScanRun, ...override });

    await expect(
      service.getRunStatus('run_victim', CONNECTION_ID, ORG_ID),
    ).rejects.toBeInstanceOf(RunNotFoundError);
  });

  it('reports an unknown run id as not found, like a foreign one', async () => {
    retrieve.mockRejectedValue(
      new NotFoundError(404, undefined, 'Not found', undefined),
    );

    await expect(
      service.getRunStatus('run_missing', CONNECTION_ID, ORG_ID),
    ).rejects.toBeInstanceOf(RunNotFoundError);
  });
});
