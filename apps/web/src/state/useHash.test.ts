import { describe, expect, it } from 'vitest';
import { readHash } from './useHash';

describe('readHash', () => {
  it('reads the path and the token from an emailed link', () => {
    const r = readHash('#/employee?token=abc_DEF-123');
    expect(r.path).toBe('/employee');
    expect(r.params.get('token')).toBe('abc_DEF-123');
  });

  it('treats an empty or bare hash as the home route', () => {
    expect(readHash('').path).toBe('/');
    expect(readHash('#').path).toBe('/');
  });

  it('keeps a path with no query', () => {
    const r = readHash('#/reset-password');
    expect(r.path).toBe('/reset-password');
    expect(r.params.get('token')).toBeNull();
  });
});
