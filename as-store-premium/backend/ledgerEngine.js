/**
 * ledgerEngine.js — Party ledger + AR/AP aging query engine
 *
 * No GST. All amounts are net (quantity * unit_price - discount_amount).
 *
 * Functions return plain arrays/objects — they never touch res/req.
 * Import and call inside route handlers.
 *
 * Usage:
 *   import { getCustomerLedger, getARAgingReport } from './ledgerEngine.js';
 */

import { allRecords, getRecord, runTransaction } from './database.js';

// ─── Internal helper ──────────────────────────────────────────────────────────

const money = (value) => Math.round(Number(value || 0) * 100) / 100;

function isoDate(d) {
  if (!d) return null;
  const s = String(d).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function toDateKey(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.slice(0, 10);
  if (d instanceof Date) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  return String(d).slice(0, 10);
}


// ─── Customer Party Ledger ────────────────────────────────────────────────────

/**
 * Returns a date-filtered customer party ledger as an array of transaction rows
 * with a running balance computed in the database via a window function.
 *
 * The ledger is built from three sources (no live journal_entries dependency —
 * works even before backfill):
 *   1. Opening balance (seed row)
 *   2. Sales (invoices) — positive debit entries
 *   3. Payments — negative credit entries
 *   4. Credit note redemptions — negative credit entries
 *
 * @param {number} customerId
 * @param {number|null} shopId
 * @param {{ from?: string, to?: string }} options  - ISO date strings
 * @returns {Promise<{ opening_balance: number, rows: LedgerRow[], closing_balance: number }>}
 */
function formatIndianCurrency(val) {
  const num = Number(val || 0);
  return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Returns a date-filtered customer party ledger as an array of transaction rows
 * with a running balance computed dynamically.
 *
 * Sources:
 *   1. Immutable Opening Balance seed row (with real customer opening_balance_date)
 *   2. Sales Invoices (debit: customer owes more)
 *   3. Customer Payments (credit: customer paid, showing allocation breakdown)
 *   4. Payment Reversals (debit: offset reversed payment, maintaining full audit trail)
 *   5. Credit Note Redemptions (credit: reduces debt)
 *
 * @param {number} customerId
 * @param {number|null} shopId
 * @param {{ from?: string, to?: string }} options
 * @returns {Promise<{ customer: object, opening_balance: number, rows: LedgerRow[], closing_balance: number, advance_balance: number }>}
 */
export async function getCustomerLedger(customerId, shopId, { from, to } = {}) {
  const fromDate = isoDate(from);
  const toDate   = isoDate(to);

  // Fetch customer
  const customer = await getRecord(
    `SELECT id, name, mobile, address, 
            COALESCE(opening_balance, 0) AS opening_balance,
            COALESCE(opening_balance_date, created_at::date, CURRENT_DATE) AS opening_balance_date,
            COALESCE(advance_balance, 0) AS advance_balance
     FROM customers WHERE id = ?`,
    [customerId]
  );
  if (!customer) throw Object.assign(new Error('Customer not found.'), { status: 404 });

  const openingBal = money(customer.opening_balance);

  // Fetch all transactions for this customer
  const rawRows = await fetchCustomerLedgerTransactions(customerId, shopId);

  // Compute running balance across all chronological transactions
  let currentBal = 0;
  const processedRows = [];

  for (const r of rawRows) {
    const dr = money(r.debit_amount);
    const cr = money(r.credit_amount);
    currentBal = money(currentBal + dr - cr);

    processedRows.push({
      id:              r.id,
      entry_date:      toDateKey(r.entry_date),
      created_at:      r.created_at,
      ref_no:          r.ref_no,
      entry_type:      r.entry_type,
      description:     r.description,
      allocation_breakdown: r.allocation_breakdown || null,
      debit:           dr,
      credit:          cr,
      running_balance: currentBal,
      reversed:        Boolean(r.reversed),
      reversed_at:     r.reversed_at || null,
    });
  }

  // Handle date filters: if fromDate or toDate specified
  let displayRows = processedRows;
  if (fromDate || toDate) {
    let preBalance = 0;
    const filtered = [];

    for (const row of processedRows) {
      const d = toDateKey(row.entry_date);
      if (fromDate && d < fromDate) {
        preBalance = row.running_balance;
      } else if (toDate && d > toDate) {
        // Excluded after toDate
      } else {
        filtered.push(row);
      }
    }

    if (fromDate && preBalance !== 0) {
      displayRows = [
        {
          id: 'b-fwd',
          entry_date: fromDate,
          created_at: fromDate + 'T00:00:00Z',
          ref_no: 'BAL-FWD',
          entry_type: 'opening_balance',
          description: `Balance Brought Forward as of ${fromDate}`,
          debit: preBalance > 0 ? preBalance : 0.00,
          credit: preBalance < 0 ? Math.abs(preBalance) : 0.00,
          running_balance: preBalance,
          reversed: false,
        },
        ...filtered,
      ];
    } else {
      displayRows = filtered;
    }
  }

  const closingBalance = processedRows.length
    ? money(processedRows[processedRows.length - 1].running_balance)
    : openingBal;

  return {
    customer,
    opening_balance: openingBal,
    advance_balance: money(customer.advance_balance),
    rows: displayRows,
    closing_balance: closingBalance,
  };
}

/**
 * Fetches all ledger component rows for a customer, including allocation breakdown strings
 * and reversal entries.
 */
async function fetchCustomerLedgerTransactions(customerId, shopId) {
  const shopCondSales = shopId ? 'AND s.shop_id = ?' : '';
  const shopCondPayments = shopId ? 'AND pm.shop_id = ?' : '';
  const shopCondCn = shopId ? 'AND cn.shop_id = ?' : '';

  // 1. Immutable Opening Balance seed row (from ledger_entries or customers)
  const cust = await getRecord(
    `SELECT id, COALESCE(opening_balance, 0) AS ob, 
            COALESCE(opening_balance_date, created_at::date, CURRENT_DATE) AS ob_date,
            created_at
     FROM customers WHERE id = ?`,
    [customerId]
  );

  const leOb = await getRecord(
    `SELECT id, debit, credit, entry_date, ref_no, description, created_at 
     FROM ledger_entries 
     WHERE customer_id = ? AND entry_type = 'OPENING_BALANCE' 
     ORDER BY id ASC LIMIT 1`,
    [customerId]
  );

  const obRows = [];
  let rawOb = 0;
  if (leOb) {
    if (Number(leOb.debit) > 0) rawOb = Number(leOb.debit);
    else if (Number(leOb.credit) > 0) rawOb = -Number(leOb.credit);
    else rawOb = Number(cust?.ob || 0);
  } else {
    rawOb = Number(cust?.ob || 0);
  }
  const obAmount = money(rawOb);

  if (obAmount !== 0) {
    // Ensure Opening Balance date precedes or equals the earliest transaction date
    const earliestTx = await getRecord(
      `SELECT MIN(LEAST(
         COALESCE(s.invoice_date::date, s.sale_date::date, s.created_at::date),
         COALESCE((SELECT MIN(pm.payment_date::date) FROM payments pm WHERE pm.customer_id = ?), CURRENT_DATE)
       )) AS earliest_date FROM sales s WHERE s.customer_id = ?`,
      [customerId, customerId]
    );

    let effectiveObDate = toDateKey(leOb?.entry_date || cust?.ob_date);
    if (earliestTx?.earliest_date) {
      const edStr = toDateKey(earliestTx.earliest_date);
      const obStr = toDateKey(effectiveObDate);
      if (edStr && obStr && edStr < obStr) {
        effectiveObDate = edStr;
      }
    }

    obRows.push({
      id: leOb?.id || cust?.id || customerId,
      entry_date: effectiveObDate,
      created_at: '1970-01-01T00:00:00Z', // Guarantees opening balance precedes same-day tx
      ref_no: leOb?.ref_no || ('OB-' + String(customerId).padStart(6, '0')),
      entry_type: 'opening_balance',
      description: leOb?.description || (obAmount < 0 ? 'Opening Balance (Advance Credit)' : 'Opening Balance'),
      allocation_breakdown: null,
      debit_amount: obAmount > 0 ? obAmount : 0.00,
      credit_amount: obAmount < 0 ? Math.abs(obAmount) : 0.00,
      reversed: false,
      reversed_at: null,
    });
  }

  // Fetch any additional ledger entries (other than OPENING_BALANCE)
  const otherLedgerRecords = await allRecords(
    `SELECT le.id,
            le.entry_date,
            le.created_at,
            le.ref_no,
            le.entry_type,
            le.description,
            le.debit AS debit_amount,
            le.credit AS credit_amount
     FROM ledger_entries le
     WHERE le.customer_id = ? AND le.entry_type != 'OPENING_BALANCE'
     ${shopId ? 'AND le.shop_id = ?' : ''}
     ORDER BY le.entry_date ASC, le.id ASC`,
    shopId ? [customerId, shopId] : [customerId]
  );
  const otherLedgerRows = otherLedgerRecords.map(r => ({
    id: r.id,
    entry_date: r.entry_date,
    created_at: r.created_at,
    ref_no: r.ref_no || `LE-${r.id}`,
    entry_type: String(r.entry_type).toLowerCase(),
    description: r.description || 'Ledger Entry',
    allocation_breakdown: null,
    debit_amount: money(r.debit_amount),
    credit_amount: money(r.credit_amount),
    reversed: false,
    reversed_at: null,
  }));

  // 2. Sales Invoices
  const salesParams = [customerId];
  if (shopId) salesParams.push(shopId);

  const salesRecords = await allRecords(
    `SELECT s.id,
            COALESCE(s.invoice_date::text, s.sale_date::text, s.created_at::date::text) AS entry_date,
            s.created_at,
            COALESCE(s.invoice_number, 'INV-' || LPAD(s.id::text, 6, '0')) AS ref_no,
            'sale' AS entry_type,
            COALESCE('Invoice #' || COALESCE(s.invoice_number, 'INV-' || LPAD(s.id::text, 6, '0')) || ' (' || p.short_name || ')', 'Invoice #' || COALESCE(s.invoice_number, 'INV-' || LPAD(s.id::text, 6, '0'))) AS description,
            COALESCE(NULLIF(s.current_invoice_total, 0), s.total_amount) AS debit_amount,
            0.00::numeric AS credit_amount
     FROM sales s
     LEFT JOIN products p ON p.id = s.product_id
     WHERE s.customer_id = ? ${shopCondSales}`,
    salesParams
  );

  const saleRows = salesRecords.map(s => ({
    id: s.id,
    entry_date: s.entry_date,
    created_at: s.created_at,
    ref_no: s.ref_no,
    entry_type: 'sale',
    description: s.description,
    allocation_breakdown: null,
    debit_amount: money(s.debit_amount),
    credit_amount: 0.00,
    reversed: false,
    reversed_at: null,
  }));

  // 3. Customer Payments & Allocation Breakdowns
  const paymentParams = [customerId];
  if (shopId) paymentParams.push(shopId);

  const paymentRecords = await allRecords(
    `SELECT pm.id,
            COALESCE(pm.payment_date::text, pm.created_at::date::text) AS entry_date,
            pm.created_at,
            COALESCE(pm.payment_number, 'PAY-' || LPAD(pm.id::text, 6, '0')) AS ref_no,
            pm.amount,
            pm.payment_mode,
            pm.reference_number,
            COALESCE(pm.note, pm.notes, '') AS note,
            pm.unallocated_amount,
            pm.reversed_at
     FROM payments pm
     WHERE pm.customer_id = ? AND COALESCE(pm.payment_mode, '') NOT IN ('credit_note', 'store_credit') ${shopCondPayments}`,
    paymentParams
  );

  // Fetch allocations for all payments of this customer
  const allocations = await allRecords(
    `SELECT pa.payment_id,
            pa.allocation_type,
            pa.amount_applied,
            pa.sale_id,
            COALESCE(s.invoice_number, 'INV-' || LPAD(s.id::text, 6, '0')) AS invoice_number
     FROM payment_allocations pa
     LEFT JOIN sales s ON s.id = pa.sale_id
     WHERE pa.customer_id = ? AND pa.reversed_at IS NULL
     ORDER BY pa.id ASC`,
    [customerId]
  );

  const allocMap = new Map();
  for (const a of allocations) {
    if (!allocMap.has(a.payment_id)) allocMap.set(a.payment_id, []);
    allocMap.get(a.payment_id).push(a);
  }

  const paymentRows = [];
  const reversalRows = [];

  for (const pm of paymentRecords) {
    const pAllocs = allocMap.get(pm.id) || [];
    const breakdownParts = [];

    for (const pa of pAllocs) {
      if (pa.allocation_type === 'opening_balance') {
        breakdownParts.push(`Opening Balance: ${formatIndianCurrency(pa.amount_applied)}`);
      } else if (pa.allocation_type === 'invoice') {
        breakdownParts.push(`Invoice #${pa.invoice_number}: ${formatIndianCurrency(pa.amount_applied)}`);
      } else if (pa.allocation_type === 'advance') {
        breakdownParts.push(`Advance Credit: ${formatIndianCurrency(pa.amount_applied)}`);
      }
    }

    if (Number(pm.unallocated_amount) > 0 && !pAllocs.some(a => a.allocation_type === 'advance')) {
      breakdownParts.push(`Advance Credit: ${formatIndianCurrency(pm.unallocated_amount)}`);
    }

    const breakdownStr = breakdownParts.join(', ');

    let desc = `Payment received via ${pm.payment_mode || 'Payment'}`;
    if (pm.reference_number) desc += ` [Ref: ${pm.reference_number}]`;
    if (breakdownStr) desc += ` → ${breakdownStr}`;

    const isReversed = pm.reversed_at !== null;
    if (isReversed) {
      desc += ' [REVERSED]';
    }

    // Original payment row (always visible)
    paymentRows.push({
      id: pm.id,
      entry_date: pm.entry_date,
      created_at: pm.created_at,
      ref_no: pm.ref_no,
      entry_type: 'payment',
      description: desc,
      allocation_breakdown: breakdownStr || null,
      debit_amount: 0.00,
      credit_amount: money(pm.amount),
      reversed: isReversed,
      reversed_at: pm.reversed_at,
      payment_mode: pm.payment_mode,
      reference_number: pm.reference_number,
      note: pm.note,
    });

    // If reversed, insert offsetting reversal row dated at reversal timestamp
    if (isReversed) {
      const revDate = new Date(pm.reversed_at).toISOString().slice(0, 10);
      let revDesc = `Reversal of Payment ${pm.ref_no}`;
      if (pm.reference_number) revDesc += ` [Ref: ${pm.reference_number}]`;

      reversalRows.push({
        id: pm.id + 9000000,
        entry_date: revDate,
        created_at: pm.reversed_at,
        ref_no: 'REV-' + pm.ref_no,
        entry_type: 'reversal',
        description: revDesc,
        allocation_breakdown: null,
        debit_amount: money(pm.amount), // Offsets original credit
        credit_amount: 0.00,
        reversed: false,
        reversed_at: null,
      });
    }
  }

  // 4. Credit Notes
  const cnParams = [customerId];
  if (shopId) cnParams.push(shopId);

  const cnRecords = await allRecords(
    `SELECT cn.id,
            COALESCE(cn.return_date::text, cn.created_at::date::text) AS entry_date,
            cn.created_at,
            cn.credit_note_number AS ref_no,
            'credit_note' AS entry_type,
            CASE 
              WHEN cn.reason IS NOT NULL AND TRIM(cn.reason) != ''
              THEN 'Credit Note #' || cn.credit_note_number || ' (' || TRIM(cn.reason) || ')'
              ELSE 'Credit Note #' || cn.credit_note_number
            END AS description,
            0.00::numeric AS debit_amount,
            cn.amount AS credit_amount
     FROM credit_notes cn
     WHERE cn.customer_id = ? AND cn.status != 'cancelled' ${shopCondCn}`,
    cnParams
  );

  const cnRows = cnRecords.map(c => ({
    id: c.id,
    entry_date: toDateKey(c.entry_date),
    created_at: c.created_at,
    ref_no: c.ref_no,
    entry_type: 'credit_note',
    description: c.description,
    allocation_breakdown: null,
    debit_amount: 0.00,
    credit_amount: money(c.credit_amount),
    reversed: false,
    reversed_at: null,
  }));

  // Combine and sort chronologically
  const allRows = [
    ...obRows,
    ...saleRows,
    ...paymentRows,
    ...reversalRows,
    ...cnRows,
    ...otherLedgerRows,
  ];

  allRows.sort((a, b) => {
    const da = toDateKey(a.entry_date);
    const db = toDateKey(b.entry_date);
    // 1. Entry date ASC
    if (da < db) return -1;
    if (da > db) return 1;

    // 2. Opening balance always precedes any same-day transactions
    if (a.entry_type === 'opening_balance' && b.entry_type !== 'opening_balance') return -1;
    if (b.entry_type === 'opening_balance' && a.entry_type !== 'opening_balance') return 1;

    // 3. Created at ASC
    if (a.created_at && b.created_at) {
      if (a.created_at < b.created_at) return -1;
      if (a.created_at > b.created_at) return 1;
    }

    // 4. Fallback to ID
    return Number(a.id || 0) - Number(b.id || 0);
  });

  return allRows;
}

// ─── Vendor Party Ledger ──────────────────────────────────────────────────────

/**
 * Returns a date-filtered vendor party ledger.
 * Sources: purchase_bills (debit = we owe), payments to vendor (credit), debit notes (credit).
 *
 * @param {number} supplierId
 * @param {number|null} shopId
 * @param {{ from?: string, to?: string }} options
 */
export async function getVendorLedger(supplierId, shopId, { from, to } = {}) {
  const fromDate = isoDate(from);
  const toDate   = isoDate(to);

  const supplier = await getRecord(
    `SELECT id, name, 
            COALESCE(opening_balance, 0) AS opening_balance,
            COALESCE(opening_balance_date, created_at::date, CURRENT_DATE) AS opening_balance_date,
            mobile, gstin, address
     FROM suppliers WHERE id = ?`,
    [supplierId]
  );
  if (!supplier) throw Object.assign(new Error('Supplier not found.'), { status: 404 });

  const shopCond = shopId ? 'AND pb.shop_id = ?' : '';
  const shopCondDn = shopId ? 'AND dn.shop_id = ?' : '';

  const sqlQuery = `
    WITH ledger_rows AS (
      SELECT
        s.id                                                               AS id,
        COALESCE(s.opening_balance_date, s.created_at::date, CURRENT_DATE) AS entry_date,
        'OB-' || LPAD(s.id::text, 6, '0')                                 AS ref_no,
        'opening_balance'                                                  AS entry_type,
        CASE WHEN COALESCE(s.opening_balance, 0) < 0 THEN 'Opening Balance (Advance Credit)' ELSE 'Opening Balance' END AS description,
        CASE WHEN COALESCE(s.opening_balance, 0) > 0 THEN COALESCE(s.opening_balance, 0)::numeric ELSE 0.00::numeric END AS debit_amount,
        CASE WHEN COALESCE(s.opening_balance, 0) < 0 THEN ABS(COALESCE(s.opening_balance, 0))::numeric ELSE 0.00::numeric END AS credit_amount
      FROM suppliers s
      WHERE s.id = ? AND COALESCE(s.opening_balance, 0) != 0

      UNION ALL

      SELECT
        pb.id                     AS id,
        pb.bill_date              AS entry_date,
        pb.bill_number            AS ref_no,
        'purchase_bill'           AS entry_type,
        'Purchase Bill'           AS description,
        pb.total_amount           AS debit_amount,
        0.00::numeric             AS credit_amount
      FROM purchase_bills pb
      WHERE pb.supplier_id = ? ${shopCond}

      UNION ALL

      SELECT
        pb.id                     AS id,
        pb.bill_date              AS entry_date,
        pb.bill_number            AS ref_no,
        'bill_payment'            AS entry_type,
        'Payment to Vendor'       AS description,
        0.00::numeric             AS debit_amount,
        pb.paid_amount            AS credit_amount
      FROM purchase_bills pb
      WHERE pb.supplier_id = ? AND pb.paid_amount > 0 ${shopCond}

      UNION ALL

      SELECT
        dn.id                     AS id,
        dn.return_date            AS entry_date,
        dn.debit_note_number      AS ref_no,
        'debit_note'              AS entry_type,
        COALESCE('Debit Note: ' || dn.reason, 'Debit Note') AS description,
        0.00::numeric             AS debit_amount,
        dn.amount                 AS credit_amount
      FROM debit_notes dn
      WHERE dn.supplier_id = ? ${shopCondDn}
    ),
    ordered AS (
      SELECT
        id, entry_date, ref_no, entry_type, description,
        ROUND(debit_amount::numeric, 2)  AS debit,
        ROUND(credit_amount::numeric, 2) AS credit,
        ROUND(
          SUM(debit_amount - credit_amount) OVER (
            ORDER BY entry_date ASC, ref_no ASC
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
          )::numeric,
          2
        )                                AS running_balance
      FROM ledger_rows
    )
    SELECT * FROM ordered ORDER BY entry_date ASC, ref_no ASC
  `;

  const params = [];
  params.push(supplierId);                                   // opening_balance
  params.push(supplierId); if (shopId) params.push(shopId);  // purchase_bills
  params.push(supplierId); if (shopId) params.push(shopId);  // bill_payments
  params.push(supplierId); if (shopId) params.push(shopId);  // debit_notes

  const allRows = (await allRecords(sqlQuery, params)).map(r => ({
    id:              r.id,
    entry_date:      toDateKey(r.entry_date),
    ref_no:          r.ref_no,
    entry_type:      r.entry_type,
    description:     r.description,
    debit:           money(r.debit),
    credit:          money(r.credit),
    running_balance: money(r.running_balance),
  }));

  // Handle date filters: if fromDate or toDate specified
  let displayRows = allRows;
  if (fromDate || toDate) {
    let preBalance = 0;
    const filtered = [];

    for (const row of allRows) {
      const d = toDateKey(row.entry_date);
      if (fromDate && d < fromDate) {
        preBalance = row.running_balance;
      } else if (toDate && d > toDate) {
        // Excluded after toDate
      } else {
        filtered.push(row);
      }
    }

    if (fromDate && preBalance !== 0) {
      displayRows = [
        {
          id: 'b-fwd',
          entry_date: fromDate,
          ref_no: 'BAL-FWD',
          entry_type: 'opening_balance',
          description: `Balance Brought Forward as of ${fromDate}`,
          debit: preBalance > 0 ? preBalance : 0.00,
          credit: preBalance < 0 ? Math.abs(preBalance) : 0.00,
          running_balance: preBalance,
        },
        ...filtered,
      ];
    } else {
      displayRows = filtered;
    }
  }

  const closingBalance = allRows.length ? money(allRows[allRows.length - 1].running_balance) : money(supplier.opening_balance);
  return {
    supplier,
    opening_balance: money(supplier.opening_balance),
    rows: displayRows,
    closing_balance: closingBalance
  };
}

// ─── AR Aging Report ──────────────────────────────────────────────────────────

/**
 * Accounts Receivable aging report.
 * Buckets invoices by (asOfDate - due_date):
 *   current (not yet due), 1-30, 31-60, 61-90, 90+ days overdue.
 *
 * @param {number|null} shopId
 * @param {string} asOfDate  - ISO date string (defaults to today)
 * @returns {Promise<{ rows: AgingRow[], summary: AgingSummary }>}
 */
export async function getARAgingReport(shopId, asOfDate) {
  const asOf = isoDate(asOfDate) || new Date().toISOString().slice(0, 10);
  const shopCond = shopId ? 'AND s.shop_id = ?' : '';
  const shopCondC = shopId ? 'AND s2.shop_id = ?' : '';
  const shopCondCust = shopId ? 'AND c.shop_id = ?' : '';
  const shopCondC2 = shopId ? 'AND c2.shop_id = ?' : '';
  const shopCondSub = shopId ? 'WHERE c_sub.shop_id = ?' : '';

  const sql = `
    WITH cust_unsettled_ob AS (
      SELECT 
        c_sub.id,
        GREATEST(0, COALESCE(c_sub.opening_balance, 0) - COALESCE(
          (SELECT SUM(pa.amount_applied) 
           FROM payment_allocations pa 
           WHERE pa.customer_id = c_sub.id 
             AND pa.allocation_type = 'opening_balance' 
             AND pa.reversed_at IS NULL), 0
        )) AS unsettled_ob
      FROM customers c_sub
      ${shopCondSub}
    )
    SELECT
      c.id                                                                       AS customer_id,
      c.name                                                                     AS customer_name,
      c.mobile,
      -- unsettled opening_balance is added to the current bucket (no due date association)
      ROUND((COALESCE(SUM(CASE
        WHEN s.due_date::date > ?::date THEN s.pending_amount
        ELSE 0 END), 0) + COALESCE(MAX(uob.unsettled_ob), 0))::numeric, 2)       AS current_bucket,
      ROUND(COALESCE(SUM(CASE
        WHEN s.due_date::date BETWEEN ?::date - 30 AND ?::date THEN s.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                             AS d1_30,
      ROUND(COALESCE(SUM(CASE
        WHEN s.due_date::date BETWEEN ?::date - 60 AND ?::date - 31 THEN s.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                             AS d31_60,
      ROUND(COALESCE(SUM(CASE
        WHEN s.due_date::date BETWEEN ?::date - 90 AND ?::date - 61 THEN s.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                             AS d61_90,
      ROUND(COALESCE(SUM(CASE
        WHEN s.due_date::date < ?::date - 90 THEN s.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                             AS d90_plus,
      -- total = sum of all pending sales + unsettled opening_balance
      ROUND((COALESCE(SUM(s.pending_amount), 0) + COALESCE(MAX(uob.unsettled_ob), 0))::numeric, 2)
                                                                                 AS total_outstanding
    FROM customers c
    JOIN cust_unsettled_ob uob ON uob.id = c.id
    LEFT JOIN sales s ON s.customer_id = c.id AND s.pending_amount > 0 ${shopCond}
    WHERE (s.id IS NOT NULL OR uob.unsettled_ob > 0)
      ${shopCondCust}
      AND c.id IN (
        SELECT DISTINCT c2.id FROM customers c2
        JOIN cust_unsettled_ob uob2 ON uob2.id = c2.id
        LEFT JOIN sales s2 ON s2.customer_id = c2.id AND s2.pending_amount > 0 ${shopCondC}
        WHERE (s2.id IS NOT NULL OR uob2.unsettled_ob > 0)
          ${shopCondC2}
      )
    GROUP BY c.id, c.name, c.mobile
    HAVING (COALESCE(SUM(s.pending_amount), 0) + COALESCE(MAX(uob.unsettled_ob), 0)) > 0
    ORDER BY total_outstanding DESC
  `;

  const fullParams = [];
  if (shopId) fullParams.push(shopId);
  fullParams.push(asOf, asOf, asOf, asOf, asOf, asOf, asOf, asOf);
  if (shopId) fullParams.push(shopId);
  if (shopId) fullParams.push(shopId);
  if (shopId) fullParams.push(shopId);
  if (shopId) fullParams.push(shopId);

  const rows = await allRecords(sql, fullParams);

  const summary = rows.reduce(
    (acc, r) => {
      acc.current_bucket += money(r.current_bucket);
      acc.d1_30          += money(r.d1_30);
      acc.d31_60         += money(r.d31_60);
      acc.d61_90         += money(r.d61_90);
      acc.d90_plus       += money(r.d90_plus);
      acc.total          += money(r.total_outstanding);
      return acc;
    },
    { current_bucket: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 }
  );

  return {
    as_of_date: asOf,
    rows: rows.map(r => ({
      customer_id:      r.customer_id,
      customer_name:    r.customer_name,
      mobile:           r.mobile,
      current_bucket:   money(r.current_bucket),
      d1_30:            money(r.d1_30),
      d31_60:           money(r.d31_60),
      d61_90:           money(r.d61_90),
      d90_plus:         money(r.d90_plus),
      total_outstanding: money(r.total_outstanding),
    })),
    summary,
  };
}

// ─── AP Aging Report ──────────────────────────────────────────────────────────

/**
 * Accounts Payable aging report — mirrors AR aging but for purchase_bills.
 *
 * @param {number|null} shopId
 * @param {string} asOfDate
 */
export async function getAPAgingReport(shopId, asOfDate) {
  const asOf = isoDate(asOfDate) || new Date().toISOString().slice(0, 10);
  const shopCond = shopId ? 'AND pb.shop_id = ?' : '';

  const sql = `
    SELECT
      s.id                                                            AS supplier_id,
      s.name                                                          AS supplier_name,
      ROUND(COALESCE(SUM(CASE
        WHEN pb.due_date::date > ?::date THEN pb.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                  AS current_bucket,
      ROUND(COALESCE(SUM(CASE
        WHEN pb.due_date::date BETWEEN ?::date - 30 AND ?::date THEN pb.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                  AS d1_30,
      ROUND(COALESCE(SUM(CASE
        WHEN pb.due_date::date BETWEEN ?::date - 60 AND ?::date - 31 THEN pb.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                  AS d31_60,
      ROUND(COALESCE(SUM(CASE
        WHEN pb.due_date::date BETWEEN ?::date - 90 AND ?::date - 61 THEN pb.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                  AS d61_90,
      ROUND(COALESCE(SUM(CASE
        WHEN pb.due_date::date < ?::date - 90 THEN pb.pending_amount
        ELSE 0 END), 0)::numeric, 2)                                  AS d90_plus,
      ROUND(COALESCE(SUM(pb.pending_amount), 0)::numeric, 2)          AS total_outstanding
    FROM purchase_bills pb
    JOIN suppliers s ON s.id = pb.supplier_id
    WHERE pb.pending_amount > 0 ${shopCond}
    GROUP BY s.id, s.name
    HAVING SUM(pb.pending_amount) > 0
    ORDER BY total_outstanding DESC
  `;

  const fullParams = [asOf, asOf, asOf, asOf, asOf, asOf, asOf, asOf];
  if (shopId) fullParams.push(shopId);

  const rows = await allRecords(sql, fullParams);

  const summary = rows.reduce(
    (acc, r) => {
      acc.current_bucket += money(r.current_bucket);
      acc.d1_30          += money(r.d1_30);
      acc.d31_60         += money(r.d31_60);
      acc.d61_90         += money(r.d61_90);
      acc.d90_plus       += money(r.d90_plus);
      acc.total          += money(r.total_outstanding);
      return acc;
    },
    { current_bucket: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 }
  );

  return {
    as_of_date: asOf,
    rows: rows.map(r => ({
      supplier_id:      r.supplier_id,
      supplier_name:    r.supplier_name,
      current_bucket:   money(r.current_bucket),
      d1_30:            money(r.d1_30),
      d31_60:           money(r.d31_60),
      d61_90:           money(r.d61_90),
      d90_plus:         money(r.d90_plus),
      total_outstanding: money(r.total_outstanding),
    })),
    summary,
  };
}

/**
 * Single source of truth helper function for customer total outstanding balance.
 * Total Outstanding = Remaining Opening Balance + Invoices Pending - Advance Balance
 * (= Opening Balance + Total Invoiced - Total Paid - Total Credits)
 *
 * Strictly reconciles with getCustomerLedger closing balance.
 *
 * @param {number} customerId
 * @param {number|null} shopId
 * @returns {Promise<{
 *   customer_id: number,
 *   opening_balance: number,
 *   settled_opening_balance: number,
 *   remaining_opening_balance: number,
 *   total_invoiced: number,
 *   total_paid: number,
 *   invoices_pending: number,
 *   advance_balance: number,
 *   total_outstanding: number
 * }>}
 */
export async function getCustomerTotalOutstanding(customerId, shopId = null) {
  const custId = Number(customerId);
  if (!custId || isNaN(custId)) {
    return {
      customer_id: 0,
      opening_balance: 0,
      settled_opening_balance: 0,
      remaining_opening_balance: 0,
      total_invoiced: 0,
      total_paid: 0,
      invoices_pending: 0,
      advance_balance: 0,
      total_outstanding: 0,
    };
  }

  const shopCondSales = shopId ? 'AND s.shop_id = ' + Number(shopId) : '';
  const shopCondPm = shopId ? 'AND pm.shop_id = ' + Number(shopId) : '';
  const shopCondCn = shopId ? 'AND cn.shop_id = ' + Number(shopId) : '';

  const row = await getRecord(
    `SELECT 
       c.id,
       COALESCE(c.opening_balance, 0) AS opening_balance,
       COALESCE(c.advance_balance, 0) AS advance_balance,
       COALESCE((
         SELECT SUM(pa.amount_applied) 
         FROM payment_allocations pa 
         WHERE pa.customer_id = c.id AND pa.allocation_type = 'opening_balance' AND pa.reversed_at IS NULL
       ), 0) AS settled_opening_balance,
       COALESCE((
         SELECT SUM(COALESCE(NULLIF(s.current_invoice_total, 0), s.total_amount)) 
         FROM sales s 
         WHERE s.customer_id = c.id ${shopCondSales}
       ), 0) AS total_invoiced,
       COALESCE((
         SELECT SUM(s.paid_amount) 
         FROM sales s 
         WHERE s.customer_id = c.id ${shopCondSales}
       ), 0) AS invoices_paid,
       COALESCE((
         SELECT SUM(s.pending_amount) 
         FROM sales s 
         WHERE s.customer_id = c.id AND s.pending_amount > 0 ${shopCondSales}
       ), 0) AS invoices_pending,
       COALESCE((
         SELECT SUM(pm.amount) 
         FROM payments pm 
         WHERE pm.customer_id = c.id AND pm.reversed_at IS NULL AND COALESCE(pm.payment_mode, '') NOT IN ('credit_note', 'store_credit') ${shopCondPm}
       ), 0) AS total_paid_payments,
       COALESCE((
         SELECT SUM(cn.amount)
         FROM credit_notes cn
         WHERE cn.customer_id = c.id AND cn.status != 'cancelled' ${shopCondCn}
       ), 0) AS total_credit_notes
     FROM customers c
     WHERE c.id = ?`,
    [custId]
  );

  if (!row) {
    return {
      customer_id: custId,
      opening_balance: 0,
      settled_opening_balance: 0,
      remaining_opening_balance: 0,
      total_invoiced: 0,
      total_paid: 0,
      invoices_pending: 0,
      advance_balance: 0,
      total_outstanding: 0,
      net_balance: 0,
      current_balance: 0,
    };
  }

  const openingBalance = money(row.opening_balance);
  const settledOB = money(row.settled_opening_balance);
  const remainingOB = Math.max(0, money(openingBalance - settledOB));
  const totalInvoiced = money(row.total_invoiced);
  const invoicesPending = money(row.invoices_pending);
  const totalPaid = money(row.total_paid_payments);
  const totalCreditNotes = money(row.total_credit_notes);

  // Dynamic Net Balance = Opening Balance + Total Invoiced - Total Real Payments - Total Credit Notes
  const netBalance = money(openingBalance + totalInvoiced - totalPaid - totalCreditNotes);
  const totalOutstanding = Math.max(0, netBalance);
  const calculatedAdvance = Math.max(0, money(-1 * netBalance));
  const advanceBalance = calculatedAdvance > 0 ? calculatedAdvance : money(row.advance_balance);

  return {
    customer_id: custId,
    opening_balance: openingBalance,
    settled_opening_balance: settledOB,
    remaining_opening_balance: remainingOB,
    total_invoiced: totalInvoiced,
    total_paid: totalPaid,
    total_credit_notes: totalCreditNotes,
    invoices_pending: invoicesPending,
    advance_balance: advanceBalance,
    total_outstanding: totalOutstanding,
    net_balance: netBalance,
    current_balance: netBalance,
  };
}

/**
 * Updates a customer payment record (amount, payment_date, payment_mode, reference_number, note/notes)
 * and re-syncs FIFO allocations, customer balance, and updated_at timestamp.
 */
export async function updateCustomerPaymentCore(paymentId, { amount, payment_date, payment_mode, reference_number, note }, externalTx = null) {
  const runner = async (tx) => {
    // 1. Lock payment row
    const payment = await tx.getRecord('SELECT * FROM payments WHERE id = ? FOR UPDATE', [paymentId]);
    if (!payment) throw Object.assign(new Error('Payment not found.'), { status: 404 });
    if (payment.reversed_at) throw Object.assign(new Error('Cannot edit a reversed payment.'), { status: 400 });

    const targetCustomerId = payment.customer_id;
    // 2. Lock customer row
    const customer = await tx.getRecord(
      `SELECT id, name, mobile, COALESCE(opening_balance, 0) AS opening_balance, 
              COALESCE(advance_balance, 0) AS advance_balance, shop_id
       FROM customers WHERE id = ? FOR UPDATE`,
      [targetCustomerId]
    );
    if (!customer) throw Object.assign(new Error('Customer not found.'), { status: 404 });

    const newAmount = amount !== undefined ? money(Number(amount)) : money(Number(payment.amount));
    if (newAmount <= 0) throw Object.assign(new Error('Payment amount must be greater than zero.'), { status: 400 });

    const todayStr = new Date().toISOString().slice(0, 10);
    const newDate = /^\d{4}-\d{2}-\d{2}$/.test(String(payment_date || '')) ? String(payment_date) : String(payment.payment_date || todayStr).slice(0, 10);
    const newMode = payment_mode !== undefined ? String(payment_mode).trim() : (payment.payment_mode || 'cash');
    const newRef = reference_number !== undefined ? (String(reference_number).trim() || null) : payment.reference_number;
    const newNote = note !== undefined ? (String(note).trim() || null) : (payment.note || payment.notes || null);

    const isAmountChanged = Math.abs(newAmount - money(Number(payment.amount))) > 0.005;

    let remainingPayment = newAmount;
    let finalUnallocated = Number(payment.unallocated_amount || 0);

    if (isAmountChanged) {
      // Step A: Rollback existing active allocations for this payment
      const oldAllocations = await tx.allRecords(
        'SELECT * FROM payment_allocations WHERE payment_id = ? AND reversed_at IS NULL',
        [paymentId]
      );

      for (const alloc of oldAllocations) {
        if (alloc.allocation_type === 'invoice' && alloc.sale_id) {
          const invoice = await tx.getRecord('SELECT * FROM sales WHERE id = ? FOR UPDATE', [alloc.sale_id]);
          if (invoice) {
            const invTotal = money(invoice.current_invoice_total) || money(invoice.total_amount);
            const restoredPaid = Math.max(0, money(Number(invoice.paid_amount) - Number(alloc.amount_applied)));
            const restoredPending = Math.max(0, money(invTotal - restoredPaid));
            const restoredStatus = restoredPaid <= 0 ? 'open' : (restoredPaid < invTotal ? 'partial' : 'paid');
            await tx.runQuery(
              'UPDATE sales SET paid_amount = ?, pending_amount = ?, status = ? WHERE id = ?',
              [restoredPaid, restoredPending, restoredStatus, invoice.id]
            );
          }
        }
      }

      // Deduct prior unallocated advance from customer
      if (Number(payment.unallocated_amount) > 0) {
        const priorExcess = money(Number(payment.unallocated_amount));
        await tx.runQuery(
          'UPDATE customers SET advance_balance = GREATEST(0, COALESCE(advance_balance, 0) - ?) WHERE id = ?',
          [priorExcess, customer.id]
        );
      }

      // Delete old allocations
      await tx.runQuery('DELETE FROM payment_allocations WHERE payment_id = ?', [paymentId]);

      // Step B: Re-allocate with the new amount using FIFO engine
      const allocationsToInsert = [];

      // If payment originally targeted a specific sale_id
      if (payment.sale_id) {
        const targetSale = await tx.getRecord('SELECT * FROM sales WHERE id = ? FOR UPDATE', [payment.sale_id]);
        if (targetSale && Number(targetSale.pending_amount) > 0) {
          const invTotal = money(targetSale.current_invoice_total) || money(targetSale.total_amount);
          const invDue = money(targetSale.pending_amount);
          const allocSale = Math.min(remainingPayment, invDue);
          const newPaid = money(Number(targetSale.paid_amount) + allocSale);
          const newPending = Math.max(0, money(invTotal - newPaid));
          const newStatus = newPending <= 0 ? 'paid' : (newPaid > 0 ? 'partial' : 'open');

          await tx.runQuery(
            'UPDATE sales SET paid_amount = ?, pending_amount = ?, status = ? WHERE id = ?',
            [newPaid, newPending, newStatus, targetSale.id]
          );

          allocationsToInsert.push({
            sale_id: targetSale.id,
            allocation_type: 'invoice',
            amount_applied: allocSale,
            notes: `Allocated to Invoice #${targetSale.invoice_number || targetSale.id}`,
          });
          remainingPayment = money(remainingPayment - allocSale);
        }
      }

      // Allocate to unsettled opening balance
      if (remainingPayment > 0) {
        const settledOBRow = await tx.getRecord(
          `SELECT COALESCE(SUM(amount_applied), 0) AS settled
           FROM payment_allocations
           WHERE customer_id = ? AND allocation_type = 'opening_balance' AND reversed_at IS NULL`,
          [targetCustomerId]
        );
        const unsettledOB = Math.max(0, money(Number(customer.opening_balance) - Number(settledOBRow?.settled || 0)));
        if (unsettledOB > 0) {
          const allocOB = Math.min(remainingPayment, unsettledOB);
          allocationsToInsert.push({
            sale_id: null,
            allocation_type: 'opening_balance',
            amount_applied: allocOB,
            notes: 'Applied towards Opening Balance',
          });
          remainingPayment = money(remainingPayment - allocOB);
        }
      }

      // Allocate to unpaid invoices in FIFO order
      if (remainingPayment > 0) {
        const unpaidSales = await tx.allRecords(
          `SELECT * FROM sales 
           WHERE customer_id = ? AND pending_amount > 0 AND (status != 'paid' OR status IS NULL)
           ORDER BY COALESCE(invoice_date, sale_date::date, created_at::date) ASC, id ASC
           FOR UPDATE`,
          [targetCustomerId]
        );

        for (const s of unpaidSales) {
          if (remainingPayment <= 0) break;
          if (payment.sale_id && Number(s.id) === Number(payment.sale_id)) continue;

          const invTotal = money(s.current_invoice_total) || money(s.total_amount);
          const invDue = money(s.pending_amount);
          if (invDue <= 0) continue;

          const allocInv = Math.min(remainingPayment, invDue);
          const newPaid = money(Number(s.paid_amount) + allocInv);
          const newPending = Math.max(0, money(invTotal - newPaid));
          const newStatus = newPending <= 0 ? 'paid' : (newPaid > 0 ? 'partial' : 'open');

          await tx.runQuery(
            'UPDATE sales SET paid_amount = ?, pending_amount = ?, status = ? WHERE id = ?',
            [newPaid, newPending, newStatus, s.id]
          );

          allocationsToInsert.push({
            sale_id: s.id,
            allocation_type: 'invoice',
            amount_applied: allocInv,
            notes: `Allocated to Invoice #${s.invoice_number || s.id}`,
          });
          remainingPayment = money(remainingPayment - allocInv);
        }
      }

      // Excess becomes unallocated advance credit
      if (remainingPayment > 0) {
        await tx.runQuery(
          'UPDATE customers SET advance_balance = COALESCE(advance_balance, 0) + ? WHERE id = ?',
          [remainingPayment, targetCustomerId]
        );
      }

      finalUnallocated = remainingPayment;

      // Insert new allocations
      for (const alloc of allocationsToInsert) {
        await tx.runQuery(
          `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied, notes)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [paymentId, targetCustomerId, alloc.sale_id, alloc.allocation_type, alloc.amount_applied, alloc.notes]
        );
      }
    }

    // Step C: Update payments row
    await tx.runQuery(
      `UPDATE payments 
       SET amount = ?, payment_date = ?, payment_mode = ?, reference_number = ?, note = ?, notes = ?,
           unallocated_amount = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [newAmount, newDate, newMode, newRef, newNote, newNote, finalUnallocated, paymentId]
    );

    // Recompute and persist current_balance for customer
    const custNetRow = await tx.getRecord(
      `SELECT (
         GREATEST(0, (COALESCE(c.opening_balance, 0) - COALESCE(
           (SELECT SUM(pa.amount_applied) FROM payment_allocations pa 
            WHERE pa.customer_id = c.id AND pa.allocation_type = 'opening_balance' AND pa.reversed_at IS NULL), 0
         )))
         + COALESCE((SELECT SUM(s.pending_amount) FROM sales s WHERE s.customer_id = c.id), 0)
         - COALESCE(c.advance_balance, 0)
       ) AS total_pending
       FROM customers c WHERE c.id = ?`,
      [targetCustomerId]
    );
    if (custNetRow) {
      const netBal = money(custNetRow.total_pending || 0);
      await tx.runQuery('UPDATE customers SET current_balance = ? WHERE id = ?', [netBal, targetCustomerId]);
    }

    const updatedPayment = await tx.getRecord('SELECT * FROM payments WHERE id = ?', [paymentId]);
    return updatedPayment;
  };

  return externalTx ? runner(externalTx) : runTransaction(runner);
}

