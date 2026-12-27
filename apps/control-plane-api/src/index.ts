#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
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
import { parseSeatPriceCatalog, type SeatPriceCatalog } from "@handrail/billing";
import { DEFAULT_PLANS } from "@handrail/billing-contracts";
export * from "./app.js";
export * from "./oidc.js";

export interface ValidatedControlPlaneConfig {
  isProd: boolean;
  seatPriceCatalog: SeatPriceCatalog;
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
  defaultPlanCode: string;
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
  const defaultPlanCode = env.HANDRAIL_DEFAULT_PLAN_CODE?.trim() || "shadow_pilot_v1";
  if (!Object.hasOwn(DEFAULT_PLANS, defaultPlanCode)) {
    throw new Error(`HANDRAIL_DEFAULT_PLAN_CODE references unknown plan '${defaultPlanCode}'`);
  }
  const oidc = parseOidcConfig(env);
  if (isProd && !oidc) {
    throw new Error("HANDRAIL_OIDC_ISSUER, client ID, redirect URI and observer group allowlist are required in production");
  }
  const edgeTokensByToken =
    edgeToken && env.HANDRAIL_TENANT_ID && env.HANDRAIL_ENVIRONMENT_ID
      ? {
          [edgeToken]: {
            edgeId: env.HANDRAIL_EDGE_ID ?? "edge-1",
            tenantId: env.HANDRAIL_TENANT_ID,
            environmentId: env.HANDRAIL_ENVIRONMENT_ID,
          },
        }
      : {};

  return {
    isProd,
    seatPriceCatalog: parseSeatPriceCatalog(resolveSecretValue(env, "HANDRAIL_BILLING_PRICE_CATALOG_JSON")),
    defaultPlanCode,
    port: Number(env.PORT ?? 3000),
    sqlitePath,
    databaseUrl: databaseUrl ?? (isProd ? undefined : "postgres://handrail:handrail@localhost:5432/handrail"),
    pgPoolMax: Number(env.PG_POOL_MAX ?? 20),
    pgIdleTimeoutMs: Number(env.PG_IDLE_TIMEOUT_MS ?? 30_000),
    pgConnectionTimeoutMs: Number(env.PG_CONNECTION_TIMEOUT_MS ?? 5_000),
    pgStatementTimeoutMs: Number(env.PG_STATEMENT_TIMEOUT_MS ?? 10_000),
    cookieSecret: resolveSecretValue(env, "COOKIE_SECRET") ?? "dev-secret-change-in-prod",
    csrfSecret: resolveSecretValue(env, "CSRF_SECRET") ?? "dev-csrf-change-in-prod",
    signingKid: kid,
    signingPrivateKey: privateKey,
    signingPublicKey: publicKey,
    expectedAudience: env.HANDRAIL_TOKEN_AUDIENCE,
    edgeTokensByToken,
    oidc,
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

  const connect = async () => {
    if (stopped) return;
    const c = new Client({ connectionString });
    client = c;
    c.on("notification", (msg) => {
      if (msg.channel === "handrail_outbox" && msg.payload) {
        const [tenantId, envId] = msg.payload.split(":");
        if (tenantId && envId) {
          hub.notify(tenantId, envId);
        }
      }
    });
    c.on("error", () => {
      if (!stopped) {
        reconnectTimer = setTimeout(() => {
          void connect();
        }, 1000);
        reconnectTimer.unref?.();
      }
    });
    try {
      await c.connect();
      await c.query("LISTEN handrail_outbox");
    } catch {
      if (!stopped) {
        reconnectTimer = setTimeout(() => {
          void connect();
        }, 1000);
        reconnectTimer.unref?.();
      }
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

async function main() {
  const cfg = validateControlPlaneStartupConfig(process.env);
  const wakeupHub = new OutboxWakeupHub();

  let pool: Pool | null = null;
  let listener: { close: () => Promise<void> } | null = null;

  const store = cfg.sqlitePath
    ? new SqliteControlPlaneStore(openControlPlaneSqlite(cfg.sqlitePath))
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

  const notifKeyHex = resolveSecretValue(process.env, "HANDRAIL_NOTIFICATION_KEY_HEX");
  const notifKey =
    notifKeyHex && /^[0-9a-f]{64}$/i.test(notifKeyHex)
      ? Buffer.from(notifKeyHex, "hex")
      : cfg.isProd
      ? createHash("sha256").update(cfg.cookieSecret, "utf8").digest()
      : randomBytes(32);
  const notificationQueue = new EncryptedNotificationQueue({
    keyId: process.env.HANDRAIL_NOTIFICATION_KEY_ID ?? "notif-k1",
    encryptionKey: notifKey,
  });

  const emailRelayUrl = resolveSecretValue(process.env, "HANDRAIL_EMAIL_RELAY_URL");
  const notificationProvider: NotificationProvider = emailRelayUrl
    ? new HttpRelayNotificationProvider({
        endpointUrl: emailRelayUrl,
        fromAddress: process.env.HANDRAIL_EMAIL_FROM ?? "no-reply@handrail.local",
        apiKey: resolveSecretValue(process.env, "HANDRAIL_EMAIL_RELAY_API_KEY"),
        signingSecret: resolveSecretValue(process.env, "HANDRAIL_EMAIL_RELAY_SIGNING_SECRET"),
        allowHttpLoopback: !cfg.isProd,
      })
    : new InMemoryNotificationProvider();

  const invitationAcceptBaseUrl =
    process.env.HANDRAIL_PUBLIC_URL?.trim() ||
    (cfg.oidc?.redirectUri ? new URL(cfg.oidc.redirectUri).origin : `http://127.0.0.1:${cfg.port}`);

  const app = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: cfg.cookieSecret,
    csrfSecret: cfg.csrfSecret,
    edgeTokensByToken: cfg.edgeTokensByToken,
    oidc: cfg.oidc,
    seatPriceCatalog: cfg.seatPriceCatalog,
    defaultPlanCode: cfg.defaultPlanCode,
    wakeupHub,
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

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
