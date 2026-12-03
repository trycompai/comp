import type { mcp } from '@better-auth/mcp';

jest.mock('@better-auth/mcp', () => ({ mcp: jest.fn() }));
jest.mock('./mcp-oauth-provider-options', () => ({
  buildMcpOAuthProviderOptions: ({ env }: { env: NodeJS.ProcessEnv }) => ({
    resource: env.BASE_URL,
  }),
}));

import { buildMcpOAuthPlugins } from './mcp-oauth-plugin';

const env = {
  BASE_URL: 'http://comp.example.com:3333',
  NEXT_PUBLIC_APP_URL: 'http://app.example.com',
} as NodeJS.ProcessEnv;

describe('buildMcpOAuthPlugins', () => {
  it('returns the provider plugin when its options are accepted', () => {
    const plugin = { id: 'mcp' };
    const createPlugin = jest.fn(() => plugin) as unknown as typeof mcp;
    const warn = jest.fn();

    const plugins = buildMcpOAuthPlugins({ env, createPlugin, warn });

    expect(plugins).toEqual([plugin]);
    expect(createPlugin).toHaveBeenCalledWith(
      expect.objectContaining({ resource: 'http://comp.example.com:3333' }),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns no plugin and warns when the provider refuses the resource', () => {
    const createPlugin = jest.fn(() => {
      throw new TypeError(
        'MCP resource URL must use HTTPS, except for localhost or loopback IP development URLs',
      );
    }) as unknown as typeof mcp;
    const warn = jest.fn();

    const plugins = buildMcpOAuthPlugins({ env, createPlugin, warn });

    expect(plugins).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Hosted-MCP OAuth is off: MCP resource URL must use HTTPS',
      ),
    );
  });
});
