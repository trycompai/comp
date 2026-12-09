import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { access } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';

const packageDirectory = fileURLToPath(new URL('../', import.meta.url));
const headers = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
};

function startServer(params: { upstreamPort: number; processes: ChildProcess[] }): Promise<number> {
  const child = spawn('node', [
    'bin/mcp-server.js', 'serve', '--host', '127.0.0.1', '--port', '0',
    '--apikey', 'comp-test-static-key', '--server-url', `http://127.0.0.1:${params.upstreamPort}`,
    '--log-level', 'info',
  ], { cwd: packageDirectory, stdio: ['ignore', 'pipe', 'pipe'] });
  params.processes.push(child);
  return new Promise((resolve, reject) => {
    let logs = '';
    const timer = setTimeout(() => reject(new Error(`MCP server did not start: ${logs}`)), 10000);
    const handleData = (chunk: Buffer) => {
      logs += chunk.toString();
      const match = /host=[^\s]+:(\d+)/.exec(logs);
      if (!match?.[1]) return;
      clearTimeout(timer);
      resolve(Number(match[1]));
    };
    child.stdout?.on('data', handleData);
    child.stderr?.on('data', handleData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`MCP server exited (${code}): ${logs}`));
    });
  });
}

async function callTool(params: { port: number; args: Record<string, unknown> }): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${params.port}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'remove-policy-control', arguments: { request: params.args } },
    }),
  });
  expect(response.status).toBe(200);
  return response.text();
}

describe('serve refuses dot-segment path parameters', () => {
  const processes: ChildProcess[] = [];
  const received: string[] = [];
  let upstream: Server | undefined;
  let port: number;

  beforeAll(async () => {
    await access(`${packageDirectory}bin/mcp-server.js`);
    upstream = createServer((incoming, response) => {
      received.push(`${incoming.method} ${incoming.url}`);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
    await new Promise<void>((resolve) => upstream?.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Missing dummy API port');
    port = await startServer({ upstreamPort: address.port, processes });
  });

  afterAll(async () => {
    for (const child of processes) child.kill('SIGTERM');
    upstream?.closeAllConnections();
    await new Promise<void>((resolve) => (upstream ? upstream.close(() => resolve()) : resolve()));
  });

  test('returns a tool error and sends no upstream request for id ".."', async () => {
    const body = await callTool({ port, args: { id: '..', controlId: 'ctl_1' } });
    expect(body).toContain('"isError":true');
    expect(body).toContain('dot-segment');
    expect(received).toEqual([]);
  });

  test('still sends a normal request to the templated route', async () => {
    await callTool({ port, args: { id: 'pol_1', controlId: 'ctl_1' } });
    expect(received).toEqual(['DELETE /v1/policies/pol_1/controls/ctl_1']);
  });
});
