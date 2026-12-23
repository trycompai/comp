import { toPlainText } from '@react-email/render';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccessGrantedEmail } from './templates/access-granted';

describe('plain text of an email', () => {
  it('keeps the text and the link of a template', () => {
    const html = renderToStaticMarkup(
      AccessGrantedEmail({
        toName: 'Sam & Co',
        organizationName: 'Example Security',
        expiresAt: new Date('2026-12-31T12:00:00Z'),
        portalUrl: 'https://portal.example.com/access/token?a=1&b=2',
      }),
    );

    const text = toPlainText(html);

    expect(text).toContain('Hello Sam & Co,');
    expect(text).toContain('Example Security');
    expect(text).toContain('https://portal.example.com/access/token?a=1&b=2');
    expect(text).not.toMatch(/<\/?[a-z][^>]*>/i);
  });
});
