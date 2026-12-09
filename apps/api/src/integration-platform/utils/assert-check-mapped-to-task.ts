import { BadRequestException } from '@nestjs/common';

/**
 * A task may only be driven by the checks its template is mapped to — the
 * same rule the scheduler and the task check listing apply. Without it, a
 * caller with `integration:update` could pair any task with any check and
 * change the task's status.
 */
export function assertCheckMappedToTask({
  check,
  task,
}: {
  check: { id: string; taskMapping?: string | null };
  task: { taskTemplateId: string | null };
}): void {
  if (!task.taskTemplateId || check.taskMapping !== task.taskTemplateId) {
    throw new BadRequestException(
      `Check "${check.id}" is not mapped to this task`,
    );
  }
}
