import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ASSET_CATEGORIES, type AssetFacet, type Dashboard as DashboardData } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { assets, reports } from '../api/endpoints';
import { acquisitions, brandsFor, fleetDistribution, operationalMatrix, topBrands } from '../lib/analytics';
import { dueState } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { ListError, LoadingBar, MetricCard, PageHeader } from '../ui/bits';
import { Icons } from '../ui/icons';
import { secondaryButton, smallSelectClass } from '../ui/styles';
import { useRequestActions } from './useActions';

// Charts read the theme tokens, so they follow light and dark mode.
function token(name: string): string {
  return `rgb(${getComputedStyle(document.body).getPropertyValue(`--${name}`).trim().replace(/ /g, ',')})`;
}
function useChartTheme() {
  const read = () => ({
    accent: token('accent'),
    ink: token('ink-2'),
    muted: token('ink-3'),
    grid: token('line'),
    surface: token('surface'),
    subtle: token('subtle'),
    ok: token('ok-mid'),
    warn: token('warn-mid'),
    danger: token('danger-mid'),
    info: token('info-mid'),
  });
  const [t, setT] = useState(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setT(read()));
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return t;
}

const chartCard = 'bg-surface p-4 sm:p-6 rounded-2xl border border-line shadow-sm h-[320px] sm:h-[360px] flex flex-col';
const chartTitle = 'text-[15px] font-semibold text-ink';

function EmptyChart() {
  return <div className="flex-1 flex items-center justify-center text-sm text-ink-3">No data yet</div>;
}

