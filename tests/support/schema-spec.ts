/**
 * Portable Logical Schema Specification (Plan §7.3).
 * Uses strictly 6 portable type classes:
 *   uuid_text | text | int64 | bool | timestamp_utc | json_payload
 *
 * Generates checked-in DDL for PostgreSQL, MySQL 8.4, and SQLite 3.54+ STRICT.
 */

export type PortableType =
  | "uuid_text"
  | "text"
  | "int64"
  | "bool"
  | "timestamp_utc"
  | "json_payload";

export type DbEngine = "postgres" | "mysql" | "sqlite";

export interface ColumnSpec {
  name: string;
  type: PortableType;
  nullable?: boolean;
  defaultSql?: Partial<Record<DbEngine, string>>;
  longText?: boolean;
  checkIn?: readonly string[];
}

export interface ForeignKeySpec {
  columns: string[];
  refTable: string;
  refColumns: string[];
}

export interface IndexSpec {
  name: string;
  columns: string[];
  unique?: boolean;
}

export interface TableSpec {
  name: string;
  columns: ColumnSpec[];
  primaryKey: string[];
  uniqueConstraints?: string[][];
  foreignKeys?: ForeignKeySpec[];
  indexes?: IndexSpec[];
  appendOnly?: boolean;
}

export const CONTROL_PLANE_TABLES: TableSpec[] = [
  {
    name: "organizations",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "name", type: "text" },
      { name: "region", type: "text" },
      { name: "status", type: "text", checkIn: ["active", "suspended"] },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
  },
  {
    name: "tenants",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "organization_id", type: "uuid_text" },
      { name: "isolation_mode", type: "text" },
      { name: "retention_days", type: "int64" },
      { name: "status", type: "text", checkIn: ["active", "disabled"] },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [{ columns: ["organization_id"], refTable: "organizations", refColumns: ["id"] }],
  },
  {
    name: "environments",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "name", type: "text" },
      { name: "write_enabled", type: "bool" },
      { name: "kill_switch_state", type: "bool" },
      { name: "kill_switch_reason", type: "text", nullable: true },
      { name: "updated_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "name"]],
    foreignKeys: [{ columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] }],
  },
  {
    name: "users",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "external_subject", type: "text" },
      { name: "role", type: "text" },
      { name: "status", type: "text", checkIn: ["active", "disabled"] },
      { name: "mfa_verified", type: "bool" },
      { name: "password_hash", type: "text", nullable: true },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "external_subject"]],
    foreignKeys: [{ columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] }],
  },
  {
    name: "agent_clients",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "environment_id", type: "uuid_text" },
      { name: "client_id", type: "text" },
      { name: "key_id", type: "text" },
      { name: "token_hash", type: "text" },
      { name: "audience", type: "text" },
      { name: "scopes_json", type: "json_payload" },
      { name: "expires_at", type: "timestamp_utc" },
      { name: "revoked_at", type: "timestamp_utc", nullable: true },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["key_id"], ["tenant_id", "client_id"]],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["environment_id"], refTable: "environments", refColumns: ["id"] },
    ],
  },
  {
    name: "edge_gateways",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "environment_id", type: "uuid_text" },
      { name: "edge_name", type: "text" },
      { name: "bundle_version", type: "int64" },
      { name: "last_heartbeat_at", type: "timestamp_utc", nullable: true },
      { name: "status", type: "text" },
    ],
    primaryKey: ["id"],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["environment_id"], refTable: "environments", refColumns: ["id"] },
    ],
  },
  {
    name: "db_connections",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "environment_id", type: "uuid_text" },
      { name: "connection_name", type: "text" },
      { name: "engine", type: "text", checkIn: ["postgres", "mysql", "sqlite"] },
      { name: "tls_mode", type: "text" },
      { name: "allowed_schemas_json", type: "json_payload" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "environment_id", "connection_name"]],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["environment_id"], refTable: "environments", refColumns: ["id"] },
    ],
  },
  {
    name: "action_definitions",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "action_name", type: "text" },
      { name: "version", type: "int64" },
      { name: "definition_json", type: "json_payload" },
      { name: "max_rows", type: "int64" },
      { name: "enabled", type: "bool" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "action_name", "version"]],
    foreignKeys: [{ columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] }],
  },
  {
    name: "policy_versions",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "environment_id", type: "uuid_text" },
      { name: "version", type: "int64" },
      { name: "digest", type: "text" },
      { name: "rules_json", type: "json_payload" },
      { name: "signature", type: "text" },
      { name: "kid", type: "text" },
      { name: "valid_until", type: "timestamp_utc" },
      { name: "published_by", type: "uuid_text" },
      { name: "published_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "environment_id", "version"]],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["environment_id"], refTable: "environments", refColumns: ["id"] },
    ],
  },
  {
    name: "signing_keys",
    columns: [
      { name: "kid", type: "text" },
      { name: "public_key_pem", type: "text", longText: true },
      { name: "status", type: "text", checkIn: ["active", "grace", "retired"] },
      { name: "not_after", type: "timestamp_utc", nullable: true },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["kid"],
  },
  {
    name: "change_proposals",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "environment_id", type: "uuid_text" },
      { name: "agent_id", type: "uuid_text" },
      { name: "action_name", type: "text" },
      { name: "action_version", type: "int64" },
      { name: "policy_version_id", type: "uuid_text" },
      { name: "policy_version", type: "int64" },
      { name: "policy_digest", type: "text" },
      { name: "mode", type: "text", checkIn: ["shadow", "live"] },
      { name: "status", type: "text" },
      { name: "terminal_reason", type: "text", nullable: true },
      { name: "decision_source", type: "text", nullable: true },
      { name: "reconciliation_required", type: "bool" },
      { name: "reconciliation_attempts", type: "int64" },
      { name: "parameters_json", type: "json_payload" },
      { name: "request_digest", type: "text" },
      { name: "preview_digest", type: "text", nullable: true },
      { name: "target_set_digest", type: "text", nullable: true },
      { name: "idempotency_key_hash", type: "text" },
      { name: "reason", type: "text", longText: true },
      { name: "revision", type: "int64" },
      { name: "expires_at", type: "timestamp_utc" },
      { name: "undo_expires_at", type: "timestamp_utc", nullable: true },
      { name: "created_at", type: "timestamp_utc" },
      { name: "updated_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["environment_id"], refTable: "environments", refColumns: ["id"] },
      { columns: ["agent_id"], refTable: "agent_clients", refColumns: ["id"] },
      { columns: ["policy_version_id"], refTable: "policy_versions", refColumns: ["id"] },
    ],
    indexes: [{ name: "idx_proposals_tenant_status", columns: ["tenant_id", "status", "created_at"] }],
  },
  {
    name: "proposal_row_snapshots",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "row_count", type: "int64" },
      { name: "pk_set_digest", type: "text" },
      { name: "redacted_diff_json", type: "json_payload" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["proposal_id"]],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["proposal_id"], refTable: "change_proposals", refColumns: ["id"] },
    ],
  },
  {
    name: "approval_decisions",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "decision", type: "text", checkIn: ["approved", "rejected"] },
      { name: "reviewer_id", type: "uuid_text" },
      { name: "exact_preview_digest", type: "text" },
      { name: "policy_version", type: "int64" },
      { name: "artifact_json", type: "json_payload", nullable: true },
      { name: "reason", type: "text", longText: true },
      { name: "consumed_at", type: "timestamp_utc", nullable: true },
      { name: "expires_at", type: "timestamp_utc" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["proposal_id"], refTable: "change_proposals", refColumns: ["id"] },
    ],
  },
  {
    name: "execution_records",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "lease_id", type: "uuid_text" },
      { name: "epoch", type: "int64" },
      { name: "status", type: "text" },
      { name: "receipt_id", type: "text", nullable: true },
      { name: "affected_row_count", type: "int64" },
      { name: "effect_digest", type: "text", nullable: true },
      { name: "error_code", type: "text", nullable: true },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["proposal_id"], refTable: "change_proposals", refColumns: ["id"] },
    ],
  },
  {
    name: "compensation_records",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "status", type: "text", checkIn: ["UNDO_PENDING", "UNDONE", "UNDO_BLOCKED", "FAILED"] },
      { name: "changed_columns_json", type: "json_payload" },
      { name: "undo_digest", type: "text", nullable: true },
      { name: "blocked_reason", type: "text", nullable: true },
      { name: "actor_id", type: "uuid_text" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["proposal_id"], refTable: "change_proposals", refColumns: ["id"] },
    ],
  },
  {
    name: "idempotency_records",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "agent_id", type: "uuid_text" },
      { name: "action_scope", type: "text" },
      { name: "key_hash", type: "text" },
      { name: "request_fingerprint", type: "text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "agent_id", "action_scope", "key_hash"]],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["proposal_id"], refTable: "change_proposals", refColumns: ["id"] },
    ],
  },
  {
    name: "audit_events",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "aggregate_id", type: "uuid_text" },
      { name: "sequence", type: "int64" },
      { name: "event_type", type: "text" },
      { name: "actor_id", type: "text" },
      { name: "actor_role", type: "text" },
      { name: "payload_json", type: "json_payload" },
      { name: "prev_hash", type: "text", nullable: true },
      { name: "digest", type: "text" },
      { name: "occurred_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    uniqueConstraints: [["tenant_id", "aggregate_id", "sequence"]],
    foreignKeys: [{ columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] }],
    appendOnly: true,
  },
  {
    name: "audit_checkpoints",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "aggregate_id", type: "uuid_text" },
      { name: "last_seq", type: "int64" },
      { name: "last_event_digest", type: "text" },
      { name: "hmac", type: "text" },
      { name: "storage_ref", type: "text" },
      { name: "exported_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [{ columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] }],
  },
  {
    name: "outbox_events",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "environment_id", type: "uuid_text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "task_type", type: "text" },
      { name: "delivery_state", type: "text", checkIn: ["pending", "leased", "completed", "dead_letter"] },
      { name: "lease_id", type: "uuid_text", nullable: true },
      { name: "epoch", type: "int64" },
      { name: "lease_expires_at", type: "timestamp_utc", nullable: true },
      { name: "attempts", type: "int64" },
      { name: "next_attempt_at", type: "timestamp_utc" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [
      { columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] },
      { columns: ["proposal_id"], refTable: "change_proposals", refColumns: ["id"] },
    ],
    indexes: [{ name: "idx_outbox_claim", columns: ["environment_id", "delivery_state", "next_attempt_at"] }],
  },
  {
    name: "webhook_subscriptions",
    columns: [
      { name: "id", type: "uuid_text" },
      { name: "tenant_id", type: "uuid_text" },
      { name: "url", type: "text" },
      { name: "secret_hash", type: "text" },
      { name: "enabled", type: "bool" },
      { name: "created_at", type: "timestamp_utc" },
    ],
    primaryKey: ["id"],
    foreignKeys: [{ columns: ["tenant_id"], refTable: "tenants", refColumns: ["id"] }],
  },
];

