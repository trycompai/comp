import { describe, expect, it } from 'bun:test';
import { parseLinkHeader } from '../pagination-links';

describe('parseLinkHeader', () => {
  it('returns no links for a missing or empty header', () => {
    expect(parseLinkHeader(null)).toEqual({});
    expect(parseLinkHeader('')).toEqual({});
  });

  it('reads the next link next to a prev link', () => {
    const header =
      '<https://api.example.com/items?page=1>; rel="prev", <https://api.example.com/items?page=3>; rel="next"';
    expect(parseLinkHeader(header)).toEqual({ next: 'https://api.example.com/items?page=3' });
  });

  it('returns no next link when the header has none', () => {
    expect(parseLinkHeader('<https://api.example.com/items?page=1>; rel="prev"')).toEqual({});
  });

  it('keeps commas inside the next URL', () => {
    const header = '<https://api.example.com/items?fields=id,name&page=2>; rel="next"';
    expect(parseLinkHeader(header)).toEqual({
      next: 'https://api.example.com/items?fields=id,name&page=2',
    });
  });

  it('keeps commas inside the next URL when a prev link comes first', () => {
    const header =
      '<https://api.example.com/items?page=1>; rel="prev", <https://api.example.com/items?ids=1,2&page=3>; rel="next"';
    expect(parseLinkHeader(header)).toEqual({
      next: 'https://api.example.com/items?ids=1,2&page=3',
    });
  });

  it('keeps commas inside a prev URL that precedes the next link', () => {
    const header =
      '<https://api.example.com/items?ids=1,2&page=1>; rel="prev", <https://api.example.com/items?page=3>; rel="next"';
    expect(parseLinkHeader(header)).toEqual({ next: 'https://api.example.com/items?page=3' });
  });
});
