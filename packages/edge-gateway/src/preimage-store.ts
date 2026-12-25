import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { canonicalizeJson, HandrailError } from "@handrail/contracts";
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
  attempts: number;
  created_at: string;
}

export class EdgeLocalStore {
  private readonly db: SqliteDatabaseLike;

  constructor(dbPath = ":memory:") {
    this.db = openSqliteConnection(dbPath);
    this.init();
  }

  private init(): void {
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
  }

  close(): void {
    this.db.close();
  }

  acceptBundleWatermark(bundleVersion: number, bundleDigest: string): void {
    if (!Number.isSafeInteger(bundleVersion) || bundleVersion < 1 || !bundleDigest) {
      throw new HandrailError("INVALID_REQUEST", "Invalid signed bundle watermark");
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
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
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure; preserve the original error.
      }
      throw err;
    }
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
    this.db
      .prepare(
        `INSERT OR REPLACE INTO edge_outbox (id, proposal_id, lease_id, epoch, payload_json, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .run(item.id, item.proposal_id, item.lease_id, item.epoch, item.payload_json, item.created_at);
  }

  listOutbox(): EdgeOutboxItem[] {
    return this.db
      .prepare("SELECT id, proposal_id, lease_id, epoch, payload_json, attempts, created_at FROM edge_outbox ORDER BY created_at ASC")
      .all() as unknown as EdgeOutboxItem[];
  }

  bumpOutboxAttempt(id: string): void {
    this.db.prepare("UPDATE edge_outbox SET attempts = attempts + 1 WHERE id = ?").run(id);
  }

  removeOutbox(id: string): void {
    this.db.prepare("DELETE FROM edge_outbox WHERE id = ?").run(id);
  }
}
