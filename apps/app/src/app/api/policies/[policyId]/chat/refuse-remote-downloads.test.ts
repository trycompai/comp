import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertToModelMessages, streamText, type UIMessage } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refuseRemoteDownloads } from './refuse-remote-downloads';

function fileMessage(url: string): UIMessage[] {
  return [
    {
      id: 'msg_1',
      role: 'user',
      parts: [
        { type: 'text', text: 'Summarize this file' },
        { type: 'file', mediaType: 'text/plain', url },
      ],
    },
  ];
}

function mockModel() {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 't1' },
          { type: 'text-delta', id: 't1', delta: 'ok' },
          { type: 'text-end', id: 't1' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        ],
      }),
    }),
  });
}

async function run(messages: UIMessage[]) {
  const model = mockModel();
  const errors: unknown[] = [];
  const result = streamText({
    model,
    messages: await convertToModelMessages(messages),
    experimental_download: refuseRemoteDownloads,
    onError: ({ error }) => {
      errors.push(error);
    },
  });
  await result.consumeStream();
  return { model, errors };
}

describe('refuseRemoteDownloads', () => {
  const fetchSpy = vi.fn(async () => new Response('internal'));

  beforeEach(() => {
    fetchSpy.mockClear();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['http://169.254.169.254/latest/meta-data/', 'https://internal.example.com:8080/admin'])(
    'sends no request for a file part pointing at %s',
    async (url) => {
      const { model, errors } = await run(fileMessage(url));

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(model.doStreamCalls).toHaveLength(0);
      expect(errors).toHaveLength(1);
    },
  );

  it('still passes inline data: file parts to the model', async () => {
    const { model, errors } = await run(fileMessage(`data:text/plain;base64,${btoa('hello')}`));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(errors).toHaveLength(0);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('is passed to streamText by the policy chat route', () => {
    const source = readFileSync(join(__dirname, 'route.ts'), 'utf8');
    expect(source).toContain('experimental_download: refuseRemoteDownloads');
  });
});
