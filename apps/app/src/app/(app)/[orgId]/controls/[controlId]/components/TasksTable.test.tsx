import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/components/status-indicator', () => ({
  StatusIndicator: ({ status }: { status: string }) => <span>{status}</span>,
}));

import { TasksTable } from './TasksTable';

describe('TasksTable with task summaries', () => {
  const tasks = [
    { id: 'tsk_1', title: 'Rotate keys', status: 'todo' as const },
    {
      id: 'tsk_2',
      title: 'Review access',
      status: 'done' as const,
      description: 'Quarterly review',
    },
  ];

  it('renders tasks that have no description', () => {
    render(<TasksTable tasks={tasks} orgId="org_1" />);
    expect(screen.getByText('Rotate keys')).toBeInTheDocument();
    expect(screen.getByText('Quarterly review')).toBeInTheDocument();
  });

  it('searches without crashing on a missing description', () => {
    render(<TasksTable tasks={tasks} orgId="org_1" />);
    fireEvent.change(screen.getByPlaceholderText('Search tasks...'), {
      target: { value: 'quarterly' },
    });
    expect(screen.queryByText('Rotate keys')).not.toBeInTheDocument();
    expect(screen.getByText('Review access')).toBeInTheDocument();
  });
});
