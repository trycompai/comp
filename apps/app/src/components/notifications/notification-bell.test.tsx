import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, inboxProps } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  inboxProps: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_NOVU_APPLICATION_IDENTIFIER: 'novu-app' },
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/org_1/overview' }));
vi.mock('@/lib/api-client', () => ({ apiClient: { get: mockGet } }));
vi.mock('@trycompai/design-system/icons', () => ({
  Notification: () => <span />,
  Settings: () => <span />,
}));
vi.mock('@novu/nextjs', () => ({
  Inbox: (props: Record<string, unknown>) => {
    inboxProps.push(props);
    return <div data-testid="novu-inbox" />;
  },
}));

import { SWRConfig } from 'swr';
import { NotificationBell } from './notification-bell';

const renderBell = () =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NotificationBell />
    </SWRConfig>,
  );

describe('NotificationBell', () => {
  beforeEach(() => {
    mockGet.mockReset();
    inboxProps.length = 0;
  });

  it('opens the inbox with the server-issued subscriber id and hash', async () => {
    mockGet.mockResolvedValue({
      data: { subscriberId: 'usr_1-org_1', subscriberHash: 'abc123' },
      status: 200,
    });

    renderBell();

    await screen.findByTestId('novu-inbox');
    expect(mockGet).toHaveBeenCalledWith('/v1/notifications/subscriber', 'org_1');
    expect(inboxProps.at(-1)).toMatchObject({
      applicationIdentifier: 'novu-app',
      subscriber: 'usr_1-org_1',
      subscriberHash: 'abc123',
    });
  });

  it('does not open the inbox without a server-issued hash', async () => {
    mockGet.mockResolvedValue({
      data: { subscriberId: 'usr_1-org_1', subscriberHash: null },
      status: 200,
    });

    renderBell();

    await vi.waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.queryByTestId('novu-inbox')).toBeNull();
    expect(inboxProps).toHaveLength(0);
  });

  it('does not open the inbox when the subscriber request fails', async () => {
    mockGet.mockResolvedValue({ error: 'Forbidden', status: 403 });

    renderBell();

    await vi.waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(inboxProps).toHaveLength(0);
  });
});
