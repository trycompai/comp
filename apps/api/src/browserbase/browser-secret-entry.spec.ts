import { UnexpectedPageOriginError } from './browser-expected-origin';
import { enterSecretField, splitFrameHops } from './browser-secret-entry';

type Stagehand = import('@browserbasehq/stagehand').Stagehand;

const VENDOR_ORIGIN = 'https://vendor.example.com';
const SECRET = 'pw-s3cret';
const FIELD = 'xpath=/html/body/form[1]/input[2]';

// A frame faked down to what the code reads: the frame tree Chrome reports over
// CDP, what script in the frame reports about itself, and the element fill.
const makeFrame = (input: {
  id: string;
  url: string;
  /** Chrome's origin for the frame; `about:` frames inherit their creator's. */
  securityOrigin?: string;
  sessionFails?: boolean;
}) => {
  const fill = jest.fn().mockResolvedValue(undefined);
  return {
    frameId: input.id,
    fill,
    locator: jest.fn(() => ({ fill })),
    session: {
      send: jest.fn(() =>
        input.sessionFails
          ? Promise.reject(new Error('target closed'))
          : Promise.resolve({
              frameTree: {
                frame: {
                  id: input.id,
                  url: input.url,
                  securityOrigin:
                    input.securityOrigin ?? new URL(input.url).origin,
                },
              },
            }),
      ),
    },
    // The frame reports no focus and no text-entry field about itself.
    evaluate: jest.fn(() =>
      Promise.resolve({
        href: input.url,
        origin: input.securityOrigin ?? new URL(input.url).origin,
        focused: false,
        field: false,
      }),
    ),
  };
};

type FakeFrame = ReturnType<typeof makeFrame>;

const makePage = (input: {
  child?: FakeFrame;
  /** The child frame cannot be resolved from its iframe element. */
  childFails?: boolean;
}) => {
  const main = makeFrame({ id: 'main', url: `${VENDOR_ORIGIN}/login` });
  const chain = {
    frameLocator: jest.fn(() => chain),
    resolveFrame: jest.fn(() =>
      input.childFails || !input.child
        ? Promise.reject(new Error('content frame not found'))
        : Promise.resolve(input.child),
    ),
  };
  return {
    main,
    url: () => `${VENDOR_ORIGIN}/login`,
    frames: () => (input.child ? [main, input.child] : [main]),
    mainFrame: () => main,
    frameLocator: jest.fn(() => chain),
  };
};

type FakePage = ReturnType<typeof makePage>;

const makeStagehand = (input: {
  page: FakePage;
  action?: { selector: string; method?: string; arguments?: string[] } | null;
}) => ({
  act: jest.fn().mockResolvedValue(undefined),
  observe: jest.fn(() =>
    Promise.resolve(
      input.action === null
        ? []
        : [
            {
              description: 'password field',
              method: 'fill',
              arguments: ['%password%'],
              selector: FIELD,
              ...input.action,
            },
          ],
    ),
  ),
  context: {
    pages: () => [input.page],
  },
});

const enter = (stagehand: ReturnType<typeof makeStagehand>) =>
  enterSecretField({
    stagehand: stagehand as unknown as Stagehand,
    expectedOrigin: VENDOR_ORIGIN,
    instruction: 'Enter %password% into the password field.',
    variables: { password: SECRET },
  });

const filledValues = (...frames: FakeFrame[]) =>
  frames.flatMap((frame) => frame.fill.mock.calls.map(([value]) => value));

describe('splitFrameHops', () => {
  it.each([
    ['/html/body/form[1]/input[2]', [], 'xpath=/html/body/form[1]/input[2]'],
    [
      '/html/body/iframe[1]/html/body/input[1]',
      ['xpath=/html/body/iframe[1]'],
      'xpath=/html/body/input[1]',
    ],
    [
      '/html/body/div[2]/iframe[1]/html/body/frame[2]/html/body/input',
      ['xpath=/html/body/div[2]/iframe[1]', 'xpath=/html/body/frame[2]'],
      'xpath=/html/body/input',
    ],
    [
      '/html/body/my-login//input[1]',
      [],
      'xpath=/html/body/my-login//input[1]',
    ],
  ])('splits %s at each frame step', (path, hops, selector) => {
    expect(splitFrameHops(`xpath=${path}`)).toEqual({ hops, selector });
  });

  it.each(['#password', 'iframe >> #password', 'xpath=/html/body/iframe[1]'])(
    'returns null for %s',
    (selector) => {
      expect(splitFrameHops(selector)).toBeNull();
    },
  );
});

