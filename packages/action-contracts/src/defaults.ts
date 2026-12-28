/**
 * Default registered pilot action definitions (Handbook §7.5 & ADR-007).
 */

export const DEFAULT_CUSTOMER_SET_SUPPORT_TIER_YAML = `
action: customer.set_support_tier
version: 1
connection: crm_primary
target:
  table: customers
  primary_key: [customer_id]
  concurrency_columns: [version, updated_at]
selectors:
  - name: customer_id
    type: string
    required: true
    unique: true
writable_columns:
  support_tier:
    type: enum
    values: [standard, priority]
limits:
  max_rows: 1
  allowed_environments: [pilot-shadow, staging, production]
  production_requires_human_approval: true
sensitivity:
  display_columns: [customer_id, support_tier]
  redact_columns: [email, phone, payment_reference]
undo:
  mode: conditional_restore_changed_columns
  require_current_value_equals_applied_value: true
  default_atomicity: all_or_nothing
`;