export const TARGET_FIXTURE_TABLES: TableSpec[] = [
  {
    name: "customers",
    columns: [
      { name: "customer_id", type: "text" },
      { name: "account_name", type: "text" },
      { name: "support_tier", type: "text", checkIn: ["standard", "priority"] },
      { name: "email", type: "text" },
      { name: "phone", type: "text" },
      { name: "payment_reference", type: "text" },
      { name: "version", type: "int64" },
      { name: "updated_at", type: "timestamp_utc" },
    ],
    primaryKey: ["customer_id"],
    indexes: [{ name: "idx_customers_support_tier", columns: ["support_tier"] }],
  },
  {
    name: "handrail_execution_receipt",
    columns: [
      { name: "receipt_id", type: "uuid_text" },
      { name: "proposal_id", type: "uuid_text" },
      { name: "kind", type: "text", checkIn: ["apply", "undo"] },
      { name: "request_digest", type: "text" },
      { name: "target_set_digest", type: "text" },
      { name: "affected_count", type: "int64" },
      { name: "effect_digest", type: "text" },
      { name: "lease_id", type: "uuid_text" },
      { name: "epoch", type: "int64" },
      { name: "action_version", type: "int64" },
      { name: "policy_version", type: "int64" },
      { name: "applied_values_json", type: "json_payload" },
      { name: "executed_at", type: "timestamp_utc" },
    ],
    primaryKey: ["receipt_id"],
    uniqueConstraints: [["proposal_id", "kind", "request_digest"]],
  },
];

