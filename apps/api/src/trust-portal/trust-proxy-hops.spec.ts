import express from 'express';
import request from 'supertest';
import { trustProxyHops } from './trust-proxy-hops';

describe('trustProxyHops', () => {
  it.each([
    [undefined, 0],
    ['', 0],
    ['true', 0],
    ['-1', 0],
    ['1.5', 0],
    ['1', 1],
    [' 2 ', 2],
  ])('parses %p as %p', (value, hops) => {
    expect(trustProxyHops(value)).toBe(hops);
  });

  const ipSeenBy = async (hops: number) => {
    const app = express();
    app.set('trust proxy', hops);
    app.get('/', (req, res) => {
      res.json({ ip: req.ip });
    });
    const res = await request(app)
      .get('/')
      .set('X-Forwarded-For', '6.6.6.6, 203.0.113.7');
    return (res.body as { ip: string }).ip;
  };

  it('ignores a caller-written X-Forwarded-For when no proxy is trusted', async () => {
    expect(await ipSeenBy(trustProxyHops(undefined))).not.toBe('6.6.6.6');
    expect(await ipSeenBy(trustProxyHops(undefined))).not.toBe('203.0.113.7');
  });

  it('takes the address the one trusted proxy observed, not the leftmost entry', async () => {
    expect(await ipSeenBy(trustProxyHops('1'))).toBe('203.0.113.7');
  });
});
