import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/csv';
import { isIsoDate, isRealDate, parseFlexibleDate } from '../src/dates';
import { assetInputSchema, publicRequestSchema, signUpSchema } from '../src/schemas';
import { assetListQuerySchema, requestListQuerySchema } from '../src/queries';

/** Property-based tests: each runs on hundreds of generated inputs, including odd and hostile ones. */
const RUNS = { numRuns: 500 };

const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
// A cell as the parser returns it: trimmed, no stray carriage returns.
const cell = fc.string({ unit: 'grapheme', maxLength: 30 }).map((s) => s.replace(/\r/g, '').trim());
const row = fc.array(cell, { minLength: 2, maxLength: 6 });

describe('CSV parser properties', () => {
  it('round-trips any table written with RFC 4180 quoting, with LF or CRLF and an optional BOM', () => {
    fc.assert(
      fc.property(fc.array(row, { minLength: 1, maxLength: 20 }), fc.boolean(), fc.boolean(), (rows, crlf, bom) => {
        const text = (bom ? '﻿' : '') + rows.map((r) => r.map(quote).join(',')).join(crlf ? '\r\n' : '\n');
        expect(parseCsv(text).map((r) => r.cells)).toEqual(rows);
      }),
      RUNS,
    );
  });

  it('gives each row the line number it starts on, counting line breaks inside quoted cells', () => {
    fc.assert(
      fc.property(fc.array(row, { minLength: 1, maxLength: 15 }), (rows) => {
        const lines = rows.map((r) => r.map(quote).join(','));
        const parsed = parseCsv(lines.join('\n'));
        let expected = 1;
        parsed.forEach((p, i) => {
          expect(p.line).toBe(expected);
          expected += lines[i]!.split('\n').length;
        });
      }),
      RUNS,
    );
  });

  it('never throws and never loses track on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 400 }), (text) => {
        const parsed = parseCsv(text);
        for (const r of parsed) {
          expect(r.line).toBeGreaterThanOrEqual(1);
          expect(r.cells.length).toBeGreaterThanOrEqual(1);
        }
      }),
      { numRuns: 2000 },
    );
  });
});

describe('validation schemas never crash', () => {
  for (const [name, schema] of Object.entries({ publicRequestSchema, signUpSchema, assetInputSchema, assetListQuerySchema, requestListQuerySchema })) {
    it(`${name} answers ok or a validation error for any input`, () => {
      fc.assert(
        fc.property(fc.anything({ maxDepth: 3 }), (input) => {
          const r = schema.safeParse(input);
          if (!r.success) expect(r.error.issues.length).toBeGreaterThan(0);
        }),
        { numRuns: 1000 },
      );
    });
  }

  it('a public request that passes validation is always within the limits the database expects', () => {
    const arb = fc.record({
      employeeId: fc.string({ maxLength: 60 }),
      name: fc.string({ maxLength: 150 }),
      email: fc.oneof(fc.emailAddress(), fc.string()),
      type: fc.constantFrom('PERMANENT', 'TEMPORARY', 'REPLACEMENT', 'OTHER', ''),
      category: fc.constantFrom('Laptop', 'Monitor', 'Mouse', 'Spaceship', ''),
      reason: fc.string({ maxLength: 2100 }),
      returnDate: fc.option(fc.oneof(fc.date({ noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10)), fc.string())),
      replacementServiceId: fc.option(fc.string({ maxLength: 90 })),
    });
    fc.assert(
      fc.property(arb, (input) => {
        const r = publicRequestSchema.safeParse(input);
        if (!r.success) return;
        expect(r.data.name.length).toBeGreaterThan(0);
        expect(r.data.name.length).toBeLessThanOrEqual(120);
        expect(r.data.reason.trim().length).toBeGreaterThanOrEqual(5);
        if (r.data.type === 'TEMPORARY') expect(isIsoDate(String(r.data.returnDate))).toBe(true);
      }),
      { numRuns: 2000 },
    );
  });
});

describe('date properties', () => {
  it('isRealDate agrees with the calendar for every day from 1900 to 2200', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1900, max: 2200 }), fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 32 }), (y, m, d) => {
        const js = new Date(Date.UTC(y, m - 1, d));
        const real = m >= 1 && m <= 12 && d >= 1 && js.getUTCFullYear() === y && js.getUTCMonth() === m - 1 && js.getUTCDate() === d;
        expect(isRealDate(y, m, d)).toBe(real);
      }),
      { numRuns: 3000 },
    );
  });

  it('any real date written as YYYY-MM-DD parses back to itself', () => {
    fc.assert(
      fc.property(fc.date({ min: new Date('1950-01-01'), max: new Date('2100-12-31'), noInvalidDate: true }), (d) => {
        const iso = d.toISOString().slice(0, 10);
        expect(isIsoDate(iso)).toBe(true);
        const p = parseFlexibleDate(iso);
        expect(p.ok && p.value).toBe(iso);
      }),
      RUNS,
    );
  });

  it('never throws on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        parseFlexibleDate(s);
        isIsoDate(s);
      }),
      { numRuns: 2000 },
    );
  });
});
