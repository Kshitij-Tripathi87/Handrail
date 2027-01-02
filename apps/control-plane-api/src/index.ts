#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash, generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";
import { Client, Pool } from "pg";
import { RazorpayBillingProvider, SubscriptionManager } from "@handrail/billing";
import {
  EncryptedNotificationQueue,
  HttpRelayNotificationProvider,
  InMemoryNotificationProvider,
  type NotificationProvider,
} from "@handrail/notifications";
import {
  assertProductionSecretsSafe,
  ControlPlaneService,
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  resolveSecretValue,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import { buildControlPlaneApp, OutboxWakeupHub } from "./app.js";
import type { OidcConfig } from "./oidc.js";
export * from "./app.js";
export * from "./oidc.js";

export interface ValidatedNotificationConfig {
  keyId: string;
  encryptionKey: Buffer;
  previousKeys: Record<string, Buffer>;
  providerMode: "https_email_relay" | "in_memory";
  relay?: {
    endpointUrl: string;
    fromAddress: string;
    apiKey?: string;
    signingSecret?: string;
  };
}

export interface ValidatedControlPlaneConfig {
  isProd: boolean;
  port: number;
  sqlitePath?: string;
  databaseUrl?: string;
  pgPoolMax: number;
  pgIdleTimeoutMs: number;
  pgConnectionTimeoutMs: number;
  pgStatementTimeoutMs: number;
  cookieSecret: string;
  csrfSecret: string;
  signingKid: string;
  signingPrivateKey: string;
  signingPublicKey: string;
  expectedAudience?: string;
  edgeTokensByToken: Record<string, { edgeId: string; tenantId: string; environmentId: string }>;
  oidc?: OidcConfig;
  notification: ValidatedNotificationConfig;
}

const NOTIF_KEY_ID_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const NOTIF_HEX_KEY_PATTERN = /^[0-9a-f]{64}$/i;
const EMAIL_ADDRESS_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function safeHexEqual(aHex: string, bHex: string): boolean {
  const a = createHash("sha256").update(aHex.toLowerCase(), "utf8").digest();
  const b = createHash("sha256").update(bHex.toLowerCase(), "utf8").digest();
  return timingSafeEqual(a, b);
}

function isWeakNotificationKeyHex(keyHex: string): boolean {
  const lower = keyHex.toLowerCase();
  if (lower === "0123456789abcdef".repeat(4)) {
    return true;
  }
  const uniqueNibbles = new Set(lower).size;
  if (uniqueNibbles < 4) return true;
  const buf = Buffer.from(lower, "hex");
  const uniqueBytes = new Set(buf).size;
  return uniqueBytes < 8;
}

function matchesDerivedSecret(keyHex: string, secret: string): boolean {
  const rawHex = Buffer.from(secret, "utf8").toString("hex");
  const shaHex = createHash("sha256").update(secret, "utf8").digest("hex");
  return (
    safeHexEqual(keyHex, secret) ||
    safeHexEqual(keyHex, rawHex) ||
    safeHexEqual(keyHex, shaHex)
  );
}

function parseNotificationConfig(
  env: NodeJS.ProcessEnv,
  isProd: boolean,
  cookieSecret: string,
  csrfSecret: string
): ValidatedNotificationConfig {
  const keyId = env.HANDRAIL_NOTIFICATION_KEY_ID?.trim() || "notif-k1";
  if (!NOTIF_KEY_ID_PATTERN.test(keyId)) {
    throw new Error(
      "Startup aborted (D-02): HANDRAIL_NOTIFICATION_KEY_ID must match /^[a-zA-Z0-9._-]{1,64}$/"
    );
  }

  const rawKeyHex = resolveSecretValue(env, "HANDRAIL_NOTIFICATION_KEY_HEX");
  let encryptionKey: Buffer;
  if (isProd) {
    if (!rawKeyHex) {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_NOTIFICATION_KEY_HEX (or HANDRAIL_NOTIFICATION_KEY_HEX_FILE) is required in NODE_ENV=production"
      );
    }
    if (!NOTIF_HEX_KEY_PATTERN.test(rawKeyHex)) {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_NOTIFICATION_KEY_HEX must be exactly 64 hexadecimal characters (32 bytes)"
      );
    }
    if (isWeakNotificationKeyHex(rawKeyHex)) {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_NOTIFICATION_KEY_HEX must not use a repeated or placeholder key"
      );
    }
    if (matchesDerivedSecret(rawKeyHex, cookieSecret) || matchesDerivedSecret(rawKeyHex, csrfSecret)) {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_NOTIFICATION_KEY_HEX must be provisioned independently from COOKIE_SECRET and CSRF_SECRET"
      );
    }
    encryptionKey = Buffer.from(rawKeyHex, "hex");
  } else if (rawKeyHex) {
    if (!NOTIF_HEX_KEY_PATTERN.test(rawKeyHex)) {
      throw new Error(
        "HANDRAIL_NOTIFICATION_KEY_HEX must be exactly 64 hexadecimal characters (32 bytes)"
      );
    }
    encryptionKey = Buffer.from(rawKeyHex, "hex");
  } else {
    encryptionKey = randomBytes(32);
  }

  const previousKeys: Record<string, Buffer> = {};
  const rawPrev = resolveSecretValue(env, "HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON");
  if (rawPrev) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawPrev);
    } catch {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON must be valid JSON mapping kid to 64-hex key"
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON must be a JSON object"
      );
    }
    for (const [prevKid, prevVal] of Object.entries(parsed as Record<string, unknown>)) {
      if (!NOTIF_KEY_ID_PATTERN.test(prevKid)) {
        throw new Error(
          `Startup aborted (D-02): invalid key id '${prevKid}' in HANDRAIL_NOTIFICATION_PREVIOUS_KEYS_JSON`
        );
      }
      if (typeof prevVal !== "string" || !NOTIF_HEX_KEY_PATTERN.test(prevVal)) {
        throw new Error(
          `Startup aborted (D-02): previous notification key '${prevKid}' must be exactly 64 hexadecimal characters`
        );
      }
      if (
        isProd &&
        (isWeakNotificationKeyHex(prevVal) ||
          matchesDerivedSecret(prevVal, cookieSecret) ||
          matchesDerivedSecret(prevVal, csrfSecret))
      ) {
        throw new Error(
          `Startup aborted (D-02): previous notification key '${prevKid}' must be strong and independent from COOKIE_SECRET and CSRF_SECRET`
        );
      }
      const prevBuf = Buffer.from(prevVal, "hex");
      if (prevKid === keyId && !prevBuf.equals(encryptionKey)) {
        throw new Error(
          `Startup aborted (D-02): previous notification key '${prevKid}' conflicts with active HANDRAIL_NOTIFICATION_KEY_ID`
        );
      }
      previousKeys[prevKid] = prevBuf;
    }
  }

  const rawProvider = env.HANDRAIL_NOTIFICATION_PROVIDER?.trim().toLowerCase() || undefined;
  if (rawProvider && rawProvider !== "https_email_relay" && rawProvider !== "in_memory") {
    throw new Error(
      "Startup aborted (D-02): HANDRAIL_NOTIFICATION_PROVIDER must be 'https_email_relay' or 'in_memory'"
    );
  }
  const emailRelayUrl = resolveSecretValue(env, "HANDRAIL_EMAIL_RELAY_URL");
  const fromAddress = env.HANDRAIL_EMAIL_FROM?.trim();

  if (isProd) {
    if (rawProvider === "in_memory") {
      throw new Error(
        "Startup aborted (D-02): in_memory notification provider is forbidden in NODE_ENV=production"
      );
    }
    if (!emailRelayUrl) {
      throw new Error(
        "Startup aborted (D-02): HANDRAIL_EMAIL_RELAY_URL is required in NODE_ENV=production"
      );
    }
    if (!fromAddress || !EMAIL_ADDRESS_PATTERN.test(fromAddress)) {
      throw new Error(
        "Startup aborted (D-02): a valid HANDRAIL_EMAIL_FROM address is required in NODE_ENV=production"
      );
    }
    const relay = {
      endpointUrl: emailRelayUrl,
      fromAddress,
      apiKey: resolveSecretValue(env, "HANDRAIL_EMAIL_RELAY_API_KEY"),
      signingSecret: resolveSecretValue(env, "HANDRAIL_EMAIL_RELAY_SIGNING_SECRET"),
    };
    // Validate HTTPS + SSRF egress guard immediately at startup without sending mail.
    new HttpRelayNotificationProvider({ ...relay, allowHttpLoopback: false });
    return {
      keyId,
      encryptionKey,
      previousKeys,
      providerMode: "https_email_relay",
      relay,
    };
  }

  if (rawProvider === "https_email_relay" || emailRelayUrl) {
    if (!emailRelayUrl) {
      throw new Error("HANDRAIL_EMAIL_RELAY_URL is required when HANDRAIL_NOTIFICATION_PROVIDER=https_email_relay");
    }
    const relay = {
      endpointUrl: emailRelayUrl,
      fromAddress: fromAddress || "no-reply@handrail.local",
      apiKey: resolveSecretValue(env, "HANDRAIL_EMAIL_RELAY_API_KEY"),
      signingSecret: resolveSecretValue(env, "HANDRAIL_EMAIL_RELAY_SIGNING_SECRET"),
    };
    new HttpRelayNotificationProvider({ ...relay, allowHttpLoopback: true });
    return {
      keyId,
      encryptionKey,
      previousKeys,
      providerMode: "https_email_relay",
      relay,
    };
  }

  return {
    keyId,
    encryptionKey,
    previousKeys,
    providerMode: "in_memory",
  };
}

