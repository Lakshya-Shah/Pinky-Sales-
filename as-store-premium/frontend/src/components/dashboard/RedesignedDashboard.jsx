import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ShoppingBag,
  CreditCard,
  Package,
  AlertTriangle,
  Store,
  TrendingUp,
  TrendingDown,
  Plus,
  CheckCircle2,
  ArrowUpRight,
  ChevronRight,
  Tag,
  PieChart as PieChartIcon,
  BarChart3,
  FileText,
  UploadCloud,
  Users,
  PackagePlus,
  ReceiptText,
  ChevronDown,
  Eye,
  EyeOff,
  Search,
  X,
  Smartphone,
  Loader2
} from 'lucide-react';

const SALES_PERIODS = [
  ['Yearly', 'Year comparison'],
  ['Monthly', 'Month comparison'],
  ['Today', 'Today'],
  ['Yesterday', 'Yesterday'],
  ['Weekly', 'Last 7 days'],
];
const formatCount = new Intl.NumberFormat('en-IN');
const signedOrderCount = new Intl.NumberFormat('en-IN', { signDisplay: 'exceptZero' });
const formatChange = new Intl.NumberFormat('en-IN', {
  style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero',
});
const formatSalesAxis = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 1,
});
const monthLabel = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' });
const comparisonDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const currentColor = '#0d9488';
const previousColor = '#64748b';

