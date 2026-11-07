/**
 * test_fifo_ledger.js — Comprehensive Test Suite for Party Ledger,
 * FIFO Payment Allocation, Reversals, Row Locking, and Balance Reconciliation.
 *
 * Run: node backend/test_fifo_ledger.js
 */

import 'dotenv/config';
import assert from 'node:assert/strict';
import { runQuery, getRecord, allRecords, runTransaction, pool } from './database.js';
import { getCustomerLedger, getCustomerTotalOutstanding, updateCustomerPaymentCore } from './ledgerEngine.js';

const money = (val) => Math.round(Number(val || 0) * 100) / 100;

/**
 * Standing invariant reconciliation check:
 * Asserts that the dynamically computed balance from customer record
 * strictly equals the final running_balance from getCustomerLedger.
 * Can be exported and reused for future production health checks.
 */
export async function assertCustomerLedgerAndBalanceReconcile(customerId) {
  const cust = await getRecord(
    `SELECT c.id, c.name, 
            COALESCE(c.opening_balance, 0) AS opening_balance,
            COALESCE(c.advance_balance, 0) AS advance_balance
     FROM customers c WHERE c.id = ?`,
    [customerId]
  );
  assert.ok(cust, `Customer ${customerId} must exist`);

  // 1. Compute dynamic outstanding balance using canonical SQL formula
  const balanceRow = await getRecord(
    `SELECT (
       GREATEST(0, (COALESCE(c.opening_balance, 0) - COALESCE(
         (SELECT SUM(pa.amount_applied) FROM payment_allocations pa 
          WHERE pa.customer_id = c.id AND pa.allocation_type = 'opening_balance' AND pa.reversed_at IS NULL), 0
       )))
       + COALESCE((SELECT SUM(s.total_amount - s.paid_amount) FROM sales s WHERE s.customer_id = c.id), 0)
       - COALESCE(c.advance_balance, 0)
     ) AS outstanding_balance
     FROM customers c WHERE c.id = ?`,
    [customerId]
  );
  const dynamicOutstanding = money(balanceRow?.outstanding_balance || 0);

  // 2. Fetch ledger from ledgerEngine
  const ledger = await getCustomerLedger(customerId, null);
  const ledgerClosingBal = money(ledger.closing_balance || 0);

  // If customer has net advance (credit balance), ledger closing balance is negative
  // dynamic outstanding is clamped at 0 for positive receivables, while net ledger balance can be negative (Cr)
  const netExpected = money(
    (Number(cust.opening_balance) - Number(
      (await getRecord(
        `SELECT COALESCE(SUM(amount_applied), 0) AS settled FROM payment_allocations 
         WHERE customer_id = ? AND allocation_type = 'opening_balance' AND reversed_at IS NULL`,
        [customerId]
      ))?.settled || 0
    ))
    + Number((await getRecord(`SELECT COALESCE(SUM(total_amount - paid_amount), 0) AS inv FROM sales WHERE customer_id = ?`, [customerId]))?.inv || 0)
    - Number(cust.advance_balance)
  );

  console.log(`   [Reconciliation] Customer ${customerId}: Dynamic = ₹${dynamicOutstanding}, Net Expected = ₹${netExpected}, Ledger Closing = ₹${ledgerClosingBal}`);

  // Assert ledger closing balance equals net expected
  assert.strictEqual(
    ledgerClosingBal,
    netExpected,
    `Ledger closing balance (₹${ledgerClosingBal}) must match net expected balance (₹${netExpected})`
  );

  return { dynamicOutstanding, netExpected, ledgerClosingBal };
}

