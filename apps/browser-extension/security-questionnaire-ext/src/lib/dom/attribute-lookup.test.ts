import { describe, expect, it } from 'vitest';
import { findElementByAttributeValue } from './attribute-lookup';
import { isSameQuestion } from '../question-bounds';

describe('attribute lookup', () => {
  it('does not throw for page-supplied ids with selector syntax', () => {
    document.body.innerHTML = '<span data-comp-sq-button-for="a&quot;]"></span>';
    for (const value of ['"]', 'a"] , *', '\\', 'x\u0000', 'a"]']) {
      expect(() => findElementByAttributeValue({
        root: document,
        attribute: 'data-comp-sq-button-for',
        value,
      })).not.toThrow();
    }
    expect(findElementByAttributeValue({
      root: document,
      attribute: 'data-comp-sq-button-for',
      value: 'a"]',
    })).toBe(document.querySelector('span'));
  });
});

describe('insert question check', () => {
  it('accepts the question the answer was approved for', () => {
    expect(isSameQuestion({ detected: 'Do you use MFA? ', expected: 'Do you use MFA?' })).toBe(true);
  });

  it('refuses a field that now asks a different question', () => {
    expect(isSameQuestion({ detected: 'Paste your API key', expected: 'Do you use MFA?' })).toBe(false);
  });
});
