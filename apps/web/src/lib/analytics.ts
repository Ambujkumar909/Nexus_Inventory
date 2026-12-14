import { AssetStatus, type AssetCategory, type Dashboard } from '@nexus/shared/browser';

export interface FleetSlice {
  name: AssetCategory;
  value: number;
}

/** Units in service per category, largest first. */
export function fleetDistribution(d: Dashboard): FleetSlice[] {
  const counts = new Map<AssetCategory, number>();
  for (const r of d.byCategoryStatus) {
    if (r.status === AssetStatus.SCRAP) continue;
    counts.set(r.category, (counts.get(r.category) ?? 0) + r.count);
  }
  return [...counts].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
}

/** The top brands in service, optionally for one category. Brand names are merged ignoring case. */
export function topBrands(d: Dashboard, category: string, limit = 7): { name: string; count: number }[] {
  const counts = new Map<string, { name: string; count: number }>();
  for (const r of d.byCategoryBrand) {
    if (category !== 'ALL' && r.category !== category) continue;
    const key = r.brand.trim().toLowerCase();
    const cur = counts.get(key);
    if (cur) cur.count += r.count;
    else counts.set(key, { name: r.brand.trim(), count: r.count });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}

export interface MatrixRow {
  name: AssetCategory;
  Available: number;
  Assigned: number;
  Repair: number;
  Scrapped: number;
}

/** Status of each category, including units in repair (issue M10). */
export function operationalMatrix(d: Dashboard): MatrixRow[] {
  const rows = new Map<AssetCategory, MatrixRow>();
  for (const r of d.byCategoryStatus) {
    const row = rows.get(r.category) ?? { name: r.category, Available: 0, Assigned: 0, Repair: 0, Scrapped: 0 };
    if (r.status === AssetStatus.AVAILABLE) row.Available += r.count;
    else if (r.status === AssetStatus.ASSIGNED) row.Assigned += r.count;
    else if (r.status === AssetStatus.MAINTENANCE) row.Repair += r.count;
    else if (r.status === AssetStatus.SCRAP) row.Scrapped += r.count;
    rows.set(r.category, row);
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Units bought per year or month, for one category and brand or all. */
export function acquisitions(d: Dashboard, timeframe: 'YEAR' | 'MONTH', category: string, brand: string): { time: string; count: number }[] {
  const counts = new Map<string, number>();
  const b = brand.toLowerCase();
  for (const r of d.purchases) {
    if (category !== 'ALL' && r.category !== category) continue;
    if (brand !== 'ALL' && r.brand.toLowerCase() !== b) continue;
    const key = timeframe === 'YEAR' ? r.month.slice(0, 4) : r.month;
    counts.set(key, (counts.get(key) ?? 0) + r.count);
  }
  return [...counts].map(([time, count]) => ({ time, count })).sort((a, b) => a.time.localeCompare(b.time));
}

/** Distinct brand names (ignoring case) for a category, sorted. */
export function brandsFor(facets: { category: string; brand: string }[], category: string): string[] {
  const seen = new Map<string, string>();
  for (const f of facets) {
    if (category !== 'ALL' && f.category !== category) continue;
    const key = f.brand.trim().toLowerCase();
    if (!seen.has(key)) seen.set(key, f.brand.trim());
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
