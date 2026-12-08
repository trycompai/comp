import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertToModelMessages, streamText, type UIMessage } from 'ai';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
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
              inputTokens: {
                total: 1,
                noCache: 1,
                cacheRead: undefined,
                cacheWrite: undefined,
              },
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
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('internal'));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'https://internal-billing.example.com:8080/admin/reset?all=1',
  ])('sends no request for a file part pointing at %s', async (url) => {
    const { model, errors } = await run(fileMessage(url));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(model.doStreamCalls).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('still passes inline data: file parts to the model', async () => {
    const { model, errors } = await run(
      fileMessage(`data:text/plain;base64,${btoa('hello')}`),
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(errors).toHaveLength(0);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  // Both chat endpoints build model messages from the request body.
  it.each([
    'assistant-chat.controller.ts',
    '../policies/policies.controller.ts',
  ])('%s passes it to streamText', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    expect(source).toContain('experimental_download: refuseRemoteDownloads');
  });
});
