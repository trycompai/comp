import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';

type RequestWithHeaders = {
  headers: Record<string, string | string[] | undefined>;
};

function tokensMatch({
  token,
  expectedToken,
}: {
  token: string;
  expectedToken: string;
}): boolean {
  const provided = Buffer.from(token);
  const expected = Buffer.from(expectedToken);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

@Injectable()
export class InternalTokenGuard implements CanActivate {
  private readonly logger = new Logger(InternalTokenGuard.name);

  canActivate(context: ExecutionContext): boolean {
    const expectedToken = process.env.INTERNAL_API_TOKEN;

    if (!expectedToken?.trim()) {
      this.logger.error(
        'INTERNAL_API_TOKEN is not configured; internal routes are off',
      );
      throw new UnauthorizedException('Internal access is not configured');
    }

    const req = context.switchToHttp().getRequest<RequestWithHeaders>();
    const headerValue = req.headers['x-internal-token'];
    const token = Array.isArray(headerValue) ? headerValue[0] : headerValue;

    if (!token || !tokensMatch({ token, expectedToken })) {
      throw new UnauthorizedException('Invalid internal token');
    }

    return true;
  }
}
