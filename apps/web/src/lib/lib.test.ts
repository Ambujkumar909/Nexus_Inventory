import { describe, expect, it } from 'vitest';
import type { Dashboard } from '@nexus/shared/browser';
import { acquisitions, brandsFor, fleetDistribution, operationalMatrix, topBrands } from './analytics';
import { csvCell, toCsv } from './csv';
import { ageTone, dueState, formatDay, pageGroup } from './format';
import { toQueryString } from '../api/client';

describe('csv export (M9)', () => {
  it('quotes values and doubles quotes', () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell(null)).toBe('""');
    expect(csvCell(42)).toBe('"42"');
  });
  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx'])('neutralises a formula: %s', (v) => {
    expect(csvCell(v).startsWith(`"'`)).toBe(true);
  });
  it('leaves ordinary text alone', () => {
    expect(csvCell('Dell - XPS')).toBe('"Dell - XPS"');
  });
  it('builds rows with a BOM and CRLF', () => {
    const out = toCsv([{ a: 1 }, { a: 2 }], [{ header: 'A', value: (r) => r.a }]);
    expect(out).toBe('﻿"A"\r\n"1"\r\n"2"');
  });
});

describe('dates (L2)', () => {
  it('a loan is due at the end of its local return day', () => {
    const now = new Date(2026, 11, 14, 9, 0);
    expect(dueState('2026-12-14', now)).toMatchObject({ overdue: false, label: 'Due today' });
    expect(dueState('2026-12-15', now)).toMatchObject({ overdue: false, label: 'Due tomorrow' });
    expect(dueState('2026-12-18', now).label).toBe('Due in 4 days');
    expect(dueState('2026-12-13', now)).toMatchObject({ overdue: true, label: 'Overdue' });
    expect(dueState('2026-12-11', now).label).toBe('Overdue by 2 days');
  });
  it('formats a calendar day without shifting it', () => {
    expect(formatDay('2026-01-01')).toContain('2026');
    expect(formatDay(null)).toBe('—');
  });
  it('age tones follow the purchase age', () => {
    const now = new Date(2026, 11, 14);
    expect(ageTone('2026-11-01', now)).toBe('border-rose-400');
    expect(ageTone('2026-03-01', now)).toBe('border-amber-400');
    expect(ageTone('2020-01-01', now)).toBe('border-slate-400');
    expect(ageTone(null, now)).toBe('border-slate-300');
  });
});

describe('pagination', () => {
  it('shows every page when there are few', () => {
    expect(pageGroup(1, 5)).toEqual([1, 2, 3, 4, 5]);
  });
  it('shows gaps around the current page', () => {
    expect(pageGroup(10, 20)).toEqual([1, null, 9, 10, 11, null, 20]);
    expect(pageGroup(1, 20)).toEqual([1, 2, 3, 4, null, 20]);
    expect(pageGroup(20, 20)).toEqual([1, null, 17, 18, 19, 20]);
  });
});

describe('query strings', () => {
  it('drops empty values and ALL', () => {
    expect(toQueryString({ a: 'x', b: '', c: 'ALL', d: undefined, e: 0, f: false })).toBe('?a=x&e=0&f=false');
    expect(toQueryString({})).toBe('');
  });
});

const dash: Dashboard = {
  cards: { totalAssets: 0, availableAssets: 0, assignedAssets: 0, maintenanceAssets: 0, scrappedAssets: 0, pendingRequests: 0, pendingRevisions: 0 },
  byCategoryStatus: [
    { category: 'Laptop', status: 'AVAILABLE', count: 3 },
    { category: 'Laptop', status: 'MAINTENANCE', count: 1 },
    { category: 'Laptop', status: 'SCRAP', count: 5 },
    { category: 'Mouse', status: 'ASSIGNED', count: 2 },
  ],
  byCategoryBrand: [
    { category: 'Laptop', brand: 'Dell', count: 2 },
    { category: 'Laptop', brand: 'dell', count: 1 },
    { category: 'Mouse', brand: 'Logi', count: 2 },
  ],
  purchases: [
    { month: '2024-01', category: 'Laptop', brand: 'Dell', count: 1 },
    { month: '2024-05', category: 'Laptop', brand: 'dell', count: 2 },
    { month: '2025-02', category: 'Mouse', brand: 'Logi', count: 4 },
  ],
  dueLoans: [],
};

describe('dashboard analytics', () => {
  it('fleet leaves out scrapped units', () => {
    expect(fleetDistribution(dash)).toEqual([
      { name: 'Laptop', value: 4 },
      { name: 'Mouse', value: 2 },
    ]);
  });
  it('brands merge across letter case', () => {
    expect(topBrands(dash, 'ALL')).toEqual([
      { name: 'Dell', count: 3 },
      { name: 'Logi', count: 2 },
    ]);
    expect(topBrands(dash, 'Mouse')).toEqual([{ name: 'Logi', count: 2 }]);
  });
  it('the matrix includes repair (M10)', () => {
    expect(operationalMatrix(dash)[0]).toEqual({ name: 'Laptop', Available: 3, Assigned: 0, Repair: 1, Scrapped: 5 });
  });
  it('acquisitions group by year or month and filter by brand ignoring case', () => {
    expect(acquisitions(dash, 'YEAR', 'ALL', 'ALL')).toEqual([
      { time: '2024', count: 3 },
      { time: '2025', count: 4 },
    ]);
    expect(acquisitions(dash, 'MONTH', 'Laptop', 'DELL')).toEqual([
      { time: '2024-01', count: 1 },
      { time: '2024-05', count: 2 },
    ]);
  });
  it('brand menus list each brand once', () => {
    expect(brandsFor(dash.byCategoryBrand, 'Laptop')).toEqual(['Dell']);
  });
});
