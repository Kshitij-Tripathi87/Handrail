import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { canonicalizeJson, HandrailError, type EdgeTaskType } from "@handrail/contracts";
import { openSqliteConnection, type DecryptedPreimage, type SqliteDatabaseLike } from "@handrail/db-adapters";

export interface EncryptedPreimageRow {
  proposal_id: string;
  tenant_id: string;
  action_version: number;
  key_id: string;
  iv_b64: string;
  auth_tag_b64: string;
  ciphertext_b64: string;
  expires_at: string;
  created_at: string;
}

export interface EdgeOutboxItem {
  id: string;
  proposal_id: string;
  lease_id: string;
  epoch: number;
  payload_json: string;
  completion_digest?: string | null;
  attempts: number;
  next_attempt_at?: string | null;
  last_error?: string | null;
  quarantined?: boolean;
  created_at: string;
}

export type EdgeJournalStage =
  | "accepted"
  | "target_intent_persisted"
  | "commit_unknown"
  | "receipt_observed"
  | "completion_queued"
  | "delivered"
  | "quarantined";

export type EdgeEffectState =
  | "not_started"
  | "intent_persisted"
  | "commit_unknown"
  | "committed"
  | "not_committed_proven"
  | "unknown";

export interface EdgeTaskJournalRow {
  lease_id: string;
  tenant_id: string;
  environment_id: string;
  edge_id: string;
  proposal_id: string;
  task_type: EdgeTaskType;
  epoch: number;
  nonce: string;
  assignment_digest: string;
  assignment_json: string;
  request_digest: string;
  action_name: string;
  action_version: number;
  policy_version: number;
  lease_token: string | null;
  expires_at: string;
  stage: EdgeJournalStage;
  effect_state: EdgeEffectState;
  receipt_id: string | null;
  receipt_digest: string | null;
  completion_outbox_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export class EdgeLocalStore {
  private readonly db: SqliteDatabaseLike;
  private readonly dbPath: string;

  constructor(dbPath = ":memory:") {
    this.dbPath = dbPath;
    let openedDb: SqliteDatabaseLike | null = null;
    try {
      openedDb = openSqliteConnection(dbPath);
      this.db = openedDb;
      this.configureDurabilityAndVerifyIntegrity();
      this.runMigrations();
    } catch (err) {
      try {
        openedDb?.close();
      } catch {
        // Ignore close errors while failing closed
      }
      if (err instanceof HandrailError) throw err;
      throw new HandrailError(
        "INTERNAL_ERROR",
        `Edge local store failed integrity check or initialization (fail-closed, file preserved): ${(err as Error).message}`
      );
    }
  }

  private configureDurabilityAndVerifyIntegrity(): void {
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = FULL;");
    }
    const check = this.db.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const verdict = check ? String(Object.values(check)[0] ?? "") : "";
    if (verdict.toLowerCase() !== "ok") {
      throw new HandrailError(
        "INTERNAL_ERROR",
        `Edge local SQLite integrity check failed ('${verdict}'); refusing to overwrite or recreate database`
      );
    }
  }

