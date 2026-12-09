import { Prisma } from '@db';

/** Assignee display fields only: no Member HR columns, no User account state. */
export const ASSIGNEE_DISPLAY_SELECT = {
  id: true,
  user: { select: { id: true, name: true, email: true, image: true } },
} satisfies Prisma.MemberSelect;
