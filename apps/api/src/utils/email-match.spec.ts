import { emailEqualsInsensitive, escapeLikePattern } from './email-match';

describe('escapeLikePattern', () => {
  it('leaves a plain address unchanged', () => {
    expect(escapeLikePattern('Jane.Doe@example.com')).toBe('Jane.Doe@example.com');
  });

  it('escapes %, _ and backslash', () => {
    expect(escapeLikePattern('a%b_c\\d@x.com')).toBe('a\\%b\\_c\\\\d@x.com');
  });
});

describe('emailEqualsInsensitive', () => {
  it('builds an escaped case-insensitive equals filter', () => {
    expect(emailEqualsInsensitive('_@x.com')).toEqual({
      equals: '\\_@x.com',
      mode: 'insensitive',
    });
  });
});
