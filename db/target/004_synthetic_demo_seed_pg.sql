-- =============================================================================
-- Handrail Synthetic Demo Target Fixture Seed & Idempotent Reset (PostgreSQL)
-- =============================================================================
-- DISPOSABLE SYNTHETIC DEMO DATA ONLY — NEVER RUN AGAINST A CUSTOMER DATABASE.
--
-- Canonical action: customer.set_support_tier@1 (table_update + atomic receipt)
-- Deterministic dataset: cus_101 .. cus_105 (identical baseline on every reset)
--   cus_101 -> standard (v1): shadow evaluation & standard->priority happy path
--   cus_102 -> standard (v1): synthetic live approval -> apply -> readback -> undo
--   cus_103 -> priority (v3): NO_OP unchanged tier (zero target mutation)
--   cus_104 -> standard (v2): stale-version / concurrent drift rejection (STALE)
--   cus_105 -> standard (v4): lost-ACK commit -> RECONCILIATION_REQUIRED readback
-- =============================================================================

DO $$
BEGIN
  IF current_database() NOT IN ('crm_target', 'handrail_target_test') THEN
    RAISE EXCEPTION 'Refusing Handrail synthetic demo seed/reset on non-demo database "%" (allowed: crm_target, handrail_target_test)', current_database();
  END IF;
  IF current_setting('handrail.demo_seed_blocked', true) = 'true' THEN
    RAISE EXCEPTION 'Refusing Handrail synthetic demo seed/reset: handrail.demo_seed_blocked=true';
  END IF;
END
$$;

BEGIN;

DELETE FROM handrail_execution_receipt;
DELETE FROM customers;

INSERT INTO customers (
  customer_id,
  account_name,
  support_tier,
  email,
  phone,
  payment_reference,
  version,
  updated_at
) VALUES
  (
    'cus_101',
    'Northstar Enterprise [SYNTHETIC]',
    'standard',
    'cfo@northstar.synthetic.invalid',
    '+1-555-0101',
    'syn_pay_ref_901',
    1,
    '2026-12-27T00:00:00.000Z'::timestamptz
  ),
  (
    'cus_102',
    'Vanguard Retail [SYNTHETIC]',
    'standard',
    'ops@vanguard.synthetic.invalid',
    '+1-555-0102',
    'syn_pay_ref_902',
    1,
    '2026-12-27T00:00:00.000Z'::timestamptz
  ),
  (
    'cus_103',
    'Harbor Health [SYNTHETIC]',
    'priority',
    'it@harbor.synthetic.invalid',
    '+1-555-0103',
    'syn_pay_ref_903',
    3,
    '2026-12-27T00:00:00.000Z'::timestamptz
  ),
  (
    'cus_104',
    'Summit Freight [SYNTHETIC]',
    'standard',
    'eng@summit.synthetic.invalid',
    '+1-555-0104',
    'syn_pay_ref_904',
    2,
    '2026-12-27T00:00:00.000Z'::timestamptz
  ),
  (
    'cus_105',
    'Redwood Bio [SYNTHETIC]',
    'standard',
    'sec@redwood.synthetic.invalid',
    '+1-555-0105',
    'syn_pay_ref_905',
    4,
    '2026-12-27T00:00:00.000Z'::timestamptz
  );

COMMIT;