function loadSigningKeys(env: NodeJS.ProcessEnv): { kid: string; privateKey: string; publicKey: string } {
  const kid = env.HANDRAIL_SIGNING_KID ?? "cp-ed25519-v1";
  const privEnv = resolveSecretValue(env, "HANDRAIL_SIGNING_PRIVATE_KEY");
  const pubEnv = resolveSecretValue(env, "HANDRAIL_SIGNING_PUBLIC_KEY");
  if (privEnv && pubEnv) {
    return {
      kid,
      privateKey: privEnv.startsWith("-----") ? privEnv : readFileSync(privEnv, "utf8"),
      publicKey: pubEnv.startsWith("-----") ? pubEnv : readFileSync(pubEnv, "utf8"),
    };
  }
  if (env.NODE_ENV === "production") {
    throw new Error("HANDRAIL_SIGNING_PRIVATE_KEY and HANDRAIL_SIGNING_PUBLIC_KEY are required in production");
  }
  const pair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { kid, ...pair };
}

function parseOidcConfig(env: NodeJS.ProcessEnv): OidcConfig | undefined {
  const issuer = env.HANDRAIL_OIDC_ISSUER?.trim();
  if (!issuer) return undefined;
  const clientId = env.HANDRAIL_OIDC_CLIENT_ID?.trim();
  const redirectUri = env.HANDRAIL_OIDC_REDIRECT_URI?.trim();
  const tenantId = env.HANDRAIL_TENANT_ID?.trim();
  if (!clientId || !redirectUri || !tenantId) {
    throw new Error(
      "OIDC configuration requires HANDRAIL_OIDC_CLIENT_ID, HANDRAIL_OIDC_REDIRECT_URI, and HANDRAIL_TENANT_ID"
    );
  }
  const allowedGroups = env.HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowOrganizationAdministration = env.HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN === "true";
  if (
    env.NODE_ENV === "production" &&
    !allowOrganizationAdministration &&
    (!allowedGroups || allowedGroups.length === 0)
  ) {
    throw new Error(
      "HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS must contain at least one approved observer group in production observer mode"
    );
  }
  return {
    issuer,
    clientId,
    clientSecret: resolveSecretValue(env, "HANDRAIL_OIDC_CLIENT_SECRET"),
    redirectUri,
    tenantId,
    roleClaim: env.HANDRAIL_OIDC_ROLE_CLAIM?.trim() || "groups",
    allowedAuditorGroups: allowedGroups && allowedGroups.length > 0 ? allowedGroups : undefined,
    // Membership roles are opt-in for hosted organization administration.
    // This does not enable customer target writes; Gate G7 remains separate.
    allowOrganizationAdministration,
    allowProductionApprovals: false,
    allowHttpIssuer: env.NODE_ENV !== "production" && env.HANDRAIL_OIDC_ALLOW_HTTP === "true",
  };
}

