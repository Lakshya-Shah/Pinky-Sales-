import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  FileText,
  Search,
  RefreshCw,
  Download,
  Eye,
  CheckCircle2,
  Clock,
  AlertCircle,
  Building2,
  ReceiptText,
  Package,
  Layers,
  IndianRupee,
  ChevronRight,
  X,
  Truck
} from 'lucide-react';

const defaultFormatDateDMY = (dateStr) => {
  if (!dateStr) return '—';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  } catch {
    return String(dateStr);
  }
};

export default function WarehouseBillsPage({
  session,
  role = 'shopkeeper',
  shopId: initialShopId,
  shops = [],
  warehouse,
  customers = [],
  findBestMatchingBranchCustomer,
  api,
  setGlobalToast,
  printTaxInvoicePDF,
  formatDateDMY = defaultFormatDateDMY,
}) {
  const isSuperAdmin = role === 'superadmin';
  const branchShops = useMemo(() => shops.filter((s) => s.location_type !== 'warehouse'), [shops]);

  const defaultShopId = useMemo(() => {
    if (!isSuperAdmin && session?.shop_id) return String(session.shop_id);
    if (branchShops.some(shop => String(shop.id) === String(initialShopId))) return String(initialShopId);
    return branchShops[0]?.id ? String(branchShops[0].id) : '';
  }, [isSuperAdmin, session?.shop_id, initialShopId, branchShops]);

  const [selectedShopId, setSelectedShopId] = useState(defaultShopId);
  const [bills, setBills] = useState([]);
  const [summary, setSummary] = useState(null);
  const [shopInfo, setShopInfo] = useState(null);
  const [customerInfo, setCustomerInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'unpaid' | 'paid'
  const [inspectingBill, setInspectingBill] = useState(null);

  const [loadError, setLoadError] = useState('');
  const request = React.useRef(0);
  const [hasLoaded, setHasLoaded] = useState(false);
  useEffect(() => { setSelectedShopId(defaultShopId); }, [defaultShopId]);

  const matchedCustomer = useMemo(() => {
    const targetShop = shops.find((s) => String(s.id) === String(selectedShopId))
      || (session?.shop_id && shops.find((s) => String(s.id) === String(session.shop_id)));
    if (!targetShop) return null;
    if (typeof findBestMatchingBranchCustomer === 'function' && Array.isArray(customers) && customers.length > 0) {
      return findBestMatchingBranchCustomer(targetShop, customers);
    }
    if (targetShop.customer_id && Array.isArray(customers)) {
      const direct = customers.find((c) => String(c.id) === String(targetShop.customer_id));
      if (direct) return direct;
    }
    return null;
  }, [selectedShopId, session?.shop_id, shops, customers, findBestMatchingBranchCustomer]);

  const fetchWarehouseBills = useCallback(async () => {
    const targetId = isSuperAdmin ? selectedShopId : (session?.shop_id || selectedShopId);
    const id = ++request.current;
    setLoadError('');
    setHasLoaded(false);
    setInspectingBill(null);
    setShopInfo(null);
    setCustomerInfo(null);
    setBills([]);
    setSummary(null);
    if (!targetId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const custQuery = matchedCustomer?.id ? `&customerId=${matchedCustomer.id}` : '';
      const endpoint = isSuperAdmin 
        ? `/shops/${targetId}/warehouse-bills?t=${Date.now()}${custQuery}`
        : `/warehouse-bills/my-branch?shopId=${targetId}${custQuery}`;
      let res = await api(endpoint).catch(() => null);

      if (!res) {
        // Fallback to direct shops endpoint
        res = await api(`/shops/${targetId}/warehouse-bills?t=${Date.now()}${custQuery}`).catch(() => null);
      }

      if (id !== request.current) return;
      if (!Array.isArray(res?.bills)) throw new Error('Warehouse bills are unavailable. Retry to load this branch.');
      setBills(res.bills);
      setSummary(res.summary || null);
      setShopInfo(res.shop || null);
      setCustomerInfo(res.customer || null);
      setHasLoaded(true);
    } catch (err) {
      if (id === request.current) setLoadError(err.message || 'Cannot load warehouse bills.');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [isSuperAdmin, selectedShopId, session?.shop_id, matchedCustomer?.id, api]);

  useEffect(() => {
    fetchWarehouseBills();
    return () => { request.current++; };
  }, [fetchWarehouseBills]);

  // Filter bills
  const filteredBills = useMemo(() => {
    return bills.filter((b) => {
      const invNo = String(b.invoice_number || b.invoice_no || `INV-${b.id}`).toLowerCase();
      const dateStr = String(b.invoice_date || b.sale_date || '').toLowerCase();
      const itemsList = Array.isArray(b.items) ? b.items : [];
      const itemNames = itemsList.map((it) => String(it.name || it.product_name || '').toLowerCase()).join(' ');

      const matchesSearch = !search || invNo.includes(search.toLowerCase()) || dateStr.includes(search.toLowerCase()) || itemNames.includes(search.toLowerCase());

      const total = Number(b.current_invoice_total || b.total_amount || 0);
      const paid = Number(b.paid_amount || 0);
      const pending = Number(b.pending_amount !== undefined && b.pending_amount !== null ? b.pending_amount : Math.max(0, total - paid));

      let matchesStatus = true;
      if (statusFilter === 'unpaid') {
        matchesStatus = pending > 0.01;
      } else if (statusFilter === 'paid') {
        matchesStatus = pending <= 0.01;
      }

      return matchesSearch && matchesStatus;
    });
  }, [bills, search, statusFilter]);

  // Derived metrics
  const totalBilled = Number(summary?.total_amount || bills.reduce((sum, b) => sum + Number(b.current_invoice_total || b.total_amount || 0), 0));
  const totalPaid = Number(summary?.total_paid || bills.reduce((sum, b) => sum + Number(b.paid_amount || 0), 0));
  const pendingDue = Number(summary?.pending_due ?? Math.max(0, totalBilled - totalPaid));
  const invoiceCount = bills.length;

  const currentShopName = shopInfo?.name || branchShops.find(s => String(s.id) === String(selectedShopId))?.name || (!isSuperAdmin && session?.shop_name) || 'Branch';

  return (
    <div className="space-y-6">
      {/* 1. Header & Branch Scope Banner */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-3xl p-6 shadow-xl shadow-slate-900/5 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-gradient-to-br from-indigo-500/10 via-purple-500/5 to-transparent rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
        
        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                <Truck className="w-5 h-5" />
              </span>
              <span className="text-xs font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                Inward Stock & Dispatches
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-white">
              Warehouse Bills
            </h1>
            <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Tax invoices and goods received at <strong className="text-slate-800 dark:text-slate-200">{currentShopName}</strong> dispatched from Central Warehouse.
            </p>
          </div>

          <div className="flex items-center gap-3 w-full md:w-auto">
            {isSuperAdmin && branchShops.length > 0 && (
              <div className="relative flex-1 md:w-56">
                <select
                  value={selectedShopId}
                  onChange={(e) => setSelectedShopId(e.target.value)}
                  className="w-full h-11 pl-4 pr-10 text-sm font-bold bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl focus:ring-2 focus:ring-indigo-500 text-slate-800 dark:text-slate-200 transition-all appearance-none cursor-pointer"
                >
                  {branchShops.map((shop) => (
                    <option key={shop.id} value={shop.id}>
                      🏬 {shop.name} {shop.area ? `(${shop.area})` : ''}
                    </option>
                  ))}
                </select>
                <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400 text-xs">
                  ▼
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={fetchWarehouseBills}
              disabled={loading}
              className="h-11 px-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold hover:bg-slate-50 dark:hover:bg-slate-700/60 shadow-sm flex items-center gap-2 transition-all shrink-0"
              title="Refresh warehouse bills"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-indigo-600' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          </div>
        </div>

        {/* Linked Customer Alert Banner */}
        {customerInfo && (
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between text-xs text-slate-500 gap-2">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span>Linked Customer Ledger Account: <strong className="text-slate-700 dark:text-slate-300 font-bold">{customerInfo.name}</strong></span>
              {customerInfo.mobile && <span className="text-slate-400">· {customerInfo.mobile}</span>}
            </div>
            {summary?.opening_balance > 0 && (
              <span className="text-amber-600 dark:text-amber-400 font-bold">
                Opening Balance: ₹{Number(summary.opening_balance).toLocaleString('en-IN')}
              </span>
            )}
          </div>
        )}
      </div>

      {!hasLoaded ? (
        <div className="ps-panel" role={loadError ? 'alert' : 'status'}>
          {loadError || (loading ? 'Loading bills…' : 'Select a branch to view warehouse bills.')}
          {loadError && <button type="button" className="ps-link ml-3" onClick={fetchWarehouseBills}>Retry</button>}
        </div>
      ) : <>
      {/* 2. Metrics Ribbon */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Metric 1: Total Bills */}
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xl shadow-slate-900/5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Invoices</span>
            <span className="p-2 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
              <ReceiptText className="w-4 h-4" />
            </span>
          </div>
          <strong className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white block">
            {invoiceCount}
          </strong>
          <span className="text-[11px] font-bold text-slate-400 block">Warehouse dispatches</span>
        </div>

        {/* Metric 2: Gross Billed */}
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xl shadow-slate-900/5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Total Billed</span>
            <span className="p-2 rounded-2xl bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <IndianRupee className="w-4 h-4" />
            </span>
          </div>
          <strong className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white block">
            ₹{totalBilled.toLocaleString('en-IN')}
          </strong>
          <span className="text-[11px] font-bold text-slate-400 block">Stock dispatched value</span>
        </div>

        {/* Metric 3: Paid / Settled */}
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xl shadow-slate-900/5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Paid / Settled</span>
            <span className="p-2 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4" />
            </span>
          </div>
          <strong className="text-2xl sm:text-3xl font-black text-emerald-600 dark:text-emerald-400 block">
            ₹{totalPaid.toLocaleString('en-IN')}
          </strong>
          <span className="text-[11px] font-bold text-slate-400 block">Payments recorded</span>
        </div>

        {/* Metric 4: Pending Due */}
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-xl shadow-slate-900/5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider text-slate-400">Due to Warehouse</span>
            <span className="p-2 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <Clock className="w-4 h-4" />
            </span>
          </div>
          <strong className="text-2xl sm:text-3xl font-black text-rose-600 dark:text-rose-400 block">
            <button type="button" onClick={() => { setSearch(''); setStatusFilter('unpaid'); }} title="Show unpaid bills">₹{pendingDue.toLocaleString('en-IN')} ↗</button>
          </strong>
          <span className="text-[11px] font-bold text-slate-400 block">Branch outstanding balance</span>
        </div>
      </div>

      {/* 3. Filter & Search Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-3xl p-4 shadow-xl shadow-slate-900/5 flex flex-col sm:flex-row items-center justify-between gap-4">
        {/* Search */}
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search invoice #, product, date..."
            className="w-full h-10 pl-10 pr-4 text-sm bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-medium transition-all"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Status Filters */}
        <div className="flex items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-2xl border border-slate-200/60 dark:border-slate-700/60 w-full sm:w-auto">
          {[
            { id: 'all', label: 'All Bills' },
            { id: 'unpaid', label: 'Pending Due' },
            { id: 'paid', label: 'Settled' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
                  aria-pressed={statusFilter === tab.id}
              className={`flex-1 sm:flex-initial px-4 py-1.5 text-xs font-bold rounded-xl transition-all ${
                statusFilter === tab.id
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 4. Semantic Table for Warehouse Bills */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-3xl shadow-xl shadow-slate-900/5 overflow-hidden">
        {loading && bills.length === 0 ? (
          <div className="py-20 text-center space-y-3">
            <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
            <p className="text-sm font-bold text-slate-500">Loading warehouse bills...</p>
          </div>
        ) : filteredBills.length === 0 ? (
          <div className="py-20 text-center space-y-3 px-4">
            <div className="w-14 h-14 rounded-3xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
              <Truck className="w-7 h-7" />
            </div>
            <h3 className="text-base font-extrabold text-slate-800 dark:text-slate-200">
              No Warehouse Bills Found
            </h3>
            <p className="text-xs text-slate-400 max-w-sm mx-auto">
              {search || statusFilter !== 'all'
                ? 'No bills match your current search and filter criteria.'
                : `No sales/dispatch bills have been created by Central Warehouse for ${currentShopName} yet.`}
            </p>
          </div>
        ) : (
          <div className="ps-scroll">
            <table className="w-full text-left border-collapse min-w-[750px]">
              <thead>
                <tr className="bg-slate-50/80 dark:bg-slate-800/50 border-b border-slate-200/80 dark:border-slate-800 text-[11px] font-black tracking-wider text-slate-400 uppercase">
                  <th className="py-3.5 px-5">Invoice #</th>
                  <th className="py-3.5 px-4">Date</th>
                  <th className="py-3.5 px-4">Items Received</th>
                  <th className="py-3.5 px-4 text-right">Billed Amount</th>
                  <th className="py-3.5 px-4 text-right">Paid</th>
                  <th className="py-3.5 px-4 text-right">Balance Due</th>
                  <th className="py-3.5 px-4 text-center">Status</th>
                  <th className="py-3.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                {filteredBills.map((bill) => {
                  const billTotal = Number(bill.current_invoice_total || bill.total_amount || 0);
                  const billPaid = Number(bill.paid_amount || 0);
                  const billPending = Number(bill.pending_amount !== undefined && bill.pending_amount !== null ? bill.pending_amount : Math.max(0, billTotal - billPaid));
                  const itemsList = Array.isArray(bill.items) ? bill.items : [];
                  const isPaid = billPending <= 0.01;
                  const isPartial = !isPaid && billPaid > 0;

                  return (
                    <tr
                      key={bill.id}
                      className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors group"
                    >
                      {/* Invoice # */}
                      <td className="py-4 px-5 font-bold text-slate-900 dark:text-white">
                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-black text-xs font-mono">
                            {bill.invoice_number || bill.invoice_no || `INV-${String(bill.id).padStart(6, '0')}`}
                          </span>
                        </div>
                      </td>

                      {/* Date */}
                      <td className="py-4 px-4 font-semibold text-slate-600 dark:text-slate-300 text-xs">
                        {formatDateDMY(bill.invoice_date || bill.sale_date)}
                      </td>

                      {/* Items Received */}
                      <td className="py-4 px-4">
                        <button
                          type="button"
                          onClick={() => setInspectingBill(bill)}
                          className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:text-indigo-600 dark:hover:text-indigo-400 group-hover:underline text-left"
                        >
                          <Package className="w-3.5 h-3.5 text-slate-400" />
                          <span>
                            {itemsList.length} {itemsList.length === 1 ? 'item' : 'items'}
                            {itemsList[0]?.name ? ` · ${itemsList[0].name.slice(0, 20)}...` : ''}
                          </span>
                        </button>
                      </td>

                      {/* Billed Amount */}
                      <td className="py-4 px-4 text-right font-black text-slate-900 dark:text-white text-sm">
                        ₹{billTotal.toLocaleString('en-IN')}
                      </td>

                      {/* Paid */}
                      <td className="py-4 px-4 text-right font-bold text-emerald-600 dark:text-emerald-400 text-sm">
                        ₹{billPaid.toLocaleString('en-IN')}
                      </td>

                      {/* Balance Due */}
                      <td className="py-4 px-4 text-right font-black text-sm">
                        {billPending > 0 ? (
                          <span className="text-rose-600 dark:text-rose-400">
                            ₹{billPending.toLocaleString('en-IN')}
                          </span>
                        ) : (
                          <span className="text-slate-400 font-bold">₹0</span>
                        )}
                      </td>

                      {/* Status */}
                      <td className="py-4 px-4 text-center">
                        {isPaid ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            <CheckCircle2 className="w-3 h-3" /> Paid
                          </span>
                        ) : isPartial ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                            <Clock className="w-3 h-3" /> Partial
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                            <AlertCircle className="w-3 h-3" /> Unpaid
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-4 px-5 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setInspectingBill(bill)}
                            className="p-2 rounded-xl text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-slate-800 transition-all"
                            title="View Items & Details"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          {printTaxInvoicePDF && (
                            <button
                              type="button"
                              onClick={() => printTaxInvoicePDF(bill)}
                              className="p-2 rounded-xl text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-slate-800 transition-all"
                              title="Print / Download PDF"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>}

      {/* 5. Detailed Items Modal */}
      <AnimatePresence>
        {inspectingBill && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            >
              {/* Modal Header */}
              <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 font-mono font-bold text-xs">
                      {inspectingBill.invoice_number || inspectingBill.invoice_no || `INV-${inspectingBill.id}`}
                    </span>
                    <span className="text-xs text-slate-400">· {formatDateDMY(inspectingBill.invoice_date || inspectingBill.sale_date)}</span>
                  </div>
                  <h3 className="text-lg font-black text-slate-900 dark:text-white mt-1">
                    Dispatched Items Breakdown
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectingBill(null)}
                  className="p-2 rounded-2xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body: Items List */}
              <div className="p-6 overflow-y-auto space-y-4 flex-1">
                <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-black uppercase tracking-wider text-slate-400">
                        <th className="py-2.5 px-4">Item & Variant</th>
                        <th className="py-2.5 px-3 text-center">Qty</th>
                        <th className="py-2.5 px-3 text-right">Rate</th>
                        <th className="py-2.5 px-4 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(Array.isArray(inspectingBill.items) ? inspectingBill.items : []).map((it, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4">
                            <strong className="text-slate-900 dark:text-white font-bold block">
                              {it.name || it.product_name || 'Item'}
                            </strong>
                            <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
                              {it.category && <span>{it.category}</span>}
                              {it.brand && <span>· {it.brand}</span>}
                              {it.colour && <span className="font-semibold text-slate-600 dark:text-slate-300">· {it.colour}</span>}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-center font-black text-slate-800 dark:text-slate-200">
                            {it.quantity}
                          </td>
                          <td className="py-3 px-3 text-right font-medium text-slate-600 dark:text-slate-400">
                            ₹{Number(it.unit_price || 0).toLocaleString('en-IN')}
                          </td>
                          <td className="py-3 px-4 text-right font-black text-slate-900 dark:text-white">
                            ₹{Number(it.total_price || 0).toLocaleString('en-IN')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {inspectingBill.notes && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/60 dark:border-slate-800 text-xs">
                    <span className="font-bold text-slate-500 block mb-0.5">Notes & Remarks:</span>
                    <p className="text-slate-700 dark:text-slate-300">{inspectingBill.notes}</p>
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="p-4 bg-slate-50 dark:bg-slate-800/50 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <span className="text-xs text-slate-400 block font-medium">Invoice Total</span>
                  <strong className="text-lg font-black text-slate-900 dark:text-white">
                    ₹{Number(inspectingBill.total_amount || 0).toLocaleString('en-IN')}
                  </strong>
                </div>

                <div className="flex items-center gap-2">
                  {printTaxInvoicePDF && (
                    <button
                      type="button"
                      onClick={() => printTaxInvoicePDF(inspectingBill)}
                      className="px-4 py-2 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md shadow-indigo-600/20 flex items-center gap-2 transition-all"
                    >
                      <Download className="w-4 h-4" /> Print / Download Tax Invoice
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectingBill(null)}
                    className="px-4 py-2 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs hover:bg-slate-50 transition-all"
                  >
                    Close
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