function mapColumnType(col: ColumnSpec, engine: DbEngine): string {
  switch (col.type) {
    case "uuid_text":
      if (engine === "postgres") return "uuid";
      if (engine === "mysql") return "CHAR(36)";
      return "TEXT";
    case "text":
      if (engine === "postgres") return "text";
      if (engine === "mysql") return col.longText ? "TEXT" : "VARCHAR(255)";
      return "TEXT";
    case "int64":
      if (engine === "postgres") return "bigint";
      if (engine === "mysql") return "BIGINT";
      return "INTEGER";
    case "bool":
      if (engine === "postgres") return "boolean";
      if (engine === "mysql") return "TINYINT(1)";
      return "INTEGER";
    case "timestamp_utc":
      if (engine === "postgres") return "timestamptz";
      if (engine === "mysql") return "DATETIME(6)";
      return "TEXT";
    case "json_payload":
      if (engine === "postgres") return "jsonb";
      if (engine === "mysql") return "JSON";
      return "TEXT";
  }
}

function generateAppendOnlyTriggers(tableName: string, engine: DbEngine): string[] {
  if (engine === "sqlite") {
    return [
      `CREATE TRIGGER IF NOT EXISTS ${tableName}_no_update BEFORE UPDATE ON ${tableName} BEGIN SELECT RAISE(ABORT, '${tableName} is append-only'); END;`,
      `CREATE TRIGGER IF NOT EXISTS ${tableName}_no_delete BEFORE DELETE ON ${tableName} BEGIN SELECT RAISE(ABORT, '${tableName} is append-only'); END;`,
    ];
  }
  if (engine === "postgres") {
    return [
      `CREATE OR REPLACE FUNCTION handrail_prevent_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END; $$;`,
      `DROP TRIGGER IF EXISTS ${tableName}_no_update ON ${tableName};`,
      `CREATE TRIGGER ${tableName}_no_update BEFORE UPDATE OR DELETE ON ${tableName} FOR EACH ROW EXECUTE FUNCTION handrail_prevent_mutation();`,
    ];
  }
  return [
    `DROP TRIGGER IF EXISTS ${tableName}_no_update;`,
    `CREATE TRIGGER ${tableName}_no_update BEFORE UPDATE ON ${tableName} FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${tableName} is append-only';`,
    `DROP TRIGGER IF EXISTS ${tableName}_no_delete;`,
    `CREATE TRIGGER ${tableName}_no_delete BEFORE DELETE ON ${tableName} FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '${tableName} is append-only';`,
  ];
}

