import { afterEach, beforeEach, spyOn } from 'bun:test';
import dns, { type LookupAddress } from 'node:dns';

/** A public address (outside every range `fetchPublic` refuses). */
export const PUBLIC_ADDRESS: LookupAddress = { address: '93.184.215.14', family: 4 };

type LookupCallback = (error: Error | null, addresses: LookupAddress[]) => void;

/**
 * Answers `dns.lookup` without the network for every test in the calling
 * file: hostnames in `answers` get that answer, all others `PUBLIC_ADDRESS`.
 */
export function usePublicDns(answers: Record<string, LookupAddress[] | Error> = {}): void {
  let restore: (() => void) | undefined;
  beforeEach(() => {
    const lookup = (hostname: string, _options: unknown, callback: LookupCallback) => {
      const answer = hostname in answers ? answers[hostname] : [PUBLIC_ADDRESS];
      if (answer instanceof Error) callback(answer, []);
      else callback(null, answer ?? []);
    };
    const spy = spyOn(dns, 'lookup').mockImplementation(lookup as unknown as typeof dns.lookup);
    restore = () => spy.mockRestore();
  });
  afterEach(() => restore?.());
}
