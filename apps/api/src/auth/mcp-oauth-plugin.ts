import { mcp } from '@better-auth/mcp';
import { buildMcpOAuthProviderOptions } from './mcp-oauth-provider-options';

type McpPlugin = ReturnType<typeof mcp>;

/**
 * The hosted-MCP OAuth provider, or no plugin when its configuration is refused.
 *
 * @better-auth/mcp 1.7 refuses a resource URL that is plain http on a host other
 * than localhost or a loopback IP, and throws while the auth server is built.
 * The resource defaults to BASE_URL, so a self-hosted install served over plain
 * http on another host would no longer start. Such an install keeps running
 * without hosted-MCP OAuth (1.6 ran it there) and logs why; set an https
 * MCP_RESOURCE_URL or BASE_URL to turn it on.
 */
export function buildMcpOAuthPlugins({
  env = process.env,
  createPlugin = mcp,
  warn = console.warn,
}: {
  env?: NodeJS.ProcessEnv;
  createPlugin?: typeof mcp;
  warn?: (message: string) => void;
} = {}): McpPlugin[] {
  try {
    return [createPlugin(buildMcpOAuthProviderOptions({ env }))];
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warn(
      `[Auth] Hosted-MCP OAuth is off: ${reason}. Set MCP_RESOURCE_URL or BASE_URL to an https URL to turn it on.`,
    );
    return [];
  }
}
