import { describe, expect, it } from 'vitest';
import { toSafeAttachmentUrl } from './safe-attachment-url';

describe('toSafeAttachmentUrl', () => {
  it.each([
    'https://files.example.com/bucket/a.png?X-Amz-Signature=abc',
    'http://localhost:8333/comp-attachments/a.png',
  ])('keeps the absolute http(s) URL %s', (url) => {
    expect(toSafeAttachmentUrl(url)).toBe(url);
  });

  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'data:text/html,hi',
    'blob:https://app.example.com/0b9c',
    'vbscript:msgbox',
    '/relative/path.png',
    'files.example.com/a.png',
    'not a url',
    '',
  ])('returns null for %s', (url) => {
    expect(toSafeAttachmentUrl(url)).toBeNull();
  });

  it.each([undefined, null, 42, {}])('returns null for the non-string value %s', (value) => {
    expect(toSafeAttachmentUrl(value)).toBeNull();
  });
});
