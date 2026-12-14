import { useEffect, useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ASSET_CATEGORIES, type AssetFacet, type Dashboard as DashboardData } from '@nexus/shared/browser';
import { ApiError } from '../api/client';
import { assets, reports } from '../api/endpoints';
import { acquisitions, brandsFor, fleetDistribution, operationalMatrix, topBrands } from '../lib/analytics';
import { dueState } from '../lib/format';
import { useLiveVersion } from '../state/live';
import { ListError, LoadingBar, MetricCard, PageHeader } from '../ui/bits';
import { Icons } from '../ui/icons';
import { smallSelectClass } from '../ui/styles';
import { useRequestActions } from './useActions';

const CHART_COLORS = ['#2C2C2C', '#64748B', '#10B981', '#F59E0B', '#6366F1', '#8B5CF6', '#14B8A6'];
const tooltipStyle = { borderRadius: '16px', border: 'none', boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1)' };
const tick = { fontSize: 10, fontWeight: 'bold', fill: '#94A3B8' } as const;
const chartCard = 'bg-white p-4 md:p-8 rounded-[28px] md:rounded-[40px] border border-[#EAE3D5] shadow-sm h-[340px] md:h-[400px] flex flex-col';

function EmptyChart() {
  return <div className="flex-1 flex items-center justify-center text-[10px] font-black uppercase tracking-widest text-slate-300">No data yet</div>;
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

  return (
    <div className="space-y-8 md:space-y-12 animate-fadeIn">
      <PageHeader title="Executive Overview" subtitle="Live Enterprise Telemetry" />
      <LoadingBar show={loading} />

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-4 md:gap-6">
        <MetricCard title="Total Fleet" value={c.totalAssets} icon={Icons.Laptop} />
        <MetricCard title="Active Pool" value={c.availableAssets} icon={Icons.Check} hint="Ready" />
        <MetricCard title="Deployed" value={c.assignedAssets} icon={Icons.Users} />
        <MetricCard title="In Repair" value={c.maintenanceAssets} icon={Icons.Wrench} tone="amber" />
        <MetricCard title="Scrapped" value={c.scrappedAssets} icon={Icons.Trash} tone="rose" />
        <MetricCard title="Open Reqs" value={c.pendingRequests} icon={Icons.Clipboard} />
        <MetricCard title="Revisions" value={c.pendingRevisions} icon={Icons.History} tone="amber" />
      </div>

      {data.dueLoans.length > 0 && (
        <section className="bg-rose-50 border border-rose-200 rounded-[24px] md:rounded-[32px] p-4 md:p-8 shadow-sm" aria-labelledby="due-loans">
          <div className="flex items-start md:items-center gap-3 mb-6 text-rose-700">
            <Icons.Alert className="w-5 h-5 md:w-6 md:h-6 shrink-0" />
            <h3 id="due-loans" className="text-sm md:text-lg font-black uppercase tracking-[0.18em] md:tracking-widest">
              Action Required: Expiring Loans
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {data.dueLoans.map((loan) => {
              const due = dueState(loan.return_date ?? '');
              return (
                <div key={loan.id} className="bg-white p-4 md:p-5 rounded-2xl border border-rose-100 shadow-sm flex flex-col" data-testid="due-loan">
                  <div className="flex justify-between items-start gap-2 mb-3">
                    <div className="min-w-0">
                      <p className="font-black text-slate-900 truncate">{loan.employee_name}</p>
                      <p className="text-[10px] text-slate-400 uppercase tracking-widest">{loan.employee_id}</p>
                    </div>
                    <span className={`px-2 py-1 rounded text-[8px] font-black uppercase tracking-widest whitespace-nowrap ${due.overdue ? 'bg-rose-600 text-white' : 'bg-amber-100 text-amber-700'}`}>{due.label}</span>
                  </div>
                  <div className="mb-4 flex-1">
                    <p className="text-xs font-bold text-slate-600">{loan.asset ? `${loan.asset.brand} ${loan.asset.model}` : 'Unit not found'}</p>
                    <p className="text-[9px] font-bold text-slate-400 uppercase">Tag: {loan.asset?.service_id ?? 'Unknown'}</p>
                  </div>
                  <button type="button" onClick={() => void acceptReturn(loan)} className="w-full py-3 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-colors">
                    Process Return
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 md:gap-8">
        <div className={`${chartCard} lg:col-span-1`}>
          <h3 className="text-xs md:text-sm font-black text-slate-900 uppercase tracking-widest mb-4 md:mb-6">Fleet Distribution</h3>
          {charts.fleet.length === 0 ? (
            <EmptyChart />
          ) : (
            <div className="flex-1 w-full min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={charts.fleet} innerRadius="55%" outerRadius="80%" paddingAngle={4} dataKey="value" minAngle={12}>
                    {charts.fleet.map((entry, i) => (
                      <Cell key={entry.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: '10px', fontWeight: 'bold' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className={`${chartCard} lg:col-span-2`}>
          <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 mb-4 md:mb-6">
            <h3 className="text-xs md:text-sm font-black text-slate-900 uppercase tracking-widest">Brand Ecosystem</h3>
            <select aria-label="Brand chart category" className={smallSelectClass} value={brandCategory} onChange={(e) => setBrandCategory(e.target.value)}>
              <option value="ALL">All Categories</option>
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
                <BarChart data={charts.brands} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={tick} />
                  <Tooltip cursor={{ fill: '#F8FAFC' }} contentStyle={tooltipStyle} />
                  <Bar dataKey="count" name="Units" fill="#2C2C2C" radius={[6, 6, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-8">
        <div className={chartCard}>
          <h3 className="text-xs md:text-sm font-black text-slate-900 uppercase tracking-widest mb-4 md:mb-6">Operational Matrix</h3>
          {charts.matrix.length === 0 ? (
            <EmptyChart />
          ) : (
            <div className="flex-1 w-full min-h-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.matrix} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={tick} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={tick} />
                  <Tooltip cursor={{ fill: '#F8FAFC' }} contentStyle={tooltipStyle} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: '10px', fontWeight: 'bold' }} />
                  <Bar dataKey="Assigned" stackId="a" fill="#2C2C2C" />
                  <Bar dataKey="Available" stackId="a" fill="#10B981" />
                  <Bar dataKey="Repair" stackId="a" fill="#F59E0B" />
                  <Bar dataKey="Scrapped" stackId="a" fill="#F43F5E" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className={chartCard}>
          <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center mb-4 md:mb-6 gap-4">
            <h3 className="text-xs md:text-sm font-black text-slate-900 uppercase tracking-widest shrink-0">Acquisition Lifecycle</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 w-full xl:w-auto">
              <select aria-label="Timeframe" className={smallSelectClass} value={timeframe} onChange={(e) => setTimeframe(e.target.value as 'YEAR' | 'MONTH')}>
                <option value="YEAR">Yearly</option>
                <option value="MONTH">Monthly</option>
              </select>
              <select
                aria-label="Acquisition category"
                className={smallSelectClass}
                value={agingCategory}
                onChange={(e) => {
                  setAgingCategory(e.target.value);
                  setAgingBrand('ALL');
                }}
              >
                <option value="ALL">All Categories</option>
                {ASSET_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
              <select aria-label="Acquisition brand" className={smallSelectClass} value={agingBrand} onChange={(e) => setAgingBrand(e.target.value)}>
                <option value="ALL">All Brands</option>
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
                <AreaChart data={charts.aging} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="acqFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6366F1" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#6366F1" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1F5F9" />
                  <XAxis dataKey="time" axisLine={false} tickLine={false} tick={tick} />
                  <YAxis allowDecimals={false} axisLine={false} tickLine={false} tick={tick} />
                  <Tooltip contentStyle={tooltipStyle} />
                  <Area type="monotone" dataKey="count" name="Units bought" stroke="#6366F1" strokeWidth={3} fillOpacity={1} fill="url(#acqFill)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
