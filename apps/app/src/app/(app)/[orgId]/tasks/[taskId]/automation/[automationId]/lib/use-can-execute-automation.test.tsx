import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let granted: Record<string, string[]> = {};
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({
    hasPermission: (resource: string, action: string) =>
      (granted[resource] ?? []).includes(action),
  }),
}));

import { useCanExecuteAutomation } from './use-can-execute-automation';

const canExecute = () => renderHook(() => useCanExecuteAutomation()).result.current;

beforeEach(() => {
  granted = {};
});

describe('useCanExecuteAutomation', () => {
  it('allows an admin with task:update and secret:read', () => {
    granted = { task: ['read', 'update'], secret: ['read'] };
    expect(canExecute()).toBe(true);
  });

  it('refuses a member with task:update but no secret:read', () => {
    granted = { task: ['read', 'update'] };
    expect(canExecute()).toBe(false);
  });

  it('refuses a member with secret:read but no task:update', () => {
    granted = { task: ['read'], secret: ['read'] };
    expect(canExecute()).toBe(false);
  });
});
