import { BadRequestException, NotFoundException } from '@nestjs/common';

jest.mock('@/app/s3', () => ({
  s3Client: { send: jest.fn().mockResolvedValue({}) },
  getSignedUrl: jest.fn().mockResolvedValue('https://signed.example/file'),
}));

type Row = {
  id: string;
  organizationId: string;
  entityType: string;
  entityId: string;
  url: string;
  name: string;
  type: string;
};

const rows: Row[] = [];

const matches = (row: Row, where: Record<string, unknown>) =>
  Object.entries(where).every(
    ([key, value]) => row[key as keyof Row] === value,
  );

jest.mock('@db', () => ({
  db: {
    attachment: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(rows.find((row) => matches(row, where)) ?? null),
      ),
      delete: jest.fn().mockResolvedValue({}),
    },
  },
  AttachmentType: { document: 'document', other: 'other' },
  AttachmentEntityType: { task: 'task', task_item: 'task_item' },
}));

import { db } from '@db';
import { s3Client as maybeS3Client } from '@/app/s3';
import { AttachmentsService } from './attachments.service';

const s3Send = () => maybeS3Client?.send;
const ORG = 'org_1';
const TASK = 'tsk_1';
const row = (id: string, entityType: string, entityId: string): Row => ({
  id,
  organizationId: ORG,
  entityType,
  entityId,
  url: `${ORG}/attachments/${entityType}/${entityId}/${id}`,
  name: `${id}.pdf`,
  type: 'document',
});

const foreignIds = ['att_comment', 'att_bgc', 'att_onboard', 'att_other_task'];

describe('AttachmentsService entity scope', () => {
  let service: AttachmentsService;
  const taskScope = { entityType: 'task' as const, entityId: TASK };

  beforeEach(() => {
    jest.clearAllMocks();
    rows.length = 0;
    rows.push(
      row('att_task', 'task', TASK),
      row('att_comment', 'comment', 'cmt_1'),
      row('att_bgc', 'background_check', 'mem_1'),
      row('att_onboard', 'employment_onboard', 'mem_1'),
      row('att_other_task', 'task', 'tsk_2'),
      row('att_item', 'task_item', 'vnd_1'),
    );
    service = new AttachmentsService({} as never);
  });

  it.each(foreignIds)(
    'task delete refuses %s and leaves S3 and the row untouched',
    async (id) => {
      await expect(
        service.deleteAttachment(ORG, id, taskScope),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(s3Send()).not.toHaveBeenCalled();
      expect(db.attachment.delete).not.toHaveBeenCalled();
      expect(await service.getAttachmentById(ORG, id, taskScope)).toBeNull();
    },
  );

  it.each(foreignIds)('task download returns not-found for %s', async (id) => {
    await expect(
      service.getAttachmentDownloadUrl(ORG, id, taskScope),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('task delete removes the task’s own attachment', async () => {
    await service.deleteAttachment(ORG, 'att_task', taskScope);
    expect(s3Send()).toHaveBeenCalledTimes(1);
    expect(db.attachment.delete).toHaveBeenCalledTimes(1);
  });

  it.each([...foreignIds, 'att_task'])(
    'task_item delete refuses %s',
    async (id) => {
      await expect(
        service.deleteAttachment(ORG, id, { entityType: 'task_item' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(s3Send()).not.toHaveBeenCalled();
      expect(db.attachment.delete).not.toHaveBeenCalled();
    },
  );

  it('task_item delete removes a task_item attachment', async () => {
    await service.deleteAttachment(ORG, 'att_item', {
      entityType: 'task_item',
    });
    expect(db.attachment.delete).toHaveBeenCalledTimes(1);
  });

  it('unscoped callers keep the org-wide behaviour', async () => {
    await service.deleteAttachment(ORG, 'att_comment');
    expect(db.attachment.delete).toHaveBeenCalledTimes(1);
  });
});