const SalesOverviewChart = React.memo(function SalesOverviewChart({
  timeframe, setTimeframe, currency, salesOverview, monthlyComparison, yearlyComparison,
}) {
  const [metric, setMetric] = useState('orders');
  const gradient = React.useId();
  const monthly = timeframe === 'Monthly';
  const yearly = timeframe === 'Yearly';
  const comparing = monthly || yearly;
  const comparison = yearly ? yearlyComparison : monthly ? monthlyComparison : null;
  const previousLabel = yearly ? String(comparison?.previousYear ?? '')
    : comparison ? monthLabel.format(new Date(comparison.previousMonth + '-01T00:00:00Z')) : '';
  const currentLabel = yearly ? String(comparison?.year ?? '')
    : comparison ? monthLabel.format(new Date(comparison.month + '-01T00:00:00Z')) : '';
  const data = comparing ? comparison?.series : salesOverview?.[timeframe];
  const yearToDate = yearly && comparison ? comparisonDate.format(new Date(comparison.todayDate)) : '';
  const priorYearToDate = yearly && comparison ? comparisonDate.format(new Date(comparison.priorCutoff)) : '';
  const chartLabel = value => yearly ? shortMonth.format(Date.UTC(2000, value - 1, 1)) : value;
  const isOrders = metric === 'orders';
  const currentKey = comparing ? (isOrders ? 'currentOrders' : 'currentSales') : metric;
  const previousKey = isOrders ? 'previousOrders' : 'previousSales';
  const formatValue = isOrders ? value => formatCount.format(value) : currency;
  const periodTotal = timeframe === 'Weekly'
    ? data?.reduce((sum, point) => sum + Number(point[metric] || 0), 0)
    : data?.at(-1)?.[metric];
  const currentTotal = isOrders ? comparison?.currentOrders : comparison?.currentSales;
  const priorTotal = isOrders ? comparison?.previousOrders : comparison?.previousSales;
  const change = isOrders ? comparison?.orderChange : comparison?.salesChange;
  const changePct = isOrders ? comparison?.orderChangePct : comparison?.salesChangePct;
  const difference = change == null ? 'Unavailable' : isOrders
    ? signedOrderCount.format(change) + (Math.abs(change) === 1 ? ' order' : ' orders')
    : (change > 0 ? '+' : change < 0 ? '-' : '') + currency(Math.abs(change));
  const ChangeIcon = change > 0 ? TrendingUp : change < 0 ? TrendingDown : null;
  const changeColor = change > 0 ? 'text-emerald-700 dark:text-emerald-400'
    : change < 0 ? 'text-rose-700 dark:text-rose-400' : 'text-slate-700 dark:text-slate-200';

  return (
    <section aria-labelledby="sales-overview-title" className="min-w-0 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h2 id="sales-overview-title" className="flex items-center gap-2.5 text-xl font-black tracking-tight text-slate-900 dark:text-white">
          <span className="rounded-xl bg-teal-50 p-2 text-teal-700 dark:bg-teal-950 dark:text-teal-400">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
          </span>
          Sales performance
        </h2>
        <div role="group" aria-label="Sales period" className="ps-periods flex max-w-full flex-wrap gap-0.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          {SALES_PERIODS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={timeframe === key} onClick={() => setTimeframe(key)}
              className={`rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors sm:px-3 ${timeframe === key
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                : 'text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white'}`}>
              {label}
            </button>
          ))}
        </div>
      </header>

      {comparison && (
        <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 dark:border-slate-700 dark:bg-slate-700 sm:grid-cols-3">
          <div className="bg-teal-50/70 p-3.5 dark:bg-teal-950/60 sm:p-4">
            <dt className="text-xs font-semibold text-slate-600 dark:text-slate-300">{currentLabel}</dt>
            <dd className="mt-1 text-base sm:text-2xl [overflow-wrap:anywhere] font-bold tabular-nums text-slate-950 dark:text-white">{formatValue(currentTotal)}</dd>
            <dd className="mt-1 text-xs text-slate-600 dark:text-slate-400">{yearly ? 'Through ' + yearToDate : 'Days 1–' + comparison.todayDay} · {isOrders ? 'orders' : 'revenue'}</dd>
          </div>
          <div className="bg-slate-50 p-3.5 dark:bg-slate-900 sm:p-4">
            <dt className="text-xs font-semibold text-slate-600 dark:text-slate-300">{previousLabel}</dt>
            <dd className="mt-1 text-base sm:text-2xl [overflow-wrap:anywhere] font-bold tabular-nums text-slate-950 dark:text-white">{formatValue(priorTotal)}</dd>
            <dd className="mt-1 text-xs text-slate-600 dark:text-slate-400">{yearly ? 'Full year' : 'Full month'} · {isOrders ? 'orders' : 'revenue'}</dd>
          </div>
          <div className="col-span-2 bg-slate-50 p-3.5 dark:bg-slate-900 sm:col-span-1 sm:p-4">
            <dt className="text-xs font-semibold text-slate-600 dark:text-slate-300">{isOrders ? 'Order change' : 'Revenue change'}</dt>
            <dd className={`mt-1 flex items-center gap-1.5 text-lg sm:text-2xl [overflow-wrap:anywhere] font-bold tabular-nums ${changeColor}`}>
              {ChangeIcon && <ChangeIcon size={18} aria-hidden="true" />}
              {changePct == null
                ? difference
                : formatChange.format(changePct / 100)}
            </dd>
            <dd className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {changePct == null
                ? change == null ? 'Missing comparison data' : 'No prior ' + (isOrders ? 'orders' : 'revenue')
                : difference} · {yearly
                ? (yearToDate === priorYearToDate ? 'Through ' + yearToDate + ' in both years' : 'Through ' + yearToDate + ' vs ' + priorYearToDate)
                : 'Days 1–' + comparison.daysCompared + ' in both months'}
            </dd>
          </div>
        </dl>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-slate-600 dark:text-slate-300">
          {comparison && <>
            <span className="inline-flex items-center gap-2"><span className="h-0.5 w-4 bg-teal-600" />{currentLabel}</span>
            <span className="inline-flex items-center gap-2"><span className="w-4 border-t-2 border-dashed border-slate-500" />{previousLabel}</span>
          </>}
          {!comparing && periodTotal != null && (
            <strong className="text-sm text-slate-900 dark:text-white">{formatValue(periodTotal)}{isOrders ? ' orders' : ' revenue'}</strong>
          )}
        </div>
        <div role="group" aria-label="Chart metric" className="ps-chart-metric flex gap-1 rounded-lg border border-slate-200 p-1 dark:border-slate-700">
          {['orders', 'sales'].map(key => (
            <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}
              className={`rounded-md px-3 py-2 text-xs font-semibold ${metric === key
                ? 'bg-slate-900 text-white dark:bg-teal-700' : 'text-slate-600 dark:text-slate-300'}`}>
              {key === 'orders' ? 'Orders' : 'Revenue'}
            </button>
          ))}
        </div>
      </div>

      {data?.length ? (
        <>
          <div className="mt-4 h-60 sm:h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart accessibilityLayer data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={currentColor} stopOpacity={0.19} />
                    <stop offset="100%" stopColor={currentColor} stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="currentColor" className="text-slate-200 dark:text-slate-700" strokeDasharray="3 4" />
                <XAxis dataKey={yearly ? 'month' : monthly ? 'day' : 'label'} tickFormatter={chartLabel} tickLine={false} axisLine={false}
                  minTickGap={16} tickMargin={9} tick={{ fill: '#64748b', fontSize: 11 }} />
                <YAxis tickLine={false} axisLine={false} width={52} allowDecimals={!isOrders} tickCount={5}
                  domain={[0, max => Math.max(max, 1)]}
                  tickFormatter={value => isOrders ? formatCount.format(value) : formatSalesAxis.format(value)}
                  tick={{ fill: '#64748b', fontSize: 11 }} />
                <Tooltip labelFormatter={label => monthly ? 'Day ' + label : chartLabel(label)}
                  formatter={(value, name) => [formatValue(value), name]}
                  contentStyle={{ backgroundColor: '#0f172a', border: 0, borderRadius: 12, fontSize: 12 }}
                  labelStyle={{ color: '#f8fafc', fontWeight: 700 }} itemStyle={{ color: '#e2e8f0' }} />
                {comparing && <Area type="linear" dataKey={previousKey} name={previousLabel} stroke={previousColor}
                  strokeWidth={2} strokeDasharray="5 4" fill="none" dot={false} isAnimationActive={false} />}
                <Area type="linear" dataKey={currentKey} name={comparing ? currentLabel : (isOrders ? 'Orders' : 'Revenue')}
                  stroke={currentColor} strokeWidth={2.5} fill={`url(#${gradient})`}
                  dot={comparing && data[1]?.[currentKey] == null ? { r: 3 } : false}
                  activeDot={{ r: 4 }} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="text-center text-xs text-slate-500 dark:text-slate-400">
            {yearly ? `${isOrders ? 'Orders' : 'Revenue'} per month · ${currentLabel} through ${yearToDate}`
              : monthly ? `Day of month · Cumulative ${isOrders ? 'orders' : 'revenue'}`
              : timeframe === 'Weekly' ? (isOrders ? 'Orders per day' : 'Revenue per day')
                : `Time (IST) · Cumulative ${isOrders ? 'orders' : 'revenue'}`}
          </p>
        </>
      ) : (
        <div className="mt-4 grid h-60 place-items-center rounded-xl border border-dashed border-slate-200 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {comparing && salesOverview ? 'This comparison is unavailable.' : 'Sales data is unavailable.'}
        </div>
      )}
    </section>
  );
});

