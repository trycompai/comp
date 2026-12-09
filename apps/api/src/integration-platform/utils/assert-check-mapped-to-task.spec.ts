import { BadRequestException } from '@nestjs/common';
import { assertCheckMappedToTask } from './assert-check-mapped-to-task';

describe('assertCheckMappedToTask', () => {
  it('passes when the check maps to the task template', () => {
    expect(() =>
      assertCheckMappedToTask({
        check: { id: 'c1', taskMapping: 'tpl_a' },
        task: { taskTemplateId: 'tpl_a' },
      }),
    ).not.toThrow();
  });

  it('rejects a check mapped to another template', () => {
    expect(() =>
      assertCheckMappedToTask({
        check: { id: 'c1', taskMapping: 'tpl_b' },
        task: { taskTemplateId: 'tpl_a' },
      }),
    ).toThrow(BadRequestException);
  });

  it('rejects a task without a template, even for an unmapped check', () => {
    expect(() =>
      assertCheckMappedToTask({
        check: { id: 'c1', taskMapping: undefined },
        task: { taskTemplateId: null },
      }),
    ).toThrow(BadRequestException);
  });
});
