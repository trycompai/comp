import type { Prisma } from '@db';

/**
 * Tasks on framework and requirement reads: summary fields and linked control
 * ids only, so framework:read never returns full task rows.
 */
export const frameworkTaskSummarySelect = (frameworkInstanceId: string) =>
  ({
    id: true,
    title: true,
    status: true,
    frameworkControlLinks: {
      where: { frameworkInstanceId },
      select: { control: { select: { id: true, name: true } } },
    },
  }) satisfies Prisma.TaskSelect;