// Manufacturing Brand Performance Hub (Donut + Ranking + Metrics)
const ManufacturingBrandAnalyticsHub = React.memo(function ManufacturingBrandAnalyticsHub({ mfgStats = {}, currency }) {
  const stockValuation = [...(mfgStats.stockAndValue || [])].sort((a, b) => Number(b.inventory_value) - Number(a.inventory_value));
  const catalogModels = mfgStats.products || [];
  const topBrand = Number(mfgStats.mostSold?.[0]?.quantity_sold) > 0 ? mfgStats.mostSold[0] : null;
  const lowStock = mfgStats.lowStock || [];

  const [showValuation, setShowValuation] = useState(false);

  const totalMfgValuation = stockValuation.reduce((sum, item) => sum + Number(item.inventory_value || 0), 0);
  const totalMfgUnits = stockValuation.reduce((sum, item) => sum + Number(item.stock_qty || 0), 0);

  // Colors Palette for Donut Slice
  const donutColors = ['#0d9488', '#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#64748b'];

  return (
    <div className="bg-white dark:bg-slate-900/95 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-5">
        <h2 className="flex items-center gap-2.5 text-xl font-black tracking-tight text-slate-800 dark:text-white">
          <span className="rounded-xl bg-indigo-500/10 p-2 text-indigo-600 dark:text-indigo-400"><PieChartIcon size={16} /></span>
          Manufacturer performance
        </h2>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setShowValuation(!showValuation)}
            className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            title={showValuation ? 'Hide valuation amounts' : 'Show valuation amounts'}
          >
            {showValuation ? <EyeOff className="w-3.5 h-3.5 text-slate-500" /> : <Eye className="w-3.5 h-3.5 text-teal-600" />}
            <span>{showValuation ? 'Hide Valuation' : 'Show Valuation'}</span>
          </button>
        </div>
      </div>

      {/* Top 4 KPI Highlight Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button type="button" aria-pressed={showValuation}
          className="text-left p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-teal-50/30 dark:from-slate-800/40 dark:to-teal-950/20 border border-slate-200/60 dark:border-slate-700/60 cursor-pointer hover:border-teal-300 dark:hover:border-teal-700 transition-all select-none group"
          onClick={() => setShowValuation(!showValuation)}
          title="Click to toggle valuation visibility"
        >
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Total Stock Valuation</span>
            <span className="text-slate-400 group-hover:text-teal-600 transition-colors">
              {showValuation ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </span>
          </div>
          <strong className="text-lg font-black text-slate-900 dark:text-white block tracking-tight">
            {showValuation ? currency(totalMfgValuation) : '••••••••'}
          </strong>
          <small className="text-[11px] text-teal-600 dark:text-teal-400 font-bold block mt-1">
            {showValuation ? 'FIFO Cost Basis' : 'Click to reveal'}
          </small>
        </button>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-indigo-50/30 dark:from-slate-800/40 dark:to-indigo-950/20 border border-slate-200/60 dark:border-slate-700/60">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1">Total Inventory Units</span>
          <strong className="text-lg font-black text-slate-900 dark:text-white block">{totalMfgUnits.toLocaleString('en-IN')} pcs</strong>
          <small className="text-[11px] text-indigo-600 dark:text-indigo-400 font-bold block mt-1">Across manufacturers</small>
        </div>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-amber-50/30 dark:from-slate-800/40 dark:to-amber-950/20 border border-slate-200/60 dark:border-slate-700/60">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1">Top Selling Manufacturer</span>
          <strong className="text-lg font-black text-slate-900 dark:text-white block truncate">{topBrand?.name || 'No sales yet'}</strong>
          <small className="text-[11px] text-amber-600 dark:text-amber-400 font-bold block mt-1">{topBrand?.quantity_sold || 0} units sold</small>
        </div>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-rose-50/30 dark:from-slate-800/40 dark:to-rose-950/20 border border-slate-200/60 dark:border-slate-700/60">
          <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 block mb-1">Low Stock Manufacturers</span>
          <strong className="text-lg font-black text-rose-600 dark:text-rose-400 block">{lowStock.length} Manufacturers</strong>
          <small className="text-[11px] text-rose-500 font-bold block mt-1">{lowStock.length ? 'Review stock levels' : 'No alerts'}</small>
        </div>
      </div>

      {/* Distribution Progress Rankings Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
        {/* Ranked Valuation Bar Chart */}
        <div className="p-5 rounded-2xl bg-slate-50/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/60">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-4 flex items-center justify-between">
            <span>Stock Valuation Ranking</span>
            <span className="text-[10px] text-slate-400 font-normal">By FIFO Cost</span>
          </h3>
          <div className="space-y-4">
            {stockValuation.length ? stockValuation.slice(0, 5).map((item, i) => {
              const pct = totalMfgValuation > 0 ? Math.round((Number(item.inventory_value || 0) / totalMfgValuation) * 100) : 0;
              const barColor = donutColors[i % donutColors.length];
              return (
                <div key={item.id || i} className="space-y-1.5">
                  <div className="flex justify-between items-center text-xs font-bold">
                    <span className="text-slate-700 dark:text-slate-300 flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full" style={{ backgroundColor: barColor }}></span>
                      {item.name}
                    </span>
                    <span className="text-slate-900 dark:text-white font-black">
                      {showValuation ? currency(item.inventory_value) : '••••••••'} ({pct}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${pct}%` }}
                      transition={{ duration: 0.8, delay: i * 0.1 }}
                      className="h-full rounded-full"
                      style={{ backgroundColor: barColor }}
                    />
                  </div>
                </div>
              );
            }) : <div className="text-xs text-slate-400 italic py-4">No manufacturer valuation data available</div>}
          </div>
        </div>

        {/* Catalog Models Count Distribution */}
        <div className="p-5 rounded-2xl bg-slate-50/60 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/60">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-4 flex items-center justify-between">
            <span>Catalog Device Models</span>
            <span className="text-[10px] text-slate-400 font-normal">Model Variants</span>
          </h3>
          <div className="space-y-3.5 max-h-[260px] overflow-y-auto pr-1">
            {catalogModels.length ? catalogModels.map((item, i) => (
              <div key={item.id || i} className="flex justify-between items-center p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/50 dark:border-slate-800 text-xs shadow-sm">
                <div className="flex items-center gap-2.5">
                  <span className="w-6 h-6 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 font-black text-[10px] flex items-center justify-center">
                    #{i + 1}
                  </span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">{item.name}</span>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 font-extrabold text-[11px] text-slate-700 dark:text-slate-300">
                  {item.products_count || 0} models
                </span>
              </div>
            )) : <div className="text-xs text-slate-400 italic py-4">No catalog models listed</div>}
          </div>
        </div>
      </div>
    </div>
  );
});

// Main Component export
const RedesignedDashboard = React.memo(function RedesignedDashboard({
  role,
  data = {},
  dashboardWarehouseStock = 0,
  dashboardShopCount = 0,
  lowStockAlerts = [],
  dashboardBranchPerformance = [],
  currency,
  productName,
  joinUniqueText,
  setSelectedProductDetails,
  setActivePage,
  saleInProgress,
  editingProduct,
  onAddProduct,
  onCreateSale,
  onImportStock,
  globalSearch = '',
  setGlobalSearch = () => {},
  globalSearchFocused = false,
  setGlobalSearchFocused = () => {},
  globalSearchResults = [],
  handleGlobalSearchSelect = () => {},
  hydrateGlobalSearch = () => {},
  closeGlobalSearch = () => {},
  isSearchingProducts = false,
}) {
  const [timeframe, setTimeframe] = useState('Yearly');
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButton = useRef(null);

  // Always scroll to top when Dashboard is opened/mounted
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    const mainContainer = document.querySelector('main') || document.querySelector('.main-content') || document.documentElement;
    if (mainContainer && mainContainer.scrollTop > 0) mainContainer.scrollTop = 0;
  }, []);

  const owner = role === 'superadmin';
  const staff = owner || role === 'shopkeeper' || role === 'admin';
  const totals = data.dashboard?.totals || {};
  const orders = Number(totals.today_orders || 0);
  const alerts = data.dashboard?.lowStockCount ?? lowStockAlerts.length;
  const shortcuts = [
    ['Customers', Users, () => setActivePage('customers')],
    ...(owner ? [
      ['Supplier import', UploadCloud, onImportStock],
      ['Manufacturing brands', Tag, () => setActivePage('manufacturing-brands')],
      ['Reports', FileText, () => setActivePage('reports')],
      ['Branches', Store, () => setActivePage('shops')],
    ] : [
      ['Order stock', PackagePlus, () => setActivePage('order-stock')],
      ['Inward bills', ReceiptText, () => setActivePage('warehouse-bills')],
    ]),
  ];
  const metrics = [
    {
      page: 'sales', label: 'Sales today', icon: ShoppingBag, tone: 'bg-teal-500/10 text-teal-700 dark:text-teal-300',
      value: currency(totals.today_sales || 0),
      detail: formatCount.format(orders) + (orders === 1 ? ' order' : ' orders'),
    },
    {
      page: 'payments', label: 'Pending dues', icon: CreditCard, tone: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
      value: currency(totals.pending_payments || 0), detail: 'Customer balances',
    },
    {
      page: 'stock', label: 'Total stock', icon: Package, tone: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
      value: formatCount.format(totals.total_stock || 0) + ' pcs',
      detail: owner ? formatCount.format(dashboardWarehouseStock) + ' in warehouse' : 'Available at this branch',
    },
    {
      page: 'low-stock', label: 'Low stock', icon: AlertTriangle,
      tone: alerts ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300' : 'bg-slate-500/10 text-slate-500',
      value: formatCount.format(alerts) + (alerts === 1 ? ' alert' : ' alerts'),
      detail: owner ? 'Across all locations' : 'At this branch',
    },
  ];

  return (
    <div className="min-w-0 space-y-4 pb-8">
      <div className="relative z-30 flex flex-col gap-3 lg:flex-row lg:items-center">
        <section className="relative z-30 min-w-0 lg:flex-1" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) closeGlobalSearch();
        }}>
          <div className="flex h-12 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 shadow-sm transition focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20 dark:border-slate-700 dark:bg-slate-900">
            {isSearchingProducts ? (
              <Loader2 className="w-5 h-5 text-teal-600 dark:text-teal-400 animate-spin shrink-0" />
            ) : (
              <Search className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" />
            )}
            <input
              id="dashboard-global-search"
              aria-label="Search models, brands or customers"
              type="text"
              className="w-full bg-transparent text-sm sm:text-base font-semibold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 placeholder:font-normal focus:outline-hidden"
              placeholder="Search models, brands or customers"
              value={globalSearch}
              onFocus={() => {
                setGlobalSearchFocused(true);
                hydrateGlobalSearch();
              }}
              onChange={(e) => {
                setGlobalSearch(e.target.value);
                setGlobalSearchFocused(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && globalSearchResults.length > 0) {
                  e.preventDefault();
                  handleGlobalSearchSelect(globalSearchResults[0]);
                } else if (e.key === 'Escape') {
                  setGlobalSearchFocused(false);
                }
              }}
            />
            {globalSearch ? (
              <button
                type="button"
                className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors shrink-0 cursor-pointer"
                aria-label="Clear search"
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setGlobalSearch('');
                  setGlobalSearchFocused(false);
                  const el = document.getElementById('dashboard-global-search');
                  if (el) el.focus();
                }}
              >
                <X className="w-4 h-4" />
              </button>
            ) : (
              <kbd className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-extrabold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 rounded-lg shadow-2xs select-none pointer-events-none shrink-0">
                Ctrl K
              </kbd>
            )}
          </div>

          {/* SEARCH RESULTS POPOVER */}
          <AnimatePresence>
            {globalSearchFocused && globalSearch && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.99 }}
                transition={{ duration: 0.16 }}
                className="absolute left-0 right-0 top-full mt-2 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border border-slate-200 dark:border-slate-800 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden z-50 max-h-[480px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60 p-2"
              >
                {globalSearchResults.length > 0 ? (
                  globalSearchResults.map((result, index) => {
                    const ResultIcon = result.icon || Smartphone;
                    return (
                      <button
                        key={`${result.kind}-${result.item?.id || result.title}-${index}`}
                        type="button"
                        className="w-full flex items-center justify-between gap-3 p-3 sm:p-3.5 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors text-left group cursor-pointer"
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => handleGlobalSearchSelect(result)}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                            result.kind === 'product' ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400 border border-teal-200/50 dark:border-teal-800/50' :
                            result.kind === 'brand' ? 'bg-purple-50 dark:bg-purple-950/60 text-purple-600 dark:text-purple-400 border border-purple-200/50 dark:border-purple-800/50' :
                            result.kind === 'customer' ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 border border-rose-200/50 dark:border-rose-800/50' :
                            result.kind === 'sale' ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border border-blue-200/50 dark:border-blue-800/50' :
                            'bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-200/50 dark:border-amber-800/50'
                          }`}>
                            <ResultIcon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <strong className="block text-sm font-bold text-slate-800 dark:text-slate-100 group-hover:text-teal-600 dark:group-hover:text-teal-400 truncate">
                              {result.title}
                            </strong>
                            <span className="block text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {result.meta}
                            </span>
                          </div>
                        </div>
                        <span className="shrink-0 px-2.5 py-1 rounded-full text-[10px] font-extrabold tracking-wider uppercase bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200/60 dark:border-slate-700/60">
                          {result.type}
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <div role="status" className="flex flex-col items-center justify-center py-8 text-center text-slate-400">
                    <Search className="w-8 h-8 stroke-[1.5] mb-2 opacity-50" />
                    <p className="text-sm font-semibold">{isSearchingProducts ? 'Searching...' : 'No matching records found'}</p>
                    {!isSearchingProducts && <p className="mt-1 text-xs text-slate-500">Try a shorter model name or a customer phone number.</p>}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {staff && (
          <div className="ps-shortcuts flex flex-wrap items-center gap-2">
            <button type="button" onClick={onCreateSale}
              className="inline-flex h-12 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-teal-700 px-3 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800 sm:px-5 lg:flex-none">
              {saleInProgress ? <ReceiptText size={17} /> : <Plus size={17} />}
              {saleInProgress ? 'Resume sale' : 'Create sale'}
            </button>
            {owner && (
              <button type="button" onClick={onAddProduct}
                className="inline-flex h-12 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 shadow-sm transition hover:border-teal-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:px-4 lg:flex-none">
                <PackagePlus size={17} className="hidden sm:block" />
                {editingProduct ? 'Edit product' : 'Add product'}
              </button>
            )}
            <div className="relative" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMoreOpen(false);
            }} onKeyDown={event => {
              if (event.key === 'Escape') {
                setMoreOpen(false);
                moreButton.current?.focus();
              }
            }}>
              <button type="button" ref={moreButton} aria-expanded={moreOpen} aria-label="More actions"
                onClick={() => setMoreOpen(open => !open)}
                className="flex h-12 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm hover:border-teal-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                <span className="hidden sm:inline">More</span><ChevronDown size={18} />
              </button>
              {moreOpen && (
                <div className="absolute right-0 top-full mt-2 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                  {shortcuts.map(([label, Icon, action]) => (
                    <button type="button" key={label} onClick={() => { setMoreOpen(false); action(); }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left text-sm font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800">
                      <Icon size={16} className="text-teal-600 dark:text-teal-400" />{label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {staff && (
        <section aria-label="Business overview" className="grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
          {metrics.map(({ page, label, icon: Icon, tone, value, detail }) => (
            <button key={page} type="button" onClick={() => setActivePage(page)}
              className="group min-w-0 rounded-2xl border border-slate-200/80 bg-white p-3 text-left shadow-sm transition hover:border-teal-400 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 sm:p-5">
              <span className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 sm:text-sm">
                <span className={'rounded-lg p-1.5 sm:p-2 ' + tone}><Icon size={16} /></span>
                {label}
                <ArrowUpRight size={16} className="ml-auto hidden text-slate-400 group-hover:text-teal-600 sm:block" />
              </span>
              <strong className="mt-3 block text-base font-bold tabular-nums tracking-tight text-slate-950 [overflow-wrap:anywhere] min-[400px]:text-lg dark:text-white sm:text-2xl 2xl:text-3xl">{value}</strong>
              <span className="mt-1 block text-xs font-medium text-slate-500 dark:text-slate-400">{detail}</span>
            </button>
          ))}
        </section>
      )}

      <SalesOverviewChart
        timeframe={timeframe}
        setTimeframe={setTimeframe}
        currency={currency}
        salesOverview={data.dashboard?.salesOverview}
        monthlyComparison={data.dashboard?.monthlyComparison}
        yearlyComparison={data.dashboard?.yearlyComparison}
      />

      {staff && (
        <div className="flex flex-wrap justify-end gap-x-6 gap-y-2 px-1 text-sm text-slate-600 dark:text-slate-300">
          <span>Sales this month <strong className="ml-1">{currency(totals.month_sales || 0)}</strong></span>
          <span>All-time sales <strong className="ml-1">{currency(totals.all_time_sales || 0)}</strong></span>
        </div>
      )}

      {role === 'superadmin' && data.dashboard?.mfgBrandStats && (
        <ManufacturingBrandAnalyticsHub
          mfgStats={data.dashboard.mfgBrandStats}
          currency={currency}
        />
      )}

      {staff && (
        <div className={owner ? 'grid grid-cols-1 lg:grid-cols-2 gap-4' : ''}>
          {owner && (
            <section className="bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
                <div>
                  <h3 className="text-lg font-black text-slate-800 dark:text-white">Branch performance ({dashboardShopCount})</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setActivePage('shops')}
                  className="text-xs font-bold text-teal-600 hover:text-teal-700 dark:text-teal-400 flex items-center gap-1"
                >
                  View Shops <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
                {dashboardBranchPerformance.length ? (
                  dashboardBranchPerformance.map((shop) => (
                    <div
                      key={shop.id}
                      className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/60 dark:border-slate-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all hover:border-teal-500/40"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400 flex items-center justify-center font-bold">
                          <Store className="w-5 h-5" />
                        </div>
                        <div>
                          <strong className="text-sm font-black text-slate-800 dark:text-white block">{shop.name}</strong>
                          <span className="text-xs text-slate-400 font-bold block">{shop.area}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-4 text-xs font-bold">
                        <div className="text-right">
                          <span className="text-xs text-slate-500 dark:text-slate-400 block">Stock</span>
                          <span className="text-slate-900 dark:text-white font-extrabold">{shop.stock} pcs</span>
                        </div>
                        <div className="text-right border-l border-slate-200 dark:border-slate-700 pl-4">
                          <span className="text-xs text-slate-500 dark:text-slate-400 block">Sales Today</span>
                          <span className="text-teal-600 dark:text-teal-400 font-black">{currency(shop.sales_today)}</span>
                        </div>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="p-8 text-center bg-slate-50 dark:bg-slate-800/30 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
                    <Store className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-xs font-bold text-slate-500">No branch shops registered yet</p>
                    <button
                      type="button"
                      onClick={() => setActivePage('shops')}
                      className="mt-3 px-3.5 py-1.5 rounded-xl bg-teal-600 text-white font-bold text-xs"
                    >
                      + Add First Branch
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Low Stock Alert Cards Widget */}
          <section className="bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-black text-slate-800 dark:text-white">Low stock preview</h3>
              </div>
              <button
                type="button"
                onClick={() => setActivePage('low-stock')}
                className="text-xs font-bold text-rose-600 hover:text-rose-700 dark:text-rose-400 flex items-center gap-1 cursor-pointer"
              >
                View all <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
              {lowStockAlerts.length ? (
                lowStockAlerts.map((item) => {
                  const isCritical = Number(item.quantity) <= 2;
                  return (
                    <div
                      key={item.id}
                      className={`p-3 rounded-2xl border transition-all flex flex-wrap items-center justify-between gap-3 ${
                        isCritical
                          ? 'bg-rose-50/60 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900/60'
                          : 'bg-amber-50/60 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/60'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 font-bold ${
                          isCritical ? 'bg-rose-500 text-white' : 'bg-amber-500 text-white'
                        }`}>
                          <AlertTriangle className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <strong className="text-xs font-black text-slate-900 dark:text-white truncate block">
                            {productName(item)}
                          </strong>
                          <span className="text-[11px] text-slate-500 font-bold block truncate">
                            {joinUniqueText([item.shop_name, item.brand], 'Standard Model')}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className={`px-2.5 py-1 rounded-full text-[11px] font-black ${
                          isCritical ? 'bg-rose-200 text-rose-800' : 'bg-amber-200 text-amber-800'
                        }`}>
                          {item.quantity} left
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const prod = data.products?.find(p => Number(p.id) === Number(item.product_id));
                            setSelectedProductDetails(prod || { ...item, id: item.product_id });
                          }}
                          className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs shadow-xs hover:bg-slate-50"
                        >
                          Details
                        </button>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="p-8 text-center bg-slate-50 dark:bg-slate-800/30 rounded-2xl border border-dashed border-slate-200 dark:border-slate-700">
                  <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
                  <p className="text-xs font-bold text-slate-600 dark:text-slate-300">No low stock alerts to preview</p>
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
});

export default RedesignedDashboard;
