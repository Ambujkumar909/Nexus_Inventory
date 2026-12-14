import { describe, expect, it } from 'vitest';
import {
  RequestType,
  endOfLocalDay,
  hoursUntilDue,
  mobileSchema,
  parseCsv,
  parseFlexibleDate,
  publicRequestSchema,
} from '../src';

describe('parseFlexibleDate', () => {
  it.each([
    ['31-03-2024', '2024-03-31'],
    ['31/03/2024', '2024-03-31'],
    ['31.3.2024', '2024-03-31'],
    ['2024-03-31', '2024-03-31'],
    ['2024/3/1', '2024-03-01'],
    [' 01-01-2023 ', '2023-01-01'],
  ])('accepts %s', (raw, expected) => {
    expect(parseFlexibleDate(raw)).toEqual({ ok: true, value: expected });
  });

  it.each(['', '31-02-2024', '2024-13-01', 'March 3', '12/2024', '00-01-2024'])('rejects %s', (raw) => {
    expect(parseFlexibleDate(raw).ok).toBe(false);
  });
});

describe('parseCsv', () => {
  it('handles quotes, commas and line breaks inside quotes', () => {
    const rows = parseCsv('﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\n\n1,2,3\n');
    expect(rows).toEqual([
      { line: 1, cells: ['a', 'b', 'c'] },
      { line: 2, cells: ['x, y', 'he said "hi"', 'line1\nline2'] },
      { line: 5, cells: ['1', '2', '3'] },
    ]);
  });

  it('keeps a last row without a trailing newline', () => {
    expect(parseCsv('a,b\n1,')).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['1', ''] },
    ]);
  });
});

describe('loan due dates', () => {
  it('a loan due today is not overdue until the end of the local day', () => {
    const morning = new Date(2026, 11, 14, 6, 0, 0);
    expect(hoursUntilDue('2026-12-14', morning)).toBeGreaterThan(17);
    expect(endOfLocalDay('2026-12-14').getDate()).toBe(14);
  });
});

describe('mobileSchema', () => {
  it('accepts a country code and strips spaces', () => {
    expect(mobileSchema.parse('+91 98765 43210')).toBe('+919876543210');
    expect(mobileSchema.parse('9876543210')).toBe('9876543210');
  });
  it('rejects letters and short numbers', () => {
    expect(mobileSchema.safeParse('12345').success).toBe(false);
    expect(mobileSchema.safeParse('98765abc10').success).toBe(false);
  });
});

describe('publicRequestSchema', () => {
  const base = { employeeId: 'E1', name: 'A', email: 'a@b.co', category: 'Laptop', reason: 'Need one for work' };
  it('needs a return date for a temporary request', () => {
    const r = publicRequestSchema.safeParse({ ...base, type: RequestType.TEMPORARY });
    expect(r.success).toBe(false);
  });
  it('needs the old tag for a replacement', () => {
    const r = publicRequestSchema.safeParse({ ...base, type: RequestType.REPLACEMENT });
    expect(r.success).toBe(false);
  });
  it('accepts a permanent request', () => {
    expect(publicRequestSchema.safeParse({ ...base, type: RequestType.PERMANENT }).success).toBe(true);
  });
});

describe('todayInZone', () => {
  it('uses the given zone, not the machine zone', async () => {
    const { todayInZone } = await import('../src/dates');
    const t = new Date('2026-12-14T20:00:00Z');
    expect(todayInZone('UTC', t)).toBe('2026-12-14');
    expect(todayInZone('Asia/Kolkata', t)).toBe('2026-12-15');
    expect(todayInZone('America/Los_Angeles', t)).toBe('2026-12-14');
  });
});