export function generateDdl(tables: TableSpec[], engine: DbEngine, banner: string): string {
  const lines: string[] = [
    `-- ${banner}`,
    `-- Engine: ${engine} | Generated deterministically from tests/support/schema-spec.ts`,
    "",
  ];

  for (const t of tables) {
    const colLines: string[] = [];
    for (const c of t.columns) {
      const sqlType = mapColumnType(c, engine);
      const nullability = c.nullable ? "" : " NOT NULL";
      const check =
        c.checkIn && c.checkIn.length > 0
          ? ` CHECK (${c.name} IN (${c.checkIn.map((v) => `'${v}'`).join(", ")}))`
          : "";
      colLines.push(`  ${c.name} ${sqlType}${nullability}${check}`);
    }
    colLines.push(`  PRIMARY KEY (${t.primaryKey.join(", ")})`);
    for (const u of t.uniqueConstraints ?? []) {
      colLines.push(`  UNIQUE (${u.join(", ")})`);
    }
    for (const fk of t.foreignKeys ?? []) {
      colLines.push(
        `  FOREIGN KEY (${fk.columns.join(", ")}) REFERENCES ${fk.refTable} (${fk.refColumns.join(", ")})`
      );
    }
    if (engine === "mysql") {
      for (const idx of t.indexes ?? []) {
        const uniqueKw = idx.unique ? "UNIQUE " : "";
        colLines.push(`  ${uniqueKw}INDEX ${idx.name} (${idx.columns.join(", ")})`);
      }
    }

    const suffix = engine === "sqlite" ? " STRICT" : engine === "mysql" ? " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" : "";
    lines.push(`CREATE TABLE IF NOT EXISTS ${t.name} (`);
    lines.push(colLines.join(",\n"));
    lines.push(`)${suffix};`);

    if (engine !== "mysql") {
      for (const idx of t.indexes ?? []) {
        const uniqueKw = idx.unique ? "UNIQUE " : "";
        lines.push(`CREATE ${uniqueKw}INDEX IF NOT EXISTS ${idx.name} ON ${t.name} (${idx.columns.join(", ")});`);
      }
    }

    if (t.appendOnly) {
      lines.push(...generateAppendOnlyTriggers(t.name, engine));
    }
    lines.push("");
  }

  return lines.join("\n");
}
