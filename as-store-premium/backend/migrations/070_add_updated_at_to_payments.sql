-- Migration 070: Add updated_at column to payments table
-- Ensures payments editing from Party Ledger and API routes can update timestamps safely

ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;

-- Create index on updated_at for audit and syncing
CREATE INDEX IF NOT EXISTS idx_payments_updated_at ON payments(updated_at);
