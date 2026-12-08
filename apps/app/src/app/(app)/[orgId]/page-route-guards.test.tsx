import { beforeEach, describe, expect, it, vi } from 'vitest';

// An RSC request can skip every layout, so these pages must check the caller's
// membership themselves before reading anything keyed by the URL orgId.

const { mockRequireRoutePermission, dbCalls, mockServerApiGet } = vi.hoisted(() => ({
  mockRequireRoutePermission: vi.fn(),
  dbCalls: vi.fn(),
  mockServerApiGet: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/permissions.server', () => ({
  requireRoutePermission: (...args: unknown[]) => mockRequireRoutePermission(...args),
  resolveUserPermissions: vi.fn(),
}));

// Any model method call counts as a read.
vi.mock('@db/server', () => ({
  db: new Proxy(
    {},
    {
      get: (_, model) =>
        new Proxy(
          {},
          {
            get:
              (__, method) =>
              (...args: unknown[]) =>
                dbCalls(`${String(model)}.${String(method)}`, ...args),
          },
        ),
    },
  ),
}));

vi.mock('@/utils/auth', () => ({
  auth: {
    api: {
      getSession: async () => ({
        user: { id: 'usr_attacker' },
        session: { activeOrganizationId: 'org_victim' },
      }),
    },
  },
}));
vi.mock('@/lib/get-session', () => ({
  getServersideSession: async () => ({
    session: { activeOrganizationId: 'org_victim' },
  }),
}));

vi.mock('@/lib/server-api-client', () => ({
  serverApi: { get: (...args: unknown[]) => mockServerApiGet(...args) },
}));
vi.mock('@/lib/api-server', () => ({
  serverApi: { get: (...args: unknown[]) => mockServerApiGet(...args) },
}));
vi.mock('@/lib/fleet', () => ({ getFleetInstance: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

// The rendered client trees are irrelevant here and pull in client-only env.
vi.mock('./people/[employeeId]/components/Employee', () => ({ Employee: () => null }));
vi.mock('./people/[employeeId]/components/EmployeeBackgroundCheck', () => ({
  EmployeeBackgroundCheck: () => null,
}));
vi.mock('./settings/portal/portal-settings', () => ({ PortalSettings: () => null }));
vi.mock('./vendors/backup-overview/components/charts/vendor-overview', () => ({
  VendorOverview: () => null,
}));
vi.mock('@/app/(app)/[orgId]/vendors/backup-overview/components/charts/vendor-overview', () => ({
  VendorOverview: () => null,
}));
vi.mock('./tasks/[taskId]/automation/[automationId]/automation-layout-wrapper', () => ({
  AutomationLayoutWrapper: () => null,
}));
vi.mock('./tasks/[taskId]/automation/[automationId]/components/AutomationPageClient', () => ({
  AutomationPageClient: () => null,
}));
vi.mock('./tasks/[taskId]/automation/[automationId]/lib/chat-context', () => ({
  ChatProvider: () => null,
}));
vi.mock('./tasks/[taskId]/automation/[automationId]/actions/task-automation-actions', () => ({
  loadChatHistory: vi.fn(),
}));
vi.mock('./tasks/[taskId]/automation/[automationId]/actions/automation-chat-history', () => ({
  deduplicateChatHistory: vi.fn(),
}));

import EmployeeBackgroundCheckPage from './people/[employeeId]/background-check/page';
import EmployeeDetailsPage from './people/[employeeId]/page';
import PeoplePage from './people/page';
import SettingsPage from './settings/page';
import PortalSettingsPage from './settings/portal/page';
import AutomationPage from './tasks/[taskId]/automation/[automationId]/page';
import VendorBackupOverviewPage from './vendors/backup-overview/page';

type OrgPage = (props: {
  params: Promise<{
    orgId: string;
    employeeId: string;
    taskId: string;
    automationId: string;
  }>;
}) => Promise<unknown>;

const pages: Array<{ name: string; segment: string; Page: OrgPage }> = [
  { name: 'people', segment: 'people', Page: PeoplePage },
  { name: 'employee details', segment: 'people', Page: EmployeeDetailsPage },
  { name: 'employee background check', segment: 'people', Page: EmployeeBackgroundCheckPage },
  { name: 'task automation', segment: 'tasks', Page: AutomationPage },
  { name: 'settings', segment: 'settings', Page: SettingsPage },
  { name: 'portal settings', segment: 'settings', Page: PortalSettingsPage },
  { name: 'vendor backup overview', segment: 'vendors', Page: VendorBackupOverviewPage },
];

const params = () =>
  Promise.resolve({
    orgId: 'org_victim',
    employeeId: 'mem_victim',
    taskId: 'tsk_victim',
    automationId: 'new',
  });

describe('[orgId] page route guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // requireRoutePermission redirects (throws) for a caller who is not an
    // active member of the URL org or lacks the route permission.
    mockRequireRoutePermission.mockRejectedValue(new Error('NEXT_REDIRECT'));
  });

  it.each(pages)(
    '$name redirects a refused caller before it reads any org data',
    async ({ segment, Page }) => {
      await expect(Page({ params: params() })).rejects.toThrow('NEXT_REDIRECT');

      expect(mockRequireRoutePermission).toHaveBeenCalledWith(segment, 'org_victim');
      expect(dbCalls).not.toHaveBeenCalled();
      expect(mockServerApiGet).not.toHaveBeenCalled();
    },
  );
});