export function validateControlPlaneStartupConfig(env: NodeJS.ProcessEnv): ValidatedControlPlaneConfig {
  assertProductionSecretsSafe(env);
  const isProd = env.NODE_ENV === "production";
  const { kid, privateKey, publicKey } = loadSigningKeys(env);

  const sqlitePath = env.HANDRAIL_CP_SQLITE_PATH?.trim() || undefined;
  const databaseUrl = resolveSecretValue(env, "DATABASE_URL");
  if (isProd) {
    if (sqlitePath) {
      throw new Error("HANDRAIL_CP_SQLITE_PATH is forbidden when NODE_ENV=production");
    }
    if (!databaseUrl) {
      throw new Error("DATABASE_URL (or DATABASE_URL_FILE) is required when NODE_ENV=production");
    }
  }

  const edgeToken = resolveSecretValue(env, "HANDRAIL_EDGE_TOKEN");
  if (isProd && edgeToken && /dev|local|example|placeholder|changeme/i.test(edgeToken)) {
    throw new Error("Production HANDRAIL_EDGE_TOKEN must not use a development/placeholder secret");
  }
  const oidc = parseOidcConfig(env);
  if (isProd && !oidc) {
    throw new Error("HANDRAIL_OIDC_ISSUER, client ID, redirect URI and observer group allowlist are required in production");
  }
  const edgeTokensByToken =
    edgeToken && env.HANDRAIL_TENANT_ID && env.HANDRAIL_ENVIRONMENT_ID
      ? {
          [edgeToken]: {
            edgeId: env.HANDRAIL_EDGE_ID ?? "00000000-0000-4000-8000-000000000003",
            tenantId: env.HANDRAIL_TENANT_ID,
            environmentId: env.HANDRAIL_ENVIRONMENT_ID,
          },
        }
      : {};

  const cookieSecret = resolveSecretValue(env, "COOKIE_SECRET") ?? "dev-secret-change-in-prod";
  const csrfSecret = resolveSecretValue(env, "CSRF_SECRET") ?? "dev-csrf-change-in-prod";
  const notification = parseNotificationConfig(env, isProd, cookieSecret, csrfSecret);

  return {
    isProd,
    port: Number(env.PORT ?? 3000),
    sqlitePath,
    databaseUrl: databaseUrl ?? (isProd ? undefined : "postgres://handrail:handrail@localhost:5432/handrail"),
    pgPoolMax: Number(env.PG_POOL_MAX ?? 20),
    pgIdleTimeoutMs: Number(env.PG_IDLE_TIMEOUT_MS ?? 30_000),
    pgConnectionTimeoutMs: Number(env.PG_CONNECTION_TIMEOUT_MS ?? 5_000),
    pgStatementTimeoutMs: Number(env.PG_STATEMENT_TIMEOUT_MS ?? 10_000),
    cookieSecret,
    csrfSecret,
    signingKid: kid,
    signingPrivateKey: privateKey,
    signingPublicKey: publicKey,
    expectedAudience: env.HANDRAIL_TOKEN_AUDIENCE,
    edgeTokensByToken,
    oidc,
    notification,
  };
}

