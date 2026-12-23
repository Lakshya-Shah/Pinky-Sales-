import React, { useState } from 'react';
import { ArrowUpRight, Download, Pencil, Search } from 'lucide-react';

export function ProductPanel({ label, onDismiss, children }) {
  const dialog = React.useRef(null);
  React.useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} className="ps-product-panel" aria-label={label}
      onCancel={e => { e.preventDefault(); onDismiss(); }}
      onClick={e => { if (e.target === e.currentTarget) onDismiss(); }}>
      <div className="ps-panel-content">
        <header className="ps-toolbar">
          <strong>{label}</strong>
          <button type="button" className="ps-link" onClick={onDismiss}>Close ×</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}


export function FilterTabs({ label, options, selected, onSelect }) {
  return (
    <div className="ps-tabs" role="group" aria-label={label}>
      {options.map(([key, text, count]) => (
        <button type="button" key={key} aria-pressed={key === selected} onClick={() => onSelect(key)}>
          {text}{count != null && <span>{Number(count).toLocaleString('en-IN')}</span>}
        </button>
      ))}
    </div>
  );
}

const categories = [['prices', 'All prices'], ['tools', 'Tools'], ['spares', 'Spares'],
  ['battery', 'Batteries'], ['oca-glass', 'OCA glass'], ['other-category', 'Other']];

export function PageLinks({ active, onSelect, showPrices }) {
  return (
    <nav className="ps-links" aria-label="Product categories">
      {categories.slice(showPrices ? 0 : 1).map(([key, label]) => (
        <button type="button" key={key} aria-current={active === key ? 'page' : undefined} onClick={() => onSelect(key)}>{label}</button>
      ))}
    </nav>
  );
}

export function PriceEditor({ product, priceLabel, onSave }) {
  const [value, setValue] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const price = product.sale_price ?? product.retail_price;
  const id = product.product_id || product.id;
  const ids = new Set((product._consolidated_product_ids || []).map(String));
  if (!onSave || !id || ids.size > 1) return <strong className="ps-price">{priceLabel(price)}</strong>;
  const close = () => { setError(''); setValue(null); };
  async function save(e) {
    e.preventDefault();
    if (busy || !e.currentTarget.checkValidity()) return;
    if (Number(value) === Number(price)) return close();
    setBusy(true);
    try {
      await onSave(id, Number(value));
      close();
    } catch (err) {
      setError(err.message || 'Price could not be saved');
    } finally {
      setBusy(false);
    }
  }
  return value === null ? (
    <button type="button" className="ps-link ps-price" title="Edit selling price"
      aria-label={'Edit selling price for ' + (product.short_name || product.name) + ', ' + priceLabel(price)}
      onClick={() => setValue(String(price ?? ''))}>{priceLabel(price)} <Pencil size={13} /></button>
  ) : (
    <form className="ps-editor" onSubmit={save} onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape' && !busy) close();
    }}>
      <input autoFocus required aria-label="New selling price in rupees" type="number" min="0.01" step="0.01" value={value}
        disabled={busy} onChange={e => setValue(e.target.value)} />
      <small>Updates selling, retail and official prices.</small>
      <div><button className="ps-link" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" disabled={busy} onClick={close}>Cancel</button></div>
      {error && <small className="text-rose-700" role="alert">{error}</small>}
    </form>
  );
}

function auditDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
}

export function ReportWorkspace({ reports, currency, onInspect, onClear }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const shops = reports.pendingByShop || [];
  const max = Math.max(1, ...shops.map(shop => Number(shop.pending)));
  const rows = (reports.auditRows || []).filter(row => {
    const day = auditDate(row.created_at);
    return (!from || day >= from) && (!to || (day && day <= to)) &&
      [row.actor_name, row.action, row.details].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  });
  async function download() {
    try {
      setError('');
      const XLSX = await import('xlsx');
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['Location', 'Current dues (INR)'], ...shops.map(s => [s.shop_name, Number(s.pending)]),
      ]), 'Current dues');
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ['Date (IST)', 'Staff', 'Action', 'Details'], ...rows.map(r => [auditDate(r.created_at), r.actor_name, r.action, String(r.details ?? '')]),
      ]), 'Filtered recent activity');
      XLSX.writeFile(book, 'Pinky-Sales-report.xlsx');
    } catch { setError('Unable to export the report. Please try again.'); }
  }
  return (
    <section className="ps-report">
      <article className="ps-panel">
        <div className="ps-toolbar"><h2>Outstanding by location</h2>
          <button type="button" className="soft" onClick={download}><Download size={15} /> Export Excel</button></div>
        <strong className="ps-total">{currency(shops.reduce((n, s) => n + Number(s.pending), 0))}</strong>
        <p>Current balances · Select a location to review collections</p>
        {error && <p role="alert">{error}</p>}
        {shops.map(s => (
          <button type="button" key={s.shop_id} className="ps-bar" onClick={() => onInspect(s.shop_id)}>
            <span>{s.shop_name}</span><strong>{currency(s.pending)} <ArrowUpRight size={14} /></strong>
            <span className="ps-track"><span style={{ width: Number(s.pending) * 100 / max + '%' }} /></span>
          </button>
        ))}
        {!shops.length && <p>No locations in this view.</p>}
      </article>
      <article className="ps-panel">
        <div className="ps-toolbar"><h2>Recent activity</h2><span role="status">{rows.length} of {(reports.auditRows || []).length}</span></div>
        <p>Search the latest 25 entries. Date filters apply to activity only.</p>
        <div className="ps-toolbar ps-audit-filters">
          <label className="ps-search"><Search size={16} /><input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Find action or staff" aria-label="Search recent activity" /></label>
          <label>From<input type="date" max={to || undefined} value={from} onChange={e => setFrom(e.target.value)} /></label>
          <label>To<input type="date" min={from || undefined} value={to} onChange={e => setTo(e.target.value)} /></label>
          <button type="button" className="ps-link" onClick={() => { setFrom(''); setTo(''); setQuery(''); }}>Reset</button>
        </div>
        <div className="ps-activity">
          {rows.map(r => <div key={r.id}><strong>{r.action}</strong><small>{r.actor_name} · {auditDate(r.created_at)}</small><p>{r.details}</p></div>)}
          {!rows.length && <p>No recent activity matches these filters.</p>}
        </div>
        {onClear && <details className="ps-disclosure"><summary>Admin actions</summary>
          <p>This clears the complete audit history, including entries outside the current filters.</p>
          <button className="soft danger" type="button" onClick={onClear}>Clear all logs</button></details>}
      </article>
    </section>
  );
}