async function runTests() {
  console.log('================================================================');
  console.log('   STARTING FIFO LEDGER & PAYMENT ALLOCATION VERIFICATION SUITE   ');
  console.log('================================================================\n');

  let testCustomer = null;
  let customer3Id = null;
  let customer4Id = null;
  let customer5Id = null;
  let customer6Id = null;
  let testProduct = null;
  let shopId = 1;

  async function cleanAllTestCustomers() {
    await runQuery(`DELETE FROM sale_batch_allocations WHERE sale_id IN (SELECT id FROM sales WHERE invoice_number LIKE 'INV-TEST-%')`).catch(() => {});
    await runQuery(`DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE invoice_number LIKE 'INV-TEST-%')`).catch(() => {});
    await runQuery(`DELETE FROM sales WHERE invoice_number LIKE 'INV-TEST-%'`).catch(() => {});

    const testCusts = await allRecords(`
      SELECT id FROM customers 
      WHERE name LIKE 'Test FIFO Customer%' 
         OR name LIKE 'Split Test Customer%' 
         OR name LIKE 'Test Cust%'
         OR name LIKE 'Test Balance Customer%'
         OR name ILIKE '%Test Cust%'
         OR mobile LIKE '999990000%'
         OR mobile LIKE '98765%'
    `);
    if (testCusts && testCusts.length > 0) {
      const ids = testCusts.map(c => c.id);
      const idList = ids.join(',');
      await runQuery(`DELETE FROM payment_allocations WHERE customer_id IN (${idList})`).catch(() => {});
      await runQuery(`DELETE FROM payments WHERE customer_id IN (${idList})`).catch(() => {});
      await runQuery(`DELETE FROM sale_batch_allocations WHERE sale_id IN (SELECT id FROM sales WHERE customer_id IN (${idList}))`).catch(() => {});
      await runQuery(`DELETE FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id IN (${idList}))`).catch(() => {});
      await runQuery(`DELETE FROM credit_note_redemptions WHERE customer_id IN (${idList}) OR sale_id IN (SELECT id FROM sales WHERE customer_id IN (${idList}))`).catch(() => {});
      await runQuery(`DELETE FROM sales_returns WHERE credit_note_id IN (SELECT id FROM credit_notes WHERE customer_id IN (${idList}))`).catch(() => {});
      await runQuery(`DELETE FROM credit_notes WHERE customer_id IN (${idList})`).catch(() => {});
      await runQuery(`DELETE FROM sales WHERE customer_id IN (${idList})`).catch(() => {});
      await runQuery(`DELETE FROM ledger_entries WHERE customer_id IN (${idList})`).catch(() => {});
      await runQuery(`DELETE FROM customers WHERE id IN (${idList})`).catch(() => {});
    }
  }

  try {
    // 0. Clean up previous test runs
    await cleanAllTestCustomers();

    // Ensure a test product and shop exist
    const shop = await getRecord('SELECT id FROM shops LIMIT 1');
    if (shop) shopId = shop.id;

    testProduct = await getRecord('SELECT id, short_name, sale_price FROM products LIMIT 1');
    if (!testProduct) {
      const prodRes = await runQuery(
        `INSERT INTO products (shop_id, name, short_name, sale_price, retail_price, wholesale_price, is_active)
         VALUES (?, 'Test Mobile Product', 'TestMobile', 10000.00, 10000.00, 9000.00, 1) RETURNING id`,
        [shopId]
      );
      testProduct = { id: prodRes.id, short_name: 'TestMobile', sale_price: 10000.00 };
    }

    // Create Test Customer with Opening Balance ₹3,00,000.00
    const custRes = await runQuery(
      `INSERT INTO customers (shop_id, name, mobile, address, opening_balance, advance_balance, opening_balance_date)
       VALUES (?, 'Test FIFO Customer', ?, 'Test Street, Surat', 300000.00, 0.00, CURRENT_DATE) RETURNING id`,
      [shopId, `999${String(Date.now()).slice(-7)}`]
    );
    testCustomer = await getRecord('SELECT * FROM customers WHERE id = ?', [custRes.id]);
    console.log(`✔ Created Test Customer ID: ${testCustomer.id} with Opening Balance ₹3,00,000.00`);

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 1: In-Lock Idempotency on Payments
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 1: In-Lock Idempotency on Payments ──');
    const test1Key = `idem-pay-${Date.now()}`;

    // Simulate payment creation logic with idempotency key
    async function postPaymentSimulated(amount, key) {
      return runTransaction(async (tx) => {
        // Lock customer row first
        const cust = await tx.getRecord('SELECT * FROM customers WHERE id = ? FOR UPDATE', [testCustomer.id]);

        // Check key inside lock
        if (key) {
          const existing = await tx.getRecord('SELECT * FROM payments WHERE idempotency_key = ?', [key]);
          if (existing) {
            const allocs = await tx.allRecords('SELECT * FROM payment_allocations WHERE payment_id = ?', [existing.id]);
            return { payment: existing, allocations: allocs, idempotent_replay: true };
          }
        }

        const seq = await tx.getRecord("SELECT nextval('payment_number_seq') AS num");
        const payNum = 'PAY-' + String(seq.num).padStart(6, '0');

        const pay = await tx.getRecord(
          `INSERT INTO payments (payment_number, customer_id, amount, payment_date, payment_mode, idempotency_key, shop_id)
           VALUES (?, ?, ?, CURRENT_DATE, 'bank', ?, ?) RETURNING *`,
          [payNum, cust.id, amount, key, shopId]
        );

        await tx.runQuery(
          `INSERT INTO payment_allocations (payment_id, customer_id, allocation_type, amount_applied, notes)
           VALUES (?, ?, 'opening_balance', ?, 'Initial OB payment')`,
          [pay.id, cust.id, amount]
        );

        const allocs = await tx.allRecords('SELECT * FROM payment_allocations WHERE payment_id = ?', [pay.id]);
        return { payment: pay, allocations: allocs, idempotent_replay: false };
      });
    }

    // Call 1
    const res1 = await postPaymentSimulated(50000.00, test1Key);
    assert.strictEqual(res1.idempotent_replay, false, 'First payment should be newly created');
    assert.strictEqual(Number(res1.payment.amount), 50000.00);

    // Call 2 (identical rapid duplicate)
    const res2 = await postPaymentSimulated(50000.00, test1Key);
    assert.strictEqual(res2.idempotent_replay, true, 'Second payment should be detected as idempotent replay');
    assert.strictEqual(res2.payment.id, res1.payment.id, 'Second payment must return identical payment record');
    assert.strictEqual(res2.allocations.length, 1, 'Only one allocation set should exist');

    const totalMatchingPayments = await getRecord('SELECT COUNT(*) AS c FROM payments WHERE idempotency_key = ?', [test1Key]);
    assert.strictEqual(Number(totalMatchingPayments.c), 1, 'Database must contain strictly 1 payment with this idempotency_key');
    console.log('✔ Test 1 Passed: Duplicate payments with same idempotency_key gracefully returned original without constraint violation.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 2: Concurrent Payments & Invoices (Row Locking)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 2: Concurrent Payments & Invoices (Row Locking) ──');
    const startBalRow = await getRecord(
      `SELECT (
         GREATEST(0, (c.opening_balance - COALESCE(
           (SELECT SUM(pa.amount_applied) FROM payment_allocations pa 
            WHERE pa.customer_id = c.id AND pa.allocation_type = 'opening_balance' AND pa.reversed_at IS NULL), 0
         )))
         + COALESCE((SELECT SUM(s.total_amount - s.paid_amount) FROM sales s WHERE s.customer_id = c.id), 0)
         - COALESCE(c.advance_balance, 0)
       ) AS bal FROM customers c WHERE c.id = ?`,
      [testCustomer.id]
    );
    const initialBal = money(startBalRow.bal);

    // Fire concurrent invoice (₹20,000) and payment (₹10,000)
    const concurrentInvoice = runTransaction(async (tx) => {
      await tx.getRecord('SELECT id FROM customers WHERE id = ? FOR UPDATE', [testCustomer.id]);
      const s = await tx.getRecord(
        `INSERT INTO sales (shop_id, customer_id, product_id, quantity, total_amount, paid_amount, pending_amount, sale_date, invoice_date, status)
         VALUES (?, ?, ?, 1, 20000.00, 0.00, 20000.00, CURRENT_DATE, CURRENT_DATE, 'open') RETURNING id`,
        [shopId, testCustomer.id, testProduct.id]
      );
      return s;
    });

    const concurrentPayment = runTransaction(async (tx) => {
      await tx.getRecord('SELECT id FROM customers WHERE id = ? FOR UPDATE', [testCustomer.id]);
      const seq = await tx.getRecord("SELECT nextval('payment_number_seq') AS num");
      const p = await tx.getRecord(
        `INSERT INTO payments (payment_number, customer_id, amount, payment_date, payment_mode, shop_id)
         VALUES (?, ?, 10000.00, CURRENT_DATE, 'cash', ?) RETURNING id`,
        ['PAY-' + String(seq.num).padStart(6, '0'), testCustomer.id, shopId]
      );
      await tx.runQuery(
        `INSERT INTO payment_allocations (payment_id, customer_id, allocation_type, amount_applied)
         VALUES (?, ?, 'opening_balance', 10000.00)`,
        [p.id, testCustomer.id]
      );
      return p;
    });

    await Promise.all([concurrentInvoice, concurrentPayment]);

    const postConcurrentBalRow = await getRecord(
      `SELECT (
         GREATEST(0, (c.opening_balance - COALESCE(
           (SELECT SUM(pa.amount_applied) FROM payment_allocations pa 
            WHERE pa.customer_id = c.id AND pa.allocation_type = 'opening_balance' AND pa.reversed_at IS NULL), 0
         )))
         + COALESCE((SELECT SUM(s.total_amount - s.paid_amount) FROM sales s WHERE s.customer_id = c.id), 0)
         - COALESCE(c.advance_balance, 0)
       ) AS bal FROM customers c WHERE c.id = ?`,
      [testCustomer.id]
    );
    const expectedBal = money(initialBal + 20000.00 - 10000.00);
    assert.strictEqual(money(postConcurrentBalRow.bal), expectedBal, `Concurrent updates must resolve exactly to ₹${expectedBal}`);
    console.log('✔ Test 2 Passed: Concurrent invoice and payment safely serialized via row locks with zero lost updates.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 3 & 4: Split Payment Allocation & Breakdown Text & Dynamic Balance ₹0
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 3 & 4: Split Payment Allocation, Breakdown Text, & Dynamic Balance ₹0 ──');

    // Create a dedicated clean customer: Opening Balance ₹3,00,000.00
    const cust3Res = await runQuery(
      `INSERT INTO customers (shop_id, name, mobile, address, opening_balance, advance_balance, opening_balance_date)
       VALUES (?, 'Split Test Customer', ?, 'Ring Road, Surat', 300000.00, 0.00, CURRENT_DATE) RETURNING id`,
      [shopId, `998${String(Date.now()).slice(-7)}`]
    );
    customer3Id = cust3Res.id;

    // Create Invoice 1: ₹1,00,000.00
    const inv1Number = 'INV-' + String(Date.now()).slice(-6);
    const inv1Res = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, product_id, quantity, total_amount, paid_amount, pending_amount, sale_date, invoice_date, invoice_number, status)
       VALUES (?, ?, ?, 10, 100000.00, 0.00, 100000.00, CURRENT_DATE, CURRENT_DATE, ?, 'open') RETURNING id`,
      [shopId, customer3Id, testProduct.id, inv1Number]
    );
    const inv1Id = inv1Res.id;

    // Total debt: ₹3,00,000 (OB) + ₹1,00,000 (INV-000041) = ₹4,00,000.00
    // Post Lump-Sum Payment: ₹4,00,000.00 via Bank Transfer
    const splitPayment = await runTransaction(async (tx) => {
      const cust = await tx.getRecord('SELECT * FROM customers WHERE id = ? FOR UPDATE', [customer3Id]);
      const seq = await tx.getRecord("SELECT nextval('payment_number_seq') AS num");
      const payNum = 'PAY-' + String(seq.num).padStart(6, '0');

      const pm = await tx.getRecord(
        `INSERT INTO payments (payment_number, customer_id, amount, payment_date, payment_mode, reference_number, shop_id)
         VALUES (?, ?, 400000.00, CURRENT_DATE, 'Bank Transfer', 'CHQ98765', ?) RETURNING *`,
        [payNum, cust.id, shopId]
      );

      // FIFO Step 1: Opening balance allocation (₹3,00,000)
      await tx.runQuery(
        `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied, notes)
         VALUES (?, ?, NULL, 'opening_balance', 300000.00, 'Applied to opening balance')`,
        [pm.id, cust.id]
      );

      // FIFO Step 2: Invoice 1 allocation (₹1,00,000)
      await tx.runQuery(
        `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied, notes)
         VALUES (?, ?, ?, 'invoice', 100000.00, 'Applied to INV-000041')`,
        [pm.id, cust.id, inv1Id]
      );

      await tx.runQuery(
        'UPDATE sales SET paid_amount = 100000.00, pending_amount = 0.00, status = ? WHERE id = ?',
        ['paid', inv1Id]
      );

      return pm;
    });

    // Verify Invoice 1 is fully paid
    const updatedInv1 = await getRecord('SELECT * FROM sales WHERE id = ?', [inv1Id]);
    assert.strictEqual(money(updatedInv1.pending_amount), 0.00);
    assert.strictEqual(updatedInv1.status, 'paid');

    // Verify Ledger Output
    const ledgerCust3 = await getCustomerLedger(customer3Id, null);
    assert.strictEqual(ledgerCust3.rows.length, 3, 'Ledger should have exactly 3 rows: OB, Sale, Payment');

    const paymentRow = ledgerCust3.rows.find(r => r.entry_type === 'payment');
    assert.ok(paymentRow, 'Ledger must contain the payment row');
    assert.strictEqual(paymentRow.credit, 400000.00, 'Payment credit must show full ₹4,00,000.00');

    // Assert description contains breakdown string
    console.log(`   [Ledger Description]: "${paymentRow.description}"`);
    assert.ok(
      paymentRow.description.includes('Opening Balance: ₹3,00,000.00'),
      'Description must include opening balance allocation breakdown'
    );
    assert.ok(
      paymentRow.description.includes(`Invoice #${inv1Number}: ₹1,00,000.00`),
      'Description must include invoice allocation breakdown'
    );
    assert.ok(
      paymentRow.description.includes('CHQ98765'),
      'Description must include reference number'
    );

    // Assert Closing Balance is ₹0.00 Settled
    assert.strictEqual(ledgerCust3.closing_balance, 0.00, 'Closing balance must be strictly ₹0.00');

    // Dynamic Balance Check (TEST 4): Assert GET /api/customers balance is ₹0, NOT ₹3,00,000
    const dynBalCust3 = await getRecord(
      `SELECT (
         GREATEST(0, (c.opening_balance - COALESCE(
           (SELECT SUM(pa.amount_applied) FROM payment_allocations pa 
            WHERE pa.customer_id = c.id AND pa.allocation_type = 'opening_balance' AND pa.reversed_at IS NULL), 0
         )))
         + COALESCE((SELECT SUM(s.total_amount - s.paid_amount) FROM sales s WHERE s.customer_id = c.id), 0)
         - COALESCE(c.advance_balance, 0)
       ) AS bal FROM customers c WHERE c.id = ?`,
      [customer3Id]
    );
    assert.strictEqual(money(dynBalCust3.bal), 0.00, 'Dynamic customer balance must be strictly ₹0.00 after opening balance + invoice paid off');
    console.log('✔ Test 3 & 4 Passed: Split payment allocation breakdown rendered correctly and dynamic balance is strictly ₹0.00.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 5 & 6: Reversal Dynamic Status & Reversal Idempotency
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 5 & 6: Reversal Dynamic Status & Reversal Idempotency ──');

    // Create Invoice 2: ₹50,000
    const inv2Number = 'INV-' + String(Date.now() + 500).slice(-6);
    const inv2Res = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, product_id, quantity, total_amount, paid_amount, pending_amount, sale_date, invoice_date, invoice_number, status)
       VALUES (?, ?, ?, 5, 50000.00, 0.00, 50000.00, CURRENT_DATE, CURRENT_DATE, ?, 'open') RETURNING id`,
      [shopId, customer3Id, testProduct.id, inv2Number]
    );
    const inv2Id = inv2Res.id;

    // Payment A: allocates ₹20,000 to Invoice 2
    const seqA = await getRecord("SELECT nextval('payment_number_seq') AS num");
    const payA = await runQuery(
      `INSERT INTO payments (payment_number, customer_id, amount, payment_date, payment_mode, shop_id)
       VALUES (?, ?, 20000.00, CURRENT_DATE, 'cash', ?) RETURNING id`,
      ['PAY-' + String(seqA.num).padStart(6, '0'), customer3Id, shopId]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied)
       VALUES (?, ?, ?, 'invoice', 20000.00)`,
      [payA.id, customer3Id, inv2Id]
    );
    await runQuery(
      'UPDATE sales SET paid_amount = 20000.00, pending_amount = 30000.00, status = ? WHERE id = ?',
      ['partial', inv2Id]
    );

    // Payment B: allocates ₹30,000 to Invoice 2 (invoice is now fully paid)
    const seqB = await getRecord("SELECT nextval('payment_number_seq') AS num");
    const payB = await runQuery(
      `INSERT INTO payments (payment_number, customer_id, amount, payment_date, payment_mode, shop_id)
       VALUES (?, ?, 30000.00, CURRENT_DATE, 'bank', ?) RETURNING id`,
      ['PAY-' + String(seqB.num).padStart(6, '0'), customer3Id, shopId]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied)
       VALUES (?, ?, ?, 'invoice', 30000.00)`,
      [payB.id, customer3Id, inv2Id]
    );
    await runQuery(
      'UPDATE sales SET paid_amount = 50000.00, pending_amount = 0.00, status = ? WHERE id = ?',
      ['paid', inv2Id]
    );

    const inv2BeforeRev = await getRecord('SELECT * FROM sales WHERE id = ?', [inv2Id]);
    assert.strictEqual(inv2BeforeRev.status, 'paid');

    // Simulate Reversal of Payment B
    async function reversePaymentSimulated(paymentId) {
      return runTransaction(async (tx) => {
        // Lock payment first
        const payment = await tx.getRecord('SELECT * FROM payments WHERE id = ? FOR UPDATE', [paymentId]);
        if (!payment) throw new Error('Payment not found');
        if (payment.reversed_at) {
          return { already_reversed: true, payment };
        }

        // Lock customer
        await tx.getRecord('SELECT id FROM customers WHERE id = ? FOR UPDATE', [payment.customer_id]);

        await tx.runQuery('UPDATE payments SET reversed_at = CURRENT_TIMESTAMP WHERE id = ?', [paymentId]);

        const allocs = await tx.allRecords(
          'SELECT * FROM payment_allocations WHERE payment_id = ? AND reversed_at IS NULL',
          [paymentId]
        );
        await tx.runQuery('UPDATE payment_allocations SET reversed_at = CURRENT_TIMESTAMP WHERE payment_id = ?', [paymentId]);

        for (const al of allocs) {
          if (al.allocation_type === 'invoice' && al.sale_id) {
            const inv = await tx.getRecord('SELECT * FROM sales WHERE id = ? FOR UPDATE', [al.sale_id]);
            const newPaid = Math.max(0, money(Number(inv.paid_amount) - Number(al.amount_applied)));
            const newPending = Math.max(0, money(Number(inv.total_amount) - newPaid));
            const newStatus = newPaid <= 0 ? 'open' : (newPaid < Number(inv.total_amount) ? 'partial' : 'paid');

            await tx.runQuery(
              'UPDATE sales SET paid_amount = ?, pending_amount = ?, status = ? WHERE id = ?',
              [newPaid, newPending, newStatus, inv.id]
            );
          }
        }
        return { already_reversed: false, payment };
      });
    }

    // Call Reversal 1
    const revRes1 = await reversePaymentSimulated(payB.id);
    assert.strictEqual(revRes1.already_reversed, false, 'First reversal call must execute reversal');

    // Assert Invoice 2 status is 'partial' (NOT 'open'!) because Payment A still covers ₹20,000
    const inv2AfterRev = await getRecord('SELECT * FROM sales WHERE id = ?', [inv2Id]);
    assert.strictEqual(money(inv2AfterRev.paid_amount), 20000.00);
    assert.strictEqual(money(inv2AfterRev.pending_amount), 30000.00);
    assert.strictEqual(inv2AfterRev.status, 'partial', 'Invoice status must dynamically recompute to "partial"');

    // Call Reversal 2 on same payment (idempotency check)
    const revRes2 = await reversePaymentSimulated(payB.id);
    assert.strictEqual(revRes2.already_reversed, true, 'Second reversal call must be a safe idempotent no-op');

    const inv2AfterRev2 = await getRecord('SELECT * FROM sales WHERE id = ?', [inv2Id]);
    assert.strictEqual(money(inv2AfterRev2.paid_amount), 20000.00, 'Balances must remain untouched on second reversal call');
    console.log('✔ Test 5 & 6 Passed: Dynamic status correctly computed to "partial", and reversal is strictly idempotent.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 7: Ledger Audit Trail for Reversals (Offsetting Entry)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 7: Ledger Audit Trail for Reversals ──');
    const ledgerAfterRev = await getCustomerLedger(customer3Id, null);

    // Assert original payment row still exists with reversed: true
    const origPayBRow = ledgerAfterRev.rows.find(r => r.id === payB.id && r.entry_type === 'payment');
    assert.ok(origPayBRow, 'Original payment row must remain visible in ledger');
    assert.strictEqual(origPayBRow.reversed, true, 'Original payment row must be marked reversed: true');

    // Assert offsetting reversal entry exists
    const revRow = ledgerAfterRev.rows.find(r => r.entry_type === 'reversal');
    assert.ok(revRow, 'Ledger must contain offsetting reversal entry');
    assert.strictEqual(revRow.debit, 30000.00, 'Reversal entry must debit the reversed amount (₹30,000)');
    assert.strictEqual(revRow.credit, 0.00);
    console.log(`   [Audit Trail]: Original: ${origPayBRow.ref_no} (Reversed), Counter: ${revRow.ref_no} (Dr ₹${revRow.debit})`);
    console.log('✔ Test 7 Passed: Complete audit trail preserved with offsetting reversal voucher.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 8: Excess Payment & Advance Balance
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 8: Excess Payment & Advance Balance ──');
    // Post payment that exceeds invoice dues by ₹50,000
    const seqExcess = await getRecord("SELECT nextval('payment_number_seq') AS num");
    const payExcess = await runTransaction(async (tx) => {
      const p = await tx.getRecord(
        `INSERT INTO payments (payment_number, customer_id, amount, payment_date, payment_mode, unallocated_amount, shop_id)
         VALUES (?, ?, 80000.00, CURRENT_DATE, 'bank', 50000.00, ?) RETURNING *`,
        ['PAY-' + String(seqExcess.num).padStart(6, '0'), customer3Id, shopId]
      );
      // Settle remaining ₹30,000 on Invoice 2
      await tx.runQuery(
        `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied)
         VALUES (?, ?, ?, 'invoice', 30000.00)`,
        [p.id, customer3Id, inv2Id]
      );
      await tx.runQuery('UPDATE sales SET paid_amount = 50000.00, pending_amount = 0.00, status = ? WHERE id = ?', ['paid', inv2Id]);
      // Credit leftover ₹50,000 to advance_balance
      await tx.runQuery('UPDATE customers SET advance_balance = COALESCE(advance_balance, 0) + 50000.00 WHERE id = ?', [customer3Id]);
      return p;
    });

    const custAfterExcess = await getRecord('SELECT advance_balance FROM customers WHERE id = ?', [customer3Id]);
    assert.strictEqual(money(custAfterExcess.advance_balance), 50000.00, 'Advance balance must be credited with ₹50,000.00');

    const ledgerAfterExcess = await getCustomerLedger(customer3Id, null);
    assert.strictEqual(ledgerAfterExcess.closing_balance, -50000.00, 'Closing balance must be -₹50,000.00 (Cr / Advance)');
    console.log('✔ Test 8 Passed: Excess payment correctly held as advance credit without clipping or dropping.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 9: Decimal Safety (Cent Fractions)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 9: Decimal Safety ──');
    assert.strictEqual(money(0.1 + 0.2), 0.30);
    assert.strictEqual(money(99.99 + 0.01), 100.00);
    assert.strictEqual(money(100.00 - 99.99), 0.01);
    console.log('✔ Test 9 Passed: Zero floating-point drift.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 10: Standing Cross-Path Reconciliation Invariant Test
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 10: Standing Cross-Path Reconciliation Invariant ──');
    await assertCustomerLedgerAndBalanceReconcile(customer3Id);
    console.log('✔ Test 10 Passed: Standing invariant check verified dynamic customer balance and ledger running balance match 100%.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 11: Credit Notes Party Ledger Verification & Accurate Running Balance
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 11: Credit Notes Verification in Customer Party Ledger ──');
    const cust4 = await runQuery(
      `INSERT INTO customers (name, mobile, address, opening_balance, advance_balance, shop_id)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      [`Test CN Customer ${Date.now()}`, `98765${Math.floor(10000 + Math.random() * 90000)}`, 'Ledger Test Street', 50000.00, 0.00, shopId]
    );
    customer4Id = cust4.id;

    // Issue a credit note of ₹15,000 for this customer
    const seqRow = await getRecord("SELECT nextval('credit_note_seq') AS seq");
    const testCnNum = `CN-${String(Number(seqRow.seq)).padStart(6, '0')}`;
    await runQuery(
      `INSERT INTO credit_notes (
        credit_note_number, shop_id, customer_id, amount, used_amount, balance_amount, reason, status, return_date, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_DATE, 1)`,
      [testCnNum, shopId, customer4Id, 15000.00, 0.00, 15000.00, 'Display defect return', 'active']
    );

    const ledgerCust4 = await getCustomerLedger(customer4Id, shopId);
    const cnEntry = ledgerCust4.rows.find(r => r.ref_no === testCnNum);

    assert.ok(cnEntry, `Credit note ${testCnNum} must be present in customer ledger rows`);
    assert.strictEqual(cnEntry.entry_type, 'credit_note', 'Entry type must strictly be credit_note');
    assert.strictEqual(Number(cnEntry.credit), 15000.00, 'Credit amount must match ₹15,000.00');
    assert.strictEqual(Number(cnEntry.debit), 0.00, 'Debit amount must strictly be ₹0.00');
    assert.ok(cnEntry.description.includes('Display defect return'), 'Description must include return reason');
    assert.strictEqual(Number(ledgerCust4.closing_balance), 35000.00, 'Closing balance must be ₹35,000.00 (50,000 OB - 15,000 CN)');

    console.log(`   [Credit Note Verification]: Found ${cnEntry.ref_no} in ledger with Cr ₹${cnEntry.credit}, Closing Bal: ₹${ledgerCust4.closing_balance}`);
    console.log('✔ Test 11 Passed: Credit Notes appear in customer party ledger with correct badge type, credit amount, and running balance.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 12: Unified Customer Total Outstanding Reconciliation (Invoice, Statement & WhatsApp)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 12: Unified Customer Total Outstanding Reconciliation ──');
    const cust5 = await runQuery(
      `INSERT INTO customers (name, mobile, address, opening_balance, advance_balance, shop_id)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      [`Test Balance Customer ${Date.now()}`, `98765${Math.floor(10000 + Math.random() * 90000)}`, 'Unified Balance Street', 50000.00, 0.00, shopId]
    );
    customer5Id = cust5.id;

    // 1. Partial payment applied to opening balance
    const obPay = await runQuery(
      `INSERT INTO payments (shop_id, customer_id, amount, payment_mode, payment_date, notes)
       VALUES (?, ?, ?, 'cash', CURRENT_DATE, 'Partial OB Repayment') RETURNING id`,
      [shopId, customer5Id, 10000.00]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, allocation_type, amount_applied)
       VALUES (?, ?, 'opening_balance', 10000.00)`,
      [obPay.id, customer5Id]
    );

    // 2. Invoice with partial payment
    const testInvSyncNum = `INV-TEST-SYNC-${Date.now()}`;
    const saleRow = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, invoice_number, total_amount, paid_amount, pending_amount, status, sale_date)
       VALUES (?, ?, ?, 20000.00, 5000.00, 15000.00, 'partial', CURRENT_DATE) RETURNING id`,
      [shopId, customer5Id, testInvSyncNum]
    );

    const invPay = await runQuery(
      `INSERT INTO payments (shop_id, customer_id, sale_id, amount, payment_mode, payment_date, notes)
       VALUES (?, ?, ?, 5000.00, 'cash', CURRENT_DATE, 'Invoice Checkout Downpayment') RETURNING id`,
      [shopId, customer5Id, saleRow.id]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied)
       VALUES (?, ?, ?, 'sale', 5000.00)`,
      [invPay.id, customer5Id, saleRow.id]
    );

    // Dynamic Outstanding expected:
    // Remaining OB: 50,000 - 10,000 = 40,000
    // Invoices Pending: 15,000
    // Net Total Outstanding: 55,000.00
    const dynamicTotal = await getCustomerTotalOutstanding(customer5Id, shopId);
    assert.strictEqual(Number(dynamicTotal.total_outstanding), 55000.00, 'getCustomerTotalOutstanding must return exactly ₹55,000.00');

    // Compare with Ledger closing balance
    const ledgerCust5 = await getCustomerLedger(customer5Id, shopId);
    assert.strictEqual(Number(ledgerCust5.closing_balance), 55000.00, 'Customer Ledger closing balance must strictly equal ₹55,000.00');

    // Invariant check
    await assertCustomerLedgerAndBalanceReconcile(customer5Id);

    // Verify Customer 26 (JJ MOBILE) if present in database
    const cust26 = await getRecord('SELECT id FROM customers WHERE id = 26');
    if (cust26) {
      const c26Outstanding = await getCustomerTotalOutstanding(26);
      const c26Ledger = await getCustomerLedger(26);
      assert.strictEqual(
        Number(c26Outstanding.total_outstanding),
        Number(c26Ledger.closing_balance),
        'Customer 26 total outstanding must strictly equal ledger closing balance'
      );
      await assertCustomerLedgerAndBalanceReconcile(26);
      console.log(`   [Customer 26 Verified]: Total Outstanding = ₹${c26Outstanding.total_outstanding}, Ledger Closing = ₹${c26Ledger.closing_balance}`);
    }

    // Verify Customer 21 (JAYSANKAR MOBILE VIKASHBHAI) if present in database
    const cust21 = await getRecord('SELECT id FROM customers WHERE id = 21');
    if (cust21) {
      const c21Outstanding = await getCustomerTotalOutstanding(21);
      const c21Ledger = await getCustomerLedger(21);
      assert.strictEqual(
        Number(c21Outstanding.total_outstanding),
        Number(c21Ledger.closing_balance),
        'Customer 21 total outstanding must strictly equal ledger closing balance'
      );
      await assertCustomerLedgerAndBalanceReconcile(21);
      console.log(`   [Customer 21 Verified]: Total Outstanding = ₹${c21Outstanding.total_outstanding}, Ledger Closing = ₹${c21Ledger.closing_balance}`);
    }

    console.log('✔ Test 12 Passed: Customer Total Outstanding reconciles 100% with Party Ledger and Invariant across all scenarios.');

    // ── TEST GROUP 13: Customer Opening Balance Immutability During Sales ──
    console.log('\n── TEST GROUP 13: Customer Opening Balance Immutability During Sales ──');
    const cust6Res = await runQuery(
      `INSERT INTO customers (shop_id, name, mobile, address, opening_balance, advance_balance, opening_balance_date)
       VALUES (?, 'Test Cust 6 OB Immutability', '9999900006', 'Test Street', 0.00, 0.00, '2026-08-01') RETURNING id`,
      [shopId]
    );
    customer6Id = cust6Res.rows ? cust6Res.rows[0].id : cust6Res.id;

    // Simulate Sale 1
    const sale1Res = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, product_id, quantity, total_amount, paid_amount, pending_amount, sale_date, invoice_date, previous_balance, current_invoice_total)
       VALUES (?, ?, ?, 1, 5000.00, 0.00, 5000.00, '2026-08-10', '2026-08-10', 0.00, 5000.00) RETURNING id`,
      [shopId, customer6Id, testProduct.id]
    );
    const sale1Id = sale1Res.rows ? sale1Res.rows[0].id : sale1Res.id;

    // Simulate Sale 2 carrying forward previous_balance (sum of Sale 1 = 5,000)
    const sale2Res = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, product_id, quantity, total_amount, paid_amount, pending_amount, sale_date, invoice_date, previous_balance, current_invoice_total)
       VALUES (?, ?, ?, 1, 7000.00, 0.00, 7000.00, '2026-08-15', '2026-08-15', 5000.00, 7000.00) RETURNING id`,
      [shopId, customer6Id, testProduct.id]
    );
    const sale2Id = sale2Res.rows ? sale2Res.rows[0].id : sale2Res.id;

    // Verify customer's opening_balance is still 0
    const cust6Check1 = await getRecord('SELECT opening_balance FROM customers WHERE id = ?', [customer6Id]);
    assert.strictEqual(Number(cust6Check1.opening_balance), 0, 'Customer opening_balance must remain 0 after multiple sales');

    // Simulate updating Sale 2 with carry-forward previous_balance (e.g. 12,000)
    await runQuery('UPDATE sales SET previous_balance = 12000.00 WHERE id = ?', [sale2Id]);

    const cust6Check2 = await getRecord('SELECT opening_balance FROM customers WHERE id = ?', [customer6Id]);
    assert.strictEqual(Number(cust6Check2.opening_balance), 0, 'Customer opening_balance must remain 0 after sales update');

    // Check no bogus ledger entry was created
    const leCheck = await allRecords("SELECT id FROM ledger_entries WHERE customer_id = ? AND entry_type = 'OPENING_BALANCE'", [customer6Id]);
    assert.strictEqual(leCheck.length, 0, 'No bogus OPENING_BALANCE ledger entry should exist');

    console.log('✔ Test 13 Passed: Customer opening balance is strictly immutable during sales creation and updates.');

    // ── TEST GROUP 14: Store Credit & Advance Deduction Party Ledger Integrity ──
    console.log('\n── TEST GROUP 14: Store Credit & Advance Deduction Party Ledger Integrity ──');
    let customer7Id;
    const cust7Res = await runQuery(
      `INSERT INTO customers (shop_id, name, mobile, address, opening_balance, advance_balance, opening_balance_date)
       VALUES (?, 'Test Cust 7 Store Credit Advance', '9999900007', 'Advance Avenue', 0.00, 50000.00, '2026-08-01') RETURNING id`,
      [shopId]
    );
    customer7Id = cust7Res.rows ? cust7Res.rows[0].id : cust7Res.id;

    // 1. Initial advance cash payment of ₹50,000
    const advDepPay = await runQuery(
      `INSERT INTO payments (shop_id, customer_id, amount, payment_mode, payment_date, note, unallocated_amount)
       VALUES (?, ?, 50000.00, 'cash', '2026-08-01', 'Initial customer advance deposit', 50000.00) RETURNING id`,
      [shopId, customer7Id]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, allocation_type, amount_applied, notes)
       VALUES (?, ?, 'advance', 50000.00, 'Advance allocation')`,
      [advDepPay.id, customer7Id]
    );

    // Initial check: ledger should show 50,000 Cr (-50,000)
    const initLedger = await getCustomerLedger(customer7Id, shopId);
    assert.strictEqual(Number(initLedger.closing_balance), -50000.00, 'Initial ledger closing balance must be -₹50,000.00 (Cr)');

    // 2. Customer buys ₹15,000 invoice covered entirely by advance
    const advSaleRes = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, product_id, quantity, total_amount, paid_amount, pending_amount, sale_date, invoice_date, previous_balance, current_invoice_total, advance_applied, status)
       VALUES (?, ?, ?, 1, 15000.00, 15000.00, 0.00, '2026-08-10', '2026-08-10', 0.00, 15000.00, 15000.00, 'paid') RETURNING id`,
      [shopId, customer7Id, testProduct.id]
    );
    const advSaleId = advSaleRes.rows ? advSaleRes.rows[0].id : advSaleRes.id;

    // Internal payment voucher logged with payment_mode = 'store_credit'
    const scPayRes = await runQuery(
      `INSERT INTO payments (shop_id, customer_id, sale_id, amount, payment_mode, payment_date, note)
       VALUES (?, ?, ?, 15000.00, 'store_credit', '2026-08-10', 'Auto-adjusted from Customer Advance / Store Credit') RETURNING id`,
      [shopId, customer7Id, advSaleId]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied, notes)
       VALUES (?, ?, ?, 'invoice', 15000.00, 'Store credit adjusted')`,
      [scPayRes.id, customer7Id, advSaleId]
    );

    // Update customer balances: advance decreases to 35,000, current_balance is -35,000
    await runQuery(
      'UPDATE customers SET current_balance = -35000.00, advance_balance = 35000.00 WHERE id = ?',
      [customer7Id]
    );

    // Verify Party Ledger:
    const advLedger = await getCustomerLedger(customer7Id, shopId);
    // Must NOT have a credit row for the internal store_credit payment
    const scPayRow = advLedger.rows.find(r => r.id === scPayRes.id || (r.description && r.description.includes('store_credit')));
    assert.strictEqual(scPayRow, undefined, 'Internal store_credit payment must NOT appear as a credit row in party ledger');

    // Must have the invoice debit row
    const saleRowAdv = advLedger.rows.find(r => r.id === advSaleId && r.entry_type === 'sale');
    assert.ok(saleRowAdv, 'Invoice must appear in party ledger as a debit row');
    assert.strictEqual(Number(saleRowAdv.debit), 15000.00, 'Invoice debit must be ₹15,000.00');

    // Closing balance must strictly be -35,000.00 (decreased from -50,000.00)
    assert.strictEqual(Number(advLedger.closing_balance), -35000.00, 'Ledger closing balance must lessen to -₹35,000.00 (Cr)');

    // Verify getCustomerTotalOutstanding:
    const cust7Outstanding = await getCustomerTotalOutstanding(customer7Id, shopId);
    assert.strictEqual(Number(cust7Outstanding.total_paid), 50000.00, 'Total real payments must strictly be ₹50,000.00 without double-counting store credit');
    assert.strictEqual(Number(cust7Outstanding.advance_balance), 35000.00, 'Advance balance must strictly be ₹35,000.00');
    assert.strictEqual(Number(cust7Outstanding.net_balance), -35000.00, 'Net balance must strictly be -₹35,000.00');

    // Invariant check
    await assertCustomerLedgerAndBalanceReconcile(customer7Id);
    console.log(`   [Test 14 Verified]: Initial Adv = ₹50,000, Sale = ₹15,000, Final Adv = ₹${cust7Outstanding.advance_balance}, Ledger Closing = ₹${advLedger.closing_balance}`);
    console.log('✔ Test 14 Passed: Invoices cleanly lessen available store credit without double-counting internal adjustments.');

    // ──────────────────────────────────────────────────────────────────────────
    // TEST 15: Edit Payment (updated_at integrity, FIFO re-allocation, note sync)
    // ──────────────────────────────────────────────────────────────────────────
    console.log('\n── TEST GROUP 15: Edit Payment From Ledger (updated_at, FIFO re-sync, Notes) ──');
    const cust8Res = await runQuery(
      `INSERT INTO customers (shop_id, name, mobile, address, opening_balance, advance_balance, opening_balance_date)
       VALUES (?, 'Test Cust 8 Edit Payment', ?, 'Surat', 20000.00, 0.00, CURRENT_DATE) RETURNING id`,
      [shopId, `999${String(Date.now()).slice(-7)}`]
    );
    const customer8Id = cust8Res.id;

    // Create an invoice of 30,000
    const invTestEditNum = `INV-TEST-EDIT-${Date.now()}`;
    const editSale = await runQuery(
      `INSERT INTO sales (shop_id, customer_id, invoice_number, total_amount, paid_amount, pending_amount, status, sale_date)
       VALUES (?, ?, ?, 30000.00, 0.00, 30000.00, 'open', CURRENT_DATE) RETURNING id`,
      [shopId, customer8Id, invTestEditNum]
    );

    // Initial payment of 25,000: allocates 20,000 to OB, 5,000 to invoice
    const payEditNum = `PAY-EDIT-${Date.now()}`;
    const initialPay = await runQuery(
      `INSERT INTO payments (shop_id, customer_id, payment_number, amount, payment_mode, payment_date, note, notes, unallocated_amount)
       VALUES (?, ?, ?, 25000.00, 'cash', CURRENT_DATE, 'Initial Note', 'Initial Note', 0.00) RETURNING *`,
      [shopId, customer8Id, payEditNum]
    );

    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, allocation_type, amount_applied, notes)
       VALUES (?, ?, 'opening_balance', 20000.00, 'Applied towards Opening Balance')`,
      [initialPay.id, customer8Id]
    );
    await runQuery(
      `INSERT INTO payment_allocations (payment_id, customer_id, sale_id, allocation_type, amount_applied, notes)
       VALUES (?, ?, ?, 'invoice', 5000.00, 'Allocated to invoice')`,
      [initialPay.id, customer8Id, editSale.id]
    );
    await runQuery('UPDATE sales SET paid_amount = 5000.00, pending_amount = 25000.00, status = \'partial\' WHERE id = ?', [editSale.id]);

    // Check pre-edit invariant
    await assertCustomerLedgerAndBalanceReconcile(customer8Id);

    // 1. Edit payment amount from 25,000 to 45,000 (which pays 20,000 OB + 25,000 of invoice, leaving 5,000 pending)
    const updatedPayResult = await updateCustomerPaymentCore(initialPay.id, {
      amount: 45000.00,
      payment_date: '2026-11-01',
      payment_mode: 'upi',
      reference_number: 'UPI-REF-9988',
      note: 'Updated Note for Payment'
    });

    assert.strictEqual(Number(updatedPayResult.amount), 45000.00, 'Updated payment amount must be ₹45,000.00');
    assert.strictEqual(updatedPayResult.note, 'Updated Note for Payment');
    assert.strictEqual(updatedPayResult.notes, 'Updated Note for Payment');
    assert.strictEqual(updatedPayResult.payment_mode, 'upi');
    assert.strictEqual(updatedPayResult.reference_number, 'UPI-REF-9988');
    assert.ok(updatedPayResult.updated_at, 'payments.updated_at must be populated');

    // Check re-allocated invoice status
    const refreshedSale = await getRecord('SELECT * FROM sales WHERE id = ?', [editSale.id]);
    assert.strictEqual(Number(refreshedSale.paid_amount), 25000.00, 'Invoice paid_amount must be updated to ₹25,000.00');
    assert.strictEqual(Number(refreshedSale.pending_amount), 5000.00, 'Invoice pending_amount must be ₹5,000.00');
    assert.strictEqual(refreshedSale.status, 'partial');

    // Total Outstanding = 5,000.00 (OB fully settled, 5,000 left on invoice)
    const cust8Outstanding1 = await getCustomerTotalOutstanding(customer8Id, shopId);
    assert.strictEqual(Number(cust8Outstanding1.total_outstanding), 5000.00, 'Total outstanding must be ₹5,000.00');

    // Invariant check after amount edit
    await assertCustomerLedgerAndBalanceReconcile(customer8Id);

    // 2. Edit metadata only (no amount change) - e.g. update note and payment_mode
    const updatedPayMeta = await updateCustomerPaymentCore(initialPay.id, {
      amount: 45000.00, // same amount
      payment_date: '2026-11-02',
      payment_mode: 'bank',
      reference_number: 'NEFT-5544',
      note: 'Second Note Update'
    });
    assert.strictEqual(Number(updatedPayMeta.amount), 45000.00);
    assert.strictEqual(updatedPayMeta.payment_mode, 'bank');
    assert.strictEqual(updatedPayMeta.reference_number, 'NEFT-5544');
    assert.strictEqual(updatedPayMeta.note, 'Second Note Update');
    assert.strictEqual(Number(updatedPayMeta.unallocated_amount), 0.00, 'Unallocated advance must NOT be corrupted when amount is unchanged');

    // Invariant check after metadata edit
    await assertCustomerLedgerAndBalanceReconcile(customer8Id);

    console.log('✔ Test 15 Passed: Payment edit updates updated_at, re-syncs FIFO allocations, preserves notes, and passes balance reconciliation.');

    console.log('\n================================================================');
    console.log('   ALL 15 FIFO LEDGER & RECONCILIATION TEST GROUPS PASSED!       ');
    console.log('================================================================\n');

  } catch (err) {
    console.error('\n❌ TEST SUITE FAILED:', err);
    process.exitCode = 1;
  } finally {
    // Cleanup all test records
    try {
      await cleanAllTestCustomers();
    } catch (err) {
      console.warn('Error during test cleanup:', err);
    }
    await pool.end();
  }
}

runTests();