export default function Dashboard() {
  const version = useLiveVersion('assets', 'asset_requests', 'asset_revisions');
  const [data, setData] = useState<DashboardData | null>(null);
  const [facets, setFacets] = useState<AssetFacet[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${version}|${attempt}`;
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const loading = doneKey !== requestKey;
  const [brandCategory, setBrandCategory] = useState('ALL');
  const [timeframe, setTimeframe] = useState<'YEAR' | 'MONTH'>('YEAR');
  const [agingCategory, setAgingCategory] = useState('ALL');
  const [agingBrand, setAgingBrand] = useState('ALL');
  const { acceptReturn } = useRequestActions();
  const ct = useChartTheme();
  const tick = { fontSize: 12, fill: ct.muted };
  const tooltipStyle = { borderRadius: 8, border: `1px solid ${ct.grid}`, background: ct.surface, color: ct.ink, fontSize: 13, boxShadow: '0 8px 24px -8px rgba(0,0,0,0.18)' };

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.all([reports.dashboard(ctrl.signal), assets.facets()])
      .then(([d, f]) => {
        setData(d);
        setFacets(f.facets);
        setError(null);
        setDoneKey(requestKey);
      })
      .catch((e: unknown) => {
        if ((e as Error).name === 'AbortError') return;
        setError(e instanceof ApiError ? e.message : 'Could not load the overview.');
        setDoneKey(requestKey);
      });
    return () => ctrl.abort();
  }, [requestKey]);

  const charts = useMemo(() => {
    if (!data) return null;
    return {
      fleet: fleetDistribution(data),
      brands: topBrands(data, brandCategory),
      matrix: operationalMatrix(data),
      aging: acquisitions(data, timeframe, agingCategory, agingBrand),
    };
  }, [data, brandCategory, timeframe, agingCategory, agingBrand]);

  const agingBrands = useMemo(() => brandsFor(facets, agingCategory), [facets, agingCategory]);

  if (error && !data) return <ListError message={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (!data || !charts) return <LoadingBar show />;
  const c = data.cards;

  const fleetMax = Math.max(1, ...charts.fleet.map((f) => f.value));
  const fleetTotal = charts.fleet.reduce((n, f) => n + f.value, 0);

  return (
    <div className="space-y-6 sm:space-y-8 animate-fadeIn">
      <PageHeader title="Dashboard" subtitle="Every device and request, as of now" />
      <LoadingBar show={loading} />

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7 gap-3 sm:gap-4">
        <MetricCard title="All devices" value={c.totalAssets} icon={Icons.Laptop} />
        <MetricCard title="Available" value={c.availableAssets} icon={Icons.Check} />
        <MetricCard title="In use" value={c.assignedAssets} icon={Icons.Users} />
        <MetricCard title="In repair" value={c.maintenanceAssets} icon={Icons.Wrench} tone="amber" />
        <MetricCard title="Scrapped" value={c.scrappedAssets} icon={Icons.Trash} tone="rose" />
        <MetricCard title="Open requests" value={c.pendingRequests} icon={Icons.Clipboard} />
        <MetricCard title="Edits to review" value={c.pendingRevisions} icon={Icons.History} tone="amber" />
      </div>

      {data.dueLoans.length > 0 && (
        <section className="bg-surface border border-line rounded-2xl p-4 sm:p-6 shadow-sm" aria-labelledby="due-loans">
          <div className="flex items-center gap-2 mb-4">
            <Icons.Alert className="w-[18px] h-[18px] shrink-0 text-amber-600" />
            <h3 id="due-loans" className={chartTitle}>
              Loans due back
            </h3>
            <span className="ml-1 text-sm text-ink-3 tabular-nums">{data.dueLoans.length}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {data.dueLoans.map((loan) => {
              const due = dueState(loan.return_date ?? '');
              return (
                <div key={loan.id} className="p-4 rounded-xl border border-line bg-subtle/60 flex flex-col gap-3" data-testid="due-loan">
                  <div className="flex justify-between items-start gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">{loan.employee_name}</p>
                      <p className="text-xs text-ink-3 font-mono">{loan.employee_id}</p>
                    </div>
                    <span
                      className={`inline-flex items-center h-6 px-2 rounded-full border text-xs font-medium whitespace-nowrap ${
                        due.overdue ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-amber-50 border-amber-200 text-amber-700'
                      }`}
                    >
                      {due.label}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-ink-2 truncate">{loan.asset ? `${loan.asset.brand} ${loan.asset.model}` : 'Device not found'}</p>
                    <p className="mt-1">
                      <span className="tag">{loan.asset?.service_id ?? 'Unknown'}</span>
                    </p>
                  </div>
                  <button type="button" onClick={() => void acceptReturn(loan)} className={`${secondaryButton} w-full !min-h-9`}>
                    Accept return
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
        <div className={`${chartCard} !h-auto lg:!h-[360px] lg:col-span-1`}>
          <div className="flex items-baseline justify-between gap-3 mb-4">
            <h3 className={chartTitle}>Devices by type</h3>
            <span className="text-sm text-ink-3 tabular-nums">{fleetTotal} in service</span>
          </div>
          {charts.fleet.length === 0 ? (
            <EmptyChart />
          ) : (
            <ul className="flex-1 min-h-0 overflow-y-auto space-y-2.5 pr-1">
              {charts.fleet.map((f, i) => (
                <li key={f.name} className="grid grid-cols-[88px_1fr_32px] items-center gap-3 text-sm">
                  <span className="text-ink-2 truncate">{f.name}</span>
                  <span className="h-2 rounded-full bg-subtle overflow-hidden">
                    <span className={`block h-full rounded-full ${i === 0 ? 'bg-accent' : 'bg-line-strong'}`} style={{ width: `${(f.value / fleetMax) * 100}%` }} />
                  </span>
                  <span className="text-right text-ink tabular-nums">{f.value}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={`${chartCard} lg:col-span-2`}>
          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 mb-4">
            <h3 className={chartTitle}>Devices by brand</h3>
            <select aria-label="Brand chart category" className={smallSelectClass} value={brandCategory} onChange={(e) => setBrandCategory(e.target.value)}>
              <option value="ALL">All types</option>
              {ASSET_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
          </div>
          {charts.brands.length === 0 ? (
            <EmptyChart />
          ) : (
            <div className="flex-1 w-full min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.brands} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke={ct.grid} />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} interval={0} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={tick} />
                  <Tooltip cursor={{ fill: ct.subtle }} contentStyle={tooltipStyle} />
                  <Bar dataKey="count" name="Devices" fill={ct.accent} radius={[4, 4, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
        <div className={chartCard}>
          <h3 className={`${chartTitle} mb-4`}>Status by type</h3>
          {charts.matrix.length === 0 ? (
            <EmptyChart />
          ) : (
            <div className="flex-1 w-full min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.matrix} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke={ct.grid} />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={tick} />
                  <Tooltip cursor={{ fill: ct.subtle }} contentStyle={tooltipStyle} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12, color: ct.ink, paddingTop: 8 }} />
                  <Bar dataKey="Assigned" stackId="a" fill={ct.accent} />
                  <Bar dataKey="Available" stackId="a" fill={ct.ok} />
                  <Bar dataKey="Repair" stackId="a" fill={ct.warn} />
                  <Bar dataKey="Scrapped" stackId="a" fill={ct.danger} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className={chartCard}>
          <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center mb-4 gap-3">
            <h3 className={`${chartTitle} shrink-0`}>Devices bought</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 w-full xl:w-auto">
              <select aria-label="Timeframe" className={smallSelectClass} value={timeframe} onChange={(e) => setTimeframe(e.target.value as 'YEAR' | 'MONTH')}>
                <option value="YEAR">Yearly</option>
                <option value="MONTH">Monthly</option>
              </select>
              <select
                aria-label="Devices bought: type"
                className={smallSelectClass}
                value={agingCategory}
                onChange={(e) => {
                  setAgingCategory(e.target.value);
                  setAgingBrand('ALL');
                }}
              >
                <option value="ALL">All types</option>
                {ASSET_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
              <select aria-label="Devices bought: brand" className={smallSelectClass} value={agingBrand} onChange={(e) => setAgingBrand(e.target.value)}>
                <option value="ALL">All brands</option>
                {agingBrands.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </div>
          </div>
          {charts.aging.length === 0 ? (
            <EmptyChart />
          ) : (
            <div className="flex-1 w-full min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={charts.aging} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="acqFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={ct.accent} stopOpacity={0.22} />
                      <stop offset="100%" stopColor={ct.accent} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke={ct.grid} />
                  <XAxis dataKey="time" axisLine={false} tickLine={false} tick={tick} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={tick} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Area type="monotone" dataKey="count" name="Devices bought" stroke={ct.accent} strokeWidth={2} fillOpacity={1} fill="url(#acqFill)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
