import {
  Controller,
  Get,
  type INestApplication,
  Logger,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { InternalTokenGuard } from './internal-token.guard';

const TOKEN = 'configured-token';

type HeaderValue = string | string[] | undefined;

function contextWithHeader(value?: HeaderValue): ExecutionContextHost {
  return new ExecutionContextHost([{ headers: { 'x-internal-token': value } }]);
}

function setEnv({ name, value }: { name: string; value: string | undefined }) {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

@Controller('internal-token-guard-test')
@UseGuards(InternalTokenGuard)
class GuardedController {
  @Get()
  read() {
    return { ok: true };
  }
}

describe('InternalTokenGuard', () => {
  const originalToken = process.env.INTERNAL_API_TOKEN;
  const originalNodeEnv = process.env.NODE_ENV;
  let guard: InternalTokenGuard;

  beforeEach(() => {
    guard = new InternalTokenGuard();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    setEnv({ name: 'INTERNAL_API_TOKEN', value: originalToken });
    setEnv({ name: 'NODE_ENV', value: originalNodeEnv });
  });

  describe.each([
    { label: 'unset', nodeEnv: undefined },
    { label: 'development', nodeEnv: 'development' },
    { label: 'production', nodeEnv: 'production' },
  ])('when NODE_ENV is $label', ({ nodeEnv }) => {
    beforeEach(() => {
      setEnv({ name: 'NODE_ENV', value: nodeEnv });
    });

    describe.each([
      { label: 'unset', configured: undefined },
      { label: 'empty', configured: '' },
      { label: 'whitespace', configured: ' \t ' },
    ])('and INTERNAL_API_TOKEN is $label', ({ configured }) => {
      beforeEach(() => {
        setEnv({ name: 'INTERNAL_API_TOKEN', value: configured });
      });

      it('refuses a request without the header', () => {
        expect(() => guard.canActivate(contextWithHeader())).toThrow(
          UnauthorizedException,
        );
      });

      it('refuses a request with any header value', () => {
        expect(() => guard.canActivate(contextWithHeader('any-value'))).toThrow(
          UnauthorizedException,
        );
      });

      it('refuses a header equal to the configured value', () => {
        expect(() => guard.canActivate(contextWithHeader(configured))).toThrow(
          UnauthorizedException,
        );
      });
    });

    describe('and INTERNAL_API_TOKEN is set', () => {
      beforeEach(() => {
        setEnv({ name: 'INTERNAL_API_TOKEN', value: TOKEN });
      });

      it('allows the correct token', () => {
        expect(guard.canActivate(contextWithHeader(TOKEN))).toBe(true);
      });

      it('uses the first value of an array header', () => {
        expect(guard.canActivate(contextWithHeader([TOKEN, 'other']))).toBe(
          true,
        );
        expect(() =>
          guard.canActivate(contextWithHeader(['other', TOKEN])),
        ).toThrow(UnauthorizedException);
      });

      it.each([
        { label: 'no header', header: undefined },
        { label: 'an empty header', header: '' },
        { label: 'an empty array header', header: [] },
        {
          label: 'a wrong token of the same length',
          header: 'configured-tokex',
        },
        { label: 'a shorter wrong token', header: 'configured' },
        { label: 'a longer wrong token', header: `${TOKEN}-more` },
        {
          label: 'a token with the same length but more bytes',
          header: 'configured-tokeñ',
        },
      ])('refuses $label', ({ header }) => {
        expect(() => guard.canActivate(contextWithHeader(header))).toThrow(
          UnauthorizedException,
        );
      });
    });
  });

  it('returns 401 over HTTP until the token is configured and sent', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [GuardedController],
    }).compile();
    const app = moduleRef.createNestApplication<INestApplication<Server>>();
    await app.init();

    try {
      const path = '/internal-token-guard-test';
      setEnv({ name: 'NODE_ENV', value: undefined });
      setEnv({ name: 'INTERNAL_API_TOKEN', value: undefined });
      await request(app.getHttpServer()).get(path).expect(401);

      setEnv({ name: 'INTERNAL_API_TOKEN', value: TOKEN });
      await request(app.getHttpServer()).get(path).expect(401);
      await request(app.getHttpServer())
        .get(path)
        .set('x-internal-token', TOKEN)
        .expect(200, { ok: true });
    } finally {
      await app.close();
    }
  });
});