/**
 * Starts a dedicated PostgreSQL LISTEN client forwarding `handrail_outbox`
 * wakeups into the in-process OutboxWakeupHub so sibling API replicas wake up
 * Edge long-pollers without Redis or Kafka.
 */
export async function startPostgresWakeupListener(
  connectionString: string,
  hub: OutboxWakeupHub
): Promise<{ close: () => Promise<void> }> {
  let stopped = false;
  let client: Client | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleReconnect = (failedClient: Client) => {
    if (stopped || client !== failedClient) return;
    client = null;
    void failedClient.end().catch(() => undefined);
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, 1000);
    reconnectTimer.unref?.();
  };

  const connect = async () => {
    if (stopped) return;
    const c = new Client({ connectionString });
    client = c;
    c.on("notification", (msg) => {
      if (msg.channel === "handrail_outbox" && msg.payload) {
        try {
          const parsed = JSON.parse(msg.payload) as { tenant_id?: string; environment_id?: string };
          if (parsed.tenant_id && parsed.environment_id) {
            hub.notify(parsed.tenant_id, parsed.environment_id);
            return;
          }
        } catch {
          // Fall back to legacy colon-delimited payload if emitted by an older trigger.
          const [tenantId, envId] = msg.payload.split(":");
          if (tenantId && envId) {
            hub.notify(tenantId, envId);
          }
        }
      }
    });
    c.on("error", () => {
      scheduleReconnect(c);
    });
    c.on("end", () => {
      scheduleReconnect(c);
    });
    try {
      await c.connect();
      await c.query("LISTEN handrail_outbox");
    } catch {
      scheduleReconnect(c);
    }
  };

  await connect();
  return {
    close: async () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (client) {
        try {
          await client.end();
        } catch {
          // ignore close errors during shutdown
        }
      }
    },
  };
}