  private hasColumn(table: string, col: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    return cols.some((c) => c.name === col);
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS edge_schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      ) STRICT;
    `);

    const applied = new Set(
      (this.db.prepare("SELECT version FROM edge_schema_migrations").all() as Array<{ version: number }>).map((r) =>
        Number(r.version)
      )
    );
    const nowIso = new Date().toISOString();

    if (!applied.has(1)) {
      this.runInTx(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS edge_preimages (
            proposal_id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            action_version INTEGER NOT NULL,
            key_id TEXT NOT NULL,
            iv_b64 TEXT NOT NULL,
            auth_tag_b64 TEXT NOT NULL,
            ciphertext_b64 TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS edge_outbox (
            id TEXT PRIMARY KEY,
            proposal_id TEXT NOT NULL,
            lease_id TEXT NOT NULL,
            epoch INTEGER NOT NULL,
            payload_json TEXT NOT NULL,
            attempts INTEGER NOT NULL,
            created_at TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS edge_nonce_cache (
            nonce TEXT PRIMARY KEY,
            expires_at TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS edge_bundle_watermark (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            bundle_version INTEGER NOT NULL,
            bundle_digest TEXT NOT NULL
          ) STRICT;

          CREATE TABLE IF NOT EXISTS edge_revoked_agents (
            agent_id TEXT PRIMARY KEY,
            revoked_at TEXT NOT NULL
          ) STRICT;
        `);
        this.db
          .prepare("INSERT OR IGNORE INTO edge_schema_migrations (version, applied_at) VALUES (1, ?)")
          .run(nowIso);
      });
    }

    if (!applied.has(2)) {
      this.runInTx(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS edge_task_journal (
            lease_id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            environment_id TEXT NOT NULL,
            edge_id TEXT NOT NULL,
            proposal_id TEXT NOT NULL,
            task_type TEXT NOT NULL CHECK (task_type IN ('PREVIEW', 'APPLY', 'UNDO', 'RECONCILE')),
            epoch INTEGER NOT NULL CHECK (epoch >= 1),
            nonce TEXT NOT NULL,
            assignment_digest TEXT NOT NULL CHECK (length(assignment_digest) = 64),
            assignment_json TEXT NOT NULL,
            request_digest TEXT NOT NULL,
            action_name TEXT NOT NULL,
            action_version INTEGER NOT NULL CHECK (action_version >= 1),
            policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
            lease_token TEXT,
            expires_at TEXT NOT NULL,
            stage TEXT NOT NULL CHECK (stage IN (
              'accepted', 'target_intent_persisted', 'commit_unknown',
              'receipt_observed', 'completion_queued', 'delivered', 'quarantined'
            )),
            effect_state TEXT NOT NULL CHECK (effect_state IN (
              'not_started', 'intent_persisted', 'commit_unknown',
              'committed', 'not_committed_proven', 'unknown'
            )),
            receipt_id TEXT,
            receipt_digest TEXT,
            completion_outbox_id TEXT,
            last_error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          ) STRICT;

          CREATE INDEX IF NOT EXISTS idx_edge_task_journal_stage
            ON edge_task_journal (stage, created_at ASC);
          CREATE INDEX IF NOT EXISTS idx_edge_task_journal_nonce
            ON edge_task_journal (nonce);
        `);

        if (!this.hasColumn("edge_nonce_cache", "assignment_digest")) {
          this.db.exec("ALTER TABLE edge_nonce_cache ADD COLUMN assignment_digest TEXT;");
        }
        if (!this.hasColumn("edge_outbox", "completion_digest")) {
          this.db.exec("ALTER TABLE edge_outbox ADD COLUMN completion_digest TEXT;");
        }
        if (!this.hasColumn("edge_outbox", "next_attempt_at")) {
          this.db.exec("ALTER TABLE edge_outbox ADD COLUMN next_attempt_at TEXT;");
        }
        if (!this.hasColumn("edge_outbox", "last_error")) {
          this.db.exec("ALTER TABLE edge_outbox ADD COLUMN last_error TEXT;");
        }
        if (!this.hasColumn("edge_outbox", "quarantined")) {
          this.db.exec("ALTER TABLE edge_outbox ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0 CHECK (quarantined IN (0, 1));");
        }

        this.db
          .prepare("INSERT OR IGNORE INTO edge_schema_migrations (version, applied_at) VALUES (2, ?)")
          .run(nowIso);
      });
    }
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Preserve original error
      }
      throw err;
    }
  }

  getSchemaVersion(): number {
    const row = this.db.prepare("SELECT MAX(version) AS v FROM edge_schema_migrations").get() as { v?: number } | undefined;
    return Number(row?.v ?? 0);
  }

  close(): void {
    this.db.close();
  }

  acceptBundleWatermark(bundleVersion: number, bundleDigest: string): void {
    if (!Number.isSafeInteger(bundleVersion) || bundleVersion < 1 || !bundleDigest) {
      throw new HandrailError("INVALID_REQUEST", "Invalid signed bundle watermark");
    }

    this.runInTx(() => {
      const current = this.db
        .prepare("SELECT bundle_version, bundle_digest FROM edge_bundle_watermark WHERE singleton = 1")
        .get() as { bundle_version: number; bundle_digest: string } | undefined;

      if (current && bundleVersion < Number(current.bundle_version)) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Refusing signed policy bundle rollback");
      }
      if (current && bundleVersion === Number(current.bundle_version) && bundleDigest !== current.bundle_digest) {
        throw new HandrailError("POLICY_UNAVAILABLE", "Conflicting signed policy bundle at an already accepted version");
      }
      if (!current) {
        this.db
          .prepare("INSERT INTO edge_bundle_watermark (singleton, bundle_version, bundle_digest) VALUES (1, ?, ?)")
          .run(bundleVersion, bundleDigest);
      } else if (bundleVersion > Number(current.bundle_version)) {
        this.db
          .prepare("UPDATE edge_bundle_watermark SET bundle_version = ?, bundle_digest = ? WHERE singleton = 1")
          .run(bundleVersion, bundleDigest);
      }
    });
  }

  getBundleWatermark(): { bundleVersion: number; bundleDigest: string } | null {
    const row = this.db
      .prepare("SELECT bundle_version, bundle_digest FROM edge_bundle_watermark WHERE singleton = 1")
      .get() as { bundle_version: number; bundle_digest: string } | undefined;
    return row ? { bundleVersion: Number(row.bundle_version), bundleDigest: row.bundle_digest } : null;
  }

  persistAgentRevocation(agentId: string, revokedAtIso: string): void {
    if (!agentId) throw new HandrailError("INVALID_REQUEST", "Revoked agent id is required");
    this.db
      .prepare("INSERT INTO edge_revoked_agents (agent_id, revoked_at) VALUES (?, ?) ON CONFLICT(agent_id) DO NOTHING")
      .run(agentId, revokedAtIso);
  }

  listRevokedAgentIds(): string[] {
    const rows = this.db
      .prepare("SELECT agent_id FROM edge_revoked_agents ORDER BY agent_id ASC")
      .all() as Array<{ agent_id: string }>;
    return rows.map((row) => String(row.agent_id));
  }

  consumeNonce(nonce: string, expiresAtIso: string, nowIso: string): boolean {
    this.db.prepare("DELETE FROM edge_nonce_cache WHERE expires_at <= ?").run(nowIso);
    const existing = this.db.prepare("SELECT nonce FROM edge_nonce_cache WHERE nonce = ?").get(nonce);
    if (existing) {
      return false;
    }
    this.db.prepare("INSERT INTO edge_nonce_cache (nonce, expires_at) VALUES (?, ?)").run(nonce, expiresAtIso);
    return true;
  }

  /**
   * Atomically persists nonce-to-assignment binding and the durable edge_task_journal row
   * BEFORE any target database interaction begins.
   *
   * - New nonce & lease -> inserts both and returns { status: "accepted", journal }.
   * - Reused nonce with DIFFERENT assignment digest -> rejects STATE_CONFLICT (replay attack).
   * - Reused nonce with SAME digest on an already-completed journal -> rejects STATE_CONFLICT.
   * - Reused nonce with SAME digest on an interrupted/incomplete journal -> returns { status: "resumed", journal }.
   */
  acceptAssignmentAtomic(params: {
    leaseId: string;
    tenantId: string;
    environmentId: string;
    edgeId: string;
    proposalId: string;
    taskType: EdgeTaskType;
    epoch: number;
    nonce: string;
    assignmentDigest: string;
    assignmentJson: string;
    requestDigest: string;
    actionName: string;
    actionVersion: number;
    policyVersion: number;
    leaseToken: string | null;
    expiresAt: string;
    nowIso: string;
  }): { status: "accepted" | "resumed"; journal: EdgeTaskJournalRow } {
    return this.runInTx(() => {
      this.db.prepare("DELETE FROM edge_nonce_cache WHERE expires_at <= ?").run(params.nowIso);

      const existingNonce = this.db
        .prepare("SELECT nonce, assignment_digest FROM edge_nonce_cache WHERE nonce = ?")
        .get(params.nonce) as { nonce: string; assignment_digest: string | null } | undefined;

      const existingJournal = this.db
        .prepare("SELECT * FROM edge_task_journal WHERE lease_id = ?")
        .get(params.leaseId) as Record<string, unknown> | undefined;

      if (existingNonce) {
        if (!existingNonce.assignment_digest || existingNonce.assignment_digest !== params.assignmentDigest) {
          throw new HandrailError("STATE_CONFLICT", "Duplicate assignment nonce detected (replay blocked)");
        }
        const byNonce =
          existingJournal ??
          (this.db
            .prepare("SELECT * FROM edge_task_journal WHERE nonce = ? LIMIT 1")
            .get(params.nonce) as Record<string, unknown> | undefined);
        if (!byNonce) {
          throw new HandrailError("STATE_CONFLICT", "Duplicate assignment nonce detected (replay blocked)");
        }
        const mapped = mapJournalRow(byNonce);
        if (mapped.stage === "completion_queued" || mapped.stage === "delivered" || mapped.stage === "quarantined") {
          throw new HandrailError("STATE_CONFLICT", "Duplicate assignment nonce detected (replay blocked)");
        }
        return { status: "resumed", journal: mapped };
      }

      if (existingJournal) {
        const mapped = mapJournalRow(existingJournal);
        if (mapped.assignment_digest !== params.assignmentDigest) {
          throw new HandrailError("STATE_CONFLICT", "Conflicting assignment payload for existing lease_id");
        }
        if (mapped.stage === "completion_queued" || mapped.stage === "delivered" || mapped.stage === "quarantined") {
          throw new HandrailError("STATE_CONFLICT", "Lease assignment already completed locally");
        }
        return { status: "resumed", journal: mapped };
      }

      this.db
        .prepare("INSERT INTO edge_nonce_cache (nonce, expires_at, assignment_digest) VALUES (?, ?, ?)")
        .run(params.nonce, params.expiresAt, params.assignmentDigest);

      this.db
        .prepare(
          `INSERT INTO edge_task_journal (
            lease_id, tenant_id, environment_id, edge_id, proposal_id, task_type, epoch, nonce,
            assignment_digest, assignment_json, request_digest, action_name, action_version, policy_version,
            lease_token, expires_at, stage, effect_state, receipt_id, receipt_digest, completion_outbox_id,
            last_error, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'accepted', 'not_started', NULL, NULL, NULL, NULL, ?, ?)`
        )
        .run(
          params.leaseId,
          params.tenantId,
          params.environmentId,
          params.edgeId,
          params.proposalId,
          params.taskType,
          params.epoch,
          params.nonce,
          params.assignmentDigest,
          params.assignmentJson,
          params.requestDigest,
          params.actionName,
          params.actionVersion,
          params.policyVersion,
          params.leaseToken,
          params.expiresAt,
          params.nowIso,
          params.nowIso
        );

      const created = this.db
        .prepare("SELECT * FROM edge_task_journal WHERE lease_id = ?")
        .get(params.leaseId) as Record<string, unknown>;
      return { status: "accepted", journal: mapJournalRow(created) };
    });
  }

  markJournalStage(
    leaseId: string,
    updates: {
      stage: EdgeJournalStage;
      effectState?: EdgeEffectState;
      receiptId?: string | null;
      receiptDigest?: string | null;
      completionOutboxId?: string | null;
      lastError?: string | null;
      updatedAt: string;
    }
  ): void {
    this.runInTx(() => {
      const sets: string[] = ["stage = ?", "updated_at = ?"];
      const params: Array<string | number | null> = [updates.stage, updates.updatedAt];
      if (updates.effectState !== undefined) {
        sets.push("effect_state = ?");
        params.push(updates.effectState);
      }
      if (updates.receiptId !== undefined) {
        sets.push("receipt_id = ?");
        params.push(updates.receiptId);
      }
      if (updates.receiptDigest !== undefined) {
        sets.push("receipt_digest = ?");
        params.push(updates.receiptDigest);
      }
      if (updates.completionOutboxId !== undefined) {
        sets.push("completion_outbox_id = ?");
        params.push(updates.completionOutboxId);
      }
      if (updates.lastError !== undefined) {
        sets.push("last_error = ?");
        params.push(updates.lastError);
      }
      this.db
        .prepare(`UPDATE edge_task_journal SET ${sets.join(", ")} WHERE lease_id = ?`)
        .run(...params, leaseId);
    });
  }

  getJournalByLease(leaseId: string): EdgeTaskJournalRow | null {
    const row = this.db
      .prepare("SELECT * FROM edge_task_journal WHERE lease_id = ?")
      .get(leaseId) as Record<string, unknown> | undefined;
    return row ? mapJournalRow(row) : null;
  }

  listIncompleteJournals(): EdgeTaskJournalRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM edge_task_journal
         WHERE stage IN ('accepted', 'target_intent_persisted', 'commit_unknown', 'receipt_observed')
         ORDER BY created_at ASC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapJournalRow);
  }

  listAllJournals(): EdgeTaskJournalRow[] {
    const rows = this.db
      .prepare("SELECT * FROM edge_task_journal ORDER BY created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapJournalRow);
  }

  /**
   * Atomically updates edge_task_journal and inserts the deterministic completion outbox row
   * in a single durable SQLite transaction.
   */
  recordCompletionOutboxAtomic(params: {
    outboxId: string;
    proposalId: string;
    leaseId: string;
    epoch: number;
    payloadJson: string;
    effectState: EdgeEffectState;
    receiptId?: string | null;
    receiptDigest?: string | null;
    lastError?: string | null;
    nowIso: string;
  }): void {
    const completionDigest = createHash("sha256").update(params.payloadJson, "utf8").digest("hex");
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO edge_outbox (
            id, proposal_id, lease_id, epoch, payload_json, completion_digest, attempts, next_attempt_at, last_error, quarantined, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, 0, ?)
          ON CONFLICT(id) DO UPDATE SET
            payload_json = excluded.payload_json,
            completion_digest = excluded.completion_digest,
            next_attempt_at = excluded.next_attempt_at,
            quarantined = 0`
        )
        .run(
          params.outboxId,
          params.proposalId,
          params.leaseId,
          params.epoch,
          params.payloadJson,
          completionDigest,
          params.nowIso,
          params.nowIso
        );

      this.db
        .prepare(
          `UPDATE edge_task_journal
           SET stage = 'completion_queued',
               effect_state = ?,
               receipt_id = COALESCE(?, receipt_id),
               receipt_digest = COALESCE(?, receipt_digest),
               completion_outbox_id = ?,
               last_error = ?,
               updated_at = ?
           WHERE lease_id = ?`
        )
        .run(
          params.effectState,
          params.receiptId ?? null,
          params.receiptDigest ?? null,
          params.outboxId,
          params.lastError ?? null,
          params.nowIso,
          params.leaseId
        );
    });
  }

  markOutboxDeliveredAtomic(outboxId: string, leaseId: string, nowIso: string): void {
    this.runInTx(() => {
      this.db.prepare("DELETE FROM edge_outbox WHERE id = ?").run(outboxId);
      this.db
        .prepare("UPDATE edge_task_journal SET stage = 'delivered', last_error = NULL, updated_at = ? WHERE lease_id = ?")
        .run(nowIso, leaseId);
    });
  }

  quarantineOutboxAtomic(outboxId: string, leaseId: string, reason: string, nowIso: string): void {
    this.runInTx(() => {
      this.db
        .prepare("UPDATE edge_outbox SET quarantined = 1, last_error = ?, attempts = attempts + 1 WHERE id = ?")
        .run(reason.slice(0, 500), outboxId);
      this.db
        .prepare("UPDATE edge_task_journal SET stage = 'quarantined', last_error = ?, updated_at = ? WHERE lease_id = ?")
        .run(reason.slice(0, 500), nowIso, leaseId);
    });
  }

  scheduleOutboxRetry(id: string, nextAttemptAtIso: string, lastError: string): void {
    this.db
      .prepare("UPDATE edge_outbox SET attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?")
      .run(nextAttemptAtIso, lastError.slice(0, 500), id);
  }

  saveEncryptedPreimage(
    tenantId: string,
    preimage: DecryptedPreimage,
    keyId: string,
    keyBytes: Buffer,
    expiresAtIso: string,
    nowIso: string
  ): void {
    const iv = randomBytes(12);
    const aad = Buffer.from(`${tenantId}:${preimage.proposalId}:${preimage.actionVersion}`, "utf8");
    const cipher = createCipheriv("aes-256-gcm", keyBytes, iv);
    cipher.setAAD(aad);
    const plaintext = Buffer.from(canonicalizeJson(preimage), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_preimages (
          proposal_id, tenant_id, action_version, key_id, iv_b64, auth_tag_b64, ciphertext_b64, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        preimage.proposalId,
        tenantId,
        preimage.actionVersion,
        keyId,
        iv.toString("base64"),
        authTag.toString("base64"),
        ciphertext.toString("base64"),
        expiresAtIso,
        nowIso
      );
  }

  loadDecryptedPreimage(
    tenantId: string,
    proposalId: string,
    keysById: Record<string, Buffer>,
    nowDate: Date
  ): DecryptedPreimage {
    const row = this.db
      .prepare(
        `SELECT proposal_id, tenant_id, action_version, key_id, iv_b64, auth_tag_b64, ciphertext_b64, expires_at, created_at
         FROM edge_preimages WHERE proposal_id = ? AND tenant_id = ?`
      )
      .get(proposalId, tenantId) as EncryptedPreimageRow | undefined;

    if (!row) {
      throw new HandrailError("PROPOSAL_EXPIRED", "Preimage for undo was not found or has been purged");
    }
    if (nowDate >= new Date(row.expires_at)) {
      throw new HandrailError("PROPOSAL_EXPIRED", "Undo preimage window has expired");
    }

    const key = keysById[row.key_id];
    if (!key) {
      throw new HandrailError("INTERNAL_ERROR", `Missing preimage decryption key '${row.key_id}'`);
    }

    const iv = Buffer.from(row.iv_b64, "base64");
    const authTag = Buffer.from(row.auth_tag_b64, "base64");
    const ciphertext = Buffer.from(row.ciphertext_b64, "base64");
    const aad = Buffer.from(`${row.tenant_id}:${row.proposal_id}:${row.action_version}`, "utf8");

    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return JSON.parse(decrypted) as DecryptedPreimage;
  }

  deletePreimage(tenantId: string, proposalId: string): void {
    this.db
      .prepare("DELETE FROM edge_preimages WHERE proposal_id = ? AND tenant_id = ?")
      .run(proposalId, tenantId);
  }

  purgeExpiredPreimages(nowIso: string): number {
    const res = this.db.prepare("DELETE FROM edge_preimages WHERE expires_at <= ?").run(nowIso);
    return Number(res.changes);
  }

  enqueueOutbox(item: Omit<EdgeOutboxItem, "attempts">): void {
    const completionDigest =
      item.completion_digest ?? createHash("sha256").update(item.payload_json, "utf8").digest("hex");
    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_outbox (
          id, proposal_id, lease_id, epoch, payload_json, completion_digest, attempts, next_attempt_at, last_error, quarantined, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, 0, ?)`
      )
      .run(
        item.id,
        item.proposal_id,
        item.lease_id,
        item.epoch,
        item.payload_json,
        completionDigest,
        item.next_attempt_at ?? item.created_at,
        item.created_at
      );
  }

  listOutbox(opts: { dueAtIso?: string; includeQuarantined?: boolean } = {}): EdgeOutboxItem[] {
    const rows = (
      opts.includeQuarantined
        ? this.db
            .prepare(
              `SELECT id, proposal_id, lease_id, epoch, payload_json, completion_digest, attempts, next_attempt_at, last_error, quarantined, created_at
               FROM edge_outbox ORDER BY created_at ASC`
            )
            .all()
        : opts.dueAtIso
        ? this.db
            .prepare(
              `SELECT id, proposal_id, lease_id, epoch, payload_json, completion_digest, attempts, next_attempt_at, last_error, quarantined, created_at
               FROM edge_outbox
               WHERE quarantined = 0 AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
               ORDER BY created_at ASC`
            )
            .all(opts.dueAtIso)
        : this.db
            .prepare(
              `SELECT id, proposal_id, lease_id, epoch, payload_json, completion_digest, attempts, next_attempt_at, last_error, quarantined, created_at
               FROM edge_outbox
               WHERE quarantined = 0
               ORDER BY created_at ASC`
            )
            .all()
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      proposal_id: String(r.proposal_id),
      lease_id: String(r.lease_id),
      epoch: Number(r.epoch),
      payload_json: String(r.payload_json),
      completion_digest: r.completion_digest ? String(r.completion_digest) : null,
      attempts: Number(r.attempts),
      next_attempt_at: r.next_attempt_at ? String(r.next_attempt_at) : null,
      last_error: r.last_error ? String(r.last_error) : null,
      quarantined: Number(r.quarantined ?? 0) === 1,
      created_at: String(r.created_at),
    }));
  }

  bumpOutboxAttempt(id: string): void {
    this.db.prepare("UPDATE edge_outbox SET attempts = attempts + 1 WHERE id = ?").run(id);
  }

  removeOutbox(id: string): void {
    this.db.prepare("DELETE FROM edge_outbox WHERE id = ?").run(id);
  }
}

function mapJournalRow(r: Record<string, unknown>): EdgeTaskJournalRow {
  return {
    lease_id: String(r.lease_id),
    tenant_id: String(r.tenant_id),
    environment_id: String(r.environment_id),
    edge_id: String(r.edge_id),
    proposal_id: String(r.proposal_id),
    task_type: r.task_type as EdgeTaskType,
    epoch: Number(r.epoch),
    nonce: String(r.nonce),
    assignment_digest: String(r.assignment_digest),
    assignment_json: String(r.assignment_json),
    request_digest: String(r.request_digest),
    action_name: String(r.action_name),
    action_version: Number(r.action_version),
    policy_version: Number(r.policy_version),
    lease_token: r.lease_token ? String(r.lease_token) : null,
    expires_at: String(r.expires_at),
    stage: r.stage as EdgeJournalStage,
    effect_state: r.effect_state as EdgeEffectState,
    receipt_id: r.receipt_id ? String(r.receipt_id) : null,
    receipt_digest: r.receipt_digest ? String(r.receipt_digest) : null,
    completion_outbox_id: r.completion_outbox_id ? String(r.completion_outbox_id) : null,
    last_error: r.last_error ? String(r.last_error) : null,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}
