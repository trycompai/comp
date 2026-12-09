import type { Member, User } from '@db';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EmployeeDetails } from './EmployeeDetails';

const { mockPatch } = vi.hoisted(() => ({ mockPatch: vi.fn() }));

vi.mock('@/hooks/use-api', () => ({
  useApi: () => ({
    organizationId: 'org_1',
    patch: mockPatch,
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  }),
}));

// DepartmentSelect pulls the runtime `Departments` enum from @db; its behaviour
// is irrelevant to email editing.
vi.mock('@/components/DepartmentSelect', () => ({
  DepartmentSelect: () => null,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const employee = {
  id: 'mem_1',
  userId: 'usr_1',
  organizationId: 'org_1',
  role: 'employee',
  createdAt: new Date(),
  department: 'engineering',
  jobTitle: 'Engineer',
  isActive: true,
  onboardDate: null,
  offboardDate: null,
  user: {
    id: 'usr_1',
    name: 'Manoj Madhavan',
    email: 'manoj.madhavan@plurilock.com',
  },
} as unknown as Member & { user: User };

describe('EmployeeDetails email editing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPatch.mockResolvedValue({ data: {}, status: 200 });
  });

  it('lets an admin change the login email and PATCHes it to the people endpoint', async () => {
    const user = userEvent.setup();
    render(<EmployeeDetails employee={employee} canEdit />);

    const emailInput = screen.getByLabelText('Email');
    // Regression: the field used to be hardcoded disabled+readOnly.
    expect(emailInput).not.toBeDisabled();

    await user.clear(emailInput);
    await user.type(emailInput, 'mmadhavan@aurorait.com');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/v1/people/mem_1', {
        email: 'mmadhavan@aurorait.com',
      });
    });
  });

  it('disables the email field for read-only users', () => {
    render(<EmployeeDetails employee={employee} canEdit={false} />);
    expect(screen.getByLabelText('Email')).toBeDisabled();
  });

  it('blocks save and does not PATCH when the email is cleared', async () => {
    const user = userEvent.setup();
    render(<EmployeeDetails employee={employee} canEdit />);

    const emailInput = screen.getByLabelText('Email');
    await user.clear(emailInput);
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(toast.error).toHaveBeenCalledWith('Email is required');
    expect(mockPatch).not.toHaveBeenCalled();
  });
});

describe('EmployeeDetails name editing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPatch.mockResolvedValue({ data: {}, status: 200 });
  });

  it('disables only the name field with the reason when the API refuses renames', () => {
    render(
      <EmployeeDetails
        employee={employee}
        canEdit
        nameChange={{
          canRename: false,
          renameBlockedReason: "This person's name is shared with other organizations.",
        }}
      />,
    );

    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(
      screen.getByText("This person's name is shared with other organizations."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).not.toBeDisabled();
    expect(screen.getByLabelText('Job Title')).not.toBeDisabled();
  });

  it('keeps the name editable when the API allows a rename', async () => {
    const user = userEvent.setup();
    render(
      <EmployeeDetails
        employee={employee}
        canEdit
        nameChange={{ canRename: true, renameBlockedReason: null }}
      />,
    );

    const nameInput = screen.getByLabelText('Name');
    expect(nameInput).not.toBeDisabled();
    await user.clear(nameInput);
    await user.type(nameInput, 'Manoj M');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/v1/people/mem_1', { name: 'Manoj M' });
    });
  });

  it('shows no rename hint to read-only users', () => {
    render(
      <EmployeeDetails
        employee={employee}
        canEdit={false}
        nameChange={{ canRename: false, renameBlockedReason: 'blocked' }}
      />,
    );

    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(screen.queryByText('blocked')).not.toBeInTheDocument();
  });
});