export function applySqliteControlPlaneMigrations(
  db: ReturnType<typeof openControlPlaneSqlite>,
  migrationsDir?: string
): string[] {
  const defaultDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../../db/sqlite");
  const dir = migrationsDir ?? defaultDir;
  if (!existsSync(dir)) {
    throw new Error(`SQLite migrations directory not found: ${dir}`);
  }
  db.exec(
    `CREATE TABLE IF NOT EXISTS _handrail_sqlite_migrations (
       filename TEXT PRIMARY KEY,
       applied_at TEXT NOT NULL
     ) STRICT;`
  );
  const applied = new Set(
    (
      db.prepare(`SELECT filename FROM _handrail_sqlite_migrations`).all() as Array<{ filename: string }>
    ).map((r) => r.filename)
  );
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
  const newlyApplied: string[] = [];
  for (const filename of files) {
    if (applied.has(filename)) continue;
    const sql = readFileSync(resolve(dir, filename), "utf8");
    db.exec(sql);
    db.prepare(`INSERT INTO _handrail_sqlite_migrations (filename, applied_at) VALUES (?, ?)`).run(
      filename,
      new Date().toISOString()
    );
    newlyApplied.push(filename);
  }
  return newlyApplied;
}

async function main() {
  const cfg = validateControlPlaneStartupConfig(process.env);
  const wakeupHub = new OutboxWakeupHub();

  let pool: Pool | null = null;
  let listener: { close: () => Promise<void> } | null = null;

  const store = cfg.sqlitePath
    ? (() => {
        const db = openControlPlaneSqlite(cfg.sqlitePath);
        if (process.env.HANDRAIL_CP_AUTO_MIGRATE !== "false") {
          applySqliteControlPlaneMigrations(db);
        }
        return new SqliteControlPlaneStore(db);
      })()
    : (() => {
        pool = new Pool({
          connectionString: cfg.databaseUrl,
          max: cfg.pgPoolMax,
          idleTimeoutMillis: cfg.pgIdleTimeoutMs,
          connectionTimeoutMillis: cfg.pgConnectionTimeoutMs,
          statement_timeout: cfg.pgStatementTimeoutMs,
        });
        return new PostgresControlPlaneStore(pool);
      })();

  if (cfg.databaseUrl && !cfg.sqlitePath) {
    listener = await startPostgresWakeupListener(cfg.databaseUrl, wakeupHub);
  }

  const service = new ControlPlaneService(store, {
    signingKid: cfg.signingKid,
    signingPrivateKeyPem: cfg.signingPrivateKey,
    signingPublicKeyPem: cfg.signingPublicKey,
    expectedAudience: cfg.expectedAudience,
    allowLoopbackWebhooks: !cfg.isProd,
    onOutboxEnqueued: (tenantId, environmentId) => wakeupHub.notify(tenantId, environmentId),
  });
  await service.ensureSigningKeyRegistered();

  const notificationQueue = new EncryptedNotificationQueue({
    keyId: cfg.notification.keyId,
    encryptionKey: cfg.notification.encryptionKey,
    previousKeys: cfg.notification.previousKeys,
    store,
  });

  const notificationProvider: NotificationProvider =
    cfg.notification.providerMode === "https_email_relay" && cfg.notification.relay
      ? new HttpRelayNotificationProvider({
          ...cfg.notification.relay,
          allowHttpLoopback: !cfg.isProd,
        })
      : (() => {
          if (cfg.isProd) {
            throw new Error("Startup aborted (D-02): production requires an explicit HTTPS email relay provider");
          }
          return new InMemoryNotificationProvider();
        })();

  const invitationAcceptBaseUrl =
    process.env.HANDRAIL_PUBLIC_URL?.trim() ||
    (cfg.oidc?.redirectUri ? new URL(cfg.oidc.redirectUri).origin : `http://127.0.0.1:${cfg.port}`);

  const subscriptionManager = new SubscriptionManager();
  const rzpKeyId = resolveSecretValue(process.env, "RAZORPAY_KEY_ID");
  const rzpKeySecret = resolveSecretValue(process.env, "RAZORPAY_KEY_SECRET");
  const rzpWebhookSecret = resolveSecretValue(process.env, "RAZORPAY_WEBHOOK_SECRET");
  if (rzpKeyId || rzpKeySecret || rzpWebhookSecret) {
    if (!rzpKeyId || !rzpKeySecret || !rzpWebhookSecret) {
      throw new Error(
        "Startup aborted (PR-B): RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and RAZORPAY_WEBHOOK_SECRET must all be set together"
      );
    }
    let planMapping: Record<string, string> = {};
    const rawPlanMap = process.env.RAZORPAY_PLAN_MAP_JSON?.trim();
    if (rawPlanMap) {
      const parsed = JSON.parse(rawPlanMap) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Startup aborted (PR-B): RAZORPAY_PLAN_MAP_JSON must be a JSON object");
      }
      planMapping = parsed as Record<string, string>;
    }
    subscriptionManager.registerProvider(
      new RazorpayBillingProvider({
        keyId: rzpKeyId,
        keySecret: rzpKeySecret,
        webhookSecret: rzpWebhookSecret,
        planMapping,
        internationalCheckoutEnabled: process.env.RAZORPAY_INTERNATIONAL_ENABLED === "true",
        allowHttpLoopback: !cfg.isProd,
      })
    );
  }

  const app = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: cfg.cookieSecret,
    csrfSecret: cfg.csrfSecret,
    edgeTokensByToken: cfg.edgeTokensByToken,
    oidc: cfg.oidc,
    wakeupHub,
    subscriptionManager,
    notificationQueue,
    invitationAcceptBaseUrl,
    logger: true,
  });

  const notifDrainTimer = setInterval(() => {
    void notificationQueue.drainOnce(notificationProvider).catch(() => undefined);
  }, 2000);
  notifDrainTimer.unref?.();

  const shutdown = async () => {
    clearInterval(notifDrainTimer);
    await app.close();
    await listener?.close();
    if (pool) await pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());

  await app.listen({ port: cfg.port, host: "0.0.0.0" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