describe('enterSecretField', () => {
  it('fills the chosen field of the page itself, with the variable names only sent to observe()', async () => {
    const page = makePage({});
    const stagehand = makeStagehand({ page });

    await enter(stagehand);

    expect(stagehand.observe).toHaveBeenCalledWith(
      'Enter %password% into the password field.',
      expect.objectContaining({ variables: { password: SECRET } }),
    );
    expect(page.main.locator).toHaveBeenCalledWith(FIELD);
    expect(filledValues(page.main)).toEqual([SECRET]);
    expect(stagehand.act).not.toHaveBeenCalled();
  });

  it('types no secret into an off-site frame that owns the chosen field, whatever the frame reports about itself', async () => {
    // The frame reports no field and no focus, so the frame read lets it pass;
    // the chosen field is still in it.
    const child = makeFrame({
      id: 'widget',
      url: 'https://widget.example.net/form',
    });
    const page = makePage({ child });
    const stagehand = makeStagehand({
      page,
      action: { selector: 'xpath=/html/body/iframe[1]/html/body/input[1]' },
    });

    const promise = enter(stagehand);
    await expect(promise).rejects.toBeInstanceOf(UnexpectedPageOriginError);
    await expect(promise).rejects.toMatchObject({
      frameUrl: 'https://widget.example.net/form',
    });
    expect(filledValues(page.main, child)).toEqual([]);
    expect(stagehand.act).not.toHaveBeenCalled();
  });

  it.each([
    ['a sandboxed frame (opaque origin)', `${VENDOR_ORIGIN}/embed`, 'null'],
    ['an http frame', 'http://vendor.example.com/embed', undefined],
  ])('types no secret into %s', async (_label, url, securityOrigin) => {
    const child = makeFrame({ id: 'child', url, securityOrigin });
    const page = makePage({ child });
    const stagehand = makeStagehand({
      page,
      action: { selector: 'xpath=/html/body/iframe[1]/html/body/input[1]' },
    });

    await expect(enter(stagehand)).rejects.toBeInstanceOf(
      UnexpectedPageOriginError,
    );
    expect(filledValues(page.main, child)).toEqual([]);
  });

  it.each([
    ['https://login.vendor.example.com/form', undefined],
    ['about:srcdoc', VENDOR_ORIGIN],
  ])(
    'fills a field in a frame on the connection host family (%s)',
    async (url, securityOrigin) => {
      const child = makeFrame({ id: 'child', url, securityOrigin });
      const page = makePage({ child });
      const stagehand = makeStagehand({
        page,
        action: {
          selector: 'xpath=/html/body/div[1]/iframe[1]/html/body/input[1]',
        },
      });

      await enter(stagehand);

      expect(page.frameLocator).toHaveBeenCalledWith(
        'xpath=/html/body/div[1]/iframe[1]',
      );
      expect(child.locator).toHaveBeenCalledWith('xpath=/html/body/input[1]');
      expect(filledValues(page.main, child)).toEqual([SECRET]);
    },
  );

  it.each([
    ['the frame cannot be resolved', { childFails: true }, undefined],
    ['Chrome cannot report the frame', {}, true],
  ])(
    'types no secret when %s',
    async (_label, pageInput: { childFails?: boolean }, sessionFails) => {
      const child = makeFrame({
        id: 'child',
        url: 'https://login.vendor.example.com/form',
        sessionFails,
      });
      const page = makePage({ child, ...pageInput });
      const stagehand = makeStagehand({
        page,
        action: { selector: 'xpath=/html/body/iframe[1]/html/body/input[1]' },
      });

      await expect(enter(stagehand)).rejects.toBeInstanceOf(
        UnexpectedPageOriginError,
      );
      expect(filledValues(page.main, child)).toEqual([]);
    },
  );

  it('types no secret for a selector that is not an XPath', async () => {
    const page = makePage({});
    const stagehand = makeStagehand({
      page,
      action: { selector: 'iframe >> #password' },
    });

    await expect(enter(stagehand)).rejects.toBeInstanceOf(
      UnexpectedPageOriginError,
    );
    expect(filledValues(page.main)).toEqual([]);
  });

  it.each([
    ['observe() finds no field', null],
    [
      'the chosen action does not enter text',
      { selector: FIELD, method: 'click' },
    ],
  ])('does nothing when %s', async (_label, action) => {
    const page = makePage({});
    const stagehand = makeStagehand({ page, action });

    await expect(enter(stagehand)).resolves.toBeUndefined();
    expect(filledValues(page.main)).toEqual([]);
    expect(stagehand.act).not.toHaveBeenCalled();
  });
});
