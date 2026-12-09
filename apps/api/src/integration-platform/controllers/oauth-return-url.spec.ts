import { getSafeOAuthReturnUrl } from './oauth-return-url';

describe('OAuth return origin boundary', () => {
  const appUrl = 'https://app.trycomp.ai';

  it('preserves app task and provider return paths with their query and fragment', () => {
    const candidate = `${appUrl}/org_1/tasks/task_1?tab=automations#checks`;
    expect(getSafeOAuthReturnUrl({ candidate, appUrl })).toBe(candidate);
  });

  it.each([
    'https://app.trycomp.ai.evil.test/org_1',
    'https://evil.test/org_1',
    'http://app.trycomp.ai/org_1',
    'https://app.trycomp.ai:444/org_1',
    'https://user:password@app.trycomp.ai/org_1',
    '//evil.test',
    '/org_1/integrations',
    'javascript:alert(1)',
    'invalid-url',
  ])('rejects an unsafe return location: %s', (candidate) => {
    expect(getSafeOAuthReturnUrl({ candidate, appUrl })).toBeNull();
  });

  it('allows explicit local app configuration', () => {
    const candidate = 'http://localhost:3000/org_1/integrations/github';
    expect(
      getSafeOAuthReturnUrl({ candidate, appUrl: 'http://localhost:3000' }),
    ).toBe(candidate);
  });
});
