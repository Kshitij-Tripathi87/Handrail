#!/usr/bin/env node
/**
 * Handrail Zero-State Local App Launcher (`pnpm run start:app`).
 *
 * Boots the real Control Plane API + built Web Console starting at TRUE ZERO:
 *   - ZERO pre-seeded organizations, users, personas, edges, agents, or proposals
 *   - ZERO /demo/* endpoints or synthetic fixtures
 *   - Persists real state to PostgreSQL (`DATABASE_URL`) or a local SQLite file
 *     (`.handrail-local/control-plane.sqlite`) unless `--fresh` is passed.
 */

import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { Pool } from "pg";
import { EncryptedNotificationQueue, InMemoryNotificationProvider } from "@handrail/notifications";
import {
  ControlPlaneService,
  openControlPlaneSqlite,
  PostgresControlPlaneStore,
  SqliteControlPlaneStore,
} from "@handrail/proposal-domain";
import { createSqliteBackup, type ControlPlaneSqliteDb } from "./db-backup.js";
import {
  applySqliteControlPlaneMigrations,
  buildControlPlaneApp,
  OutboxWakeupHub,
  startPostgresWakeupListener,
  type OidcConfig,
} from "./index.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const WEB_DIST = resolve(ROOT, "apps/web/dist");
const PORT = Number.parseInt(process.env.HANDRAIL_PORT ?? "4173", 10) || 4173;
const DATA_DIR = resolve(process.env.HANDRAIL_DATA_DIR ?? join(ROOT, ".handrail-local"));
const FRESH = process.argv.includes("--fresh");

function sendStaticFile(res: ServerResponse, filePath: string): void {
  const ext = extname(filePath);
  const contentType =
    ext === ".html"
      ? "text/html; charset=utf-8"
      : ext === ".js"
        ? "text/javascript; charset=utf-8"
        : ext === ".css"
          ? "text/css; charset=utf-8"
          : ext === ".svg"
            ? "image/svg+xml"
            : ext === ".png"
              ? "image/png"
              : ext === ".woff2"
                ? "font/woff2"
                : "application/octet-stream";
  res.writeHead(200, {
    "content-type": contentType,
    "cache-control": ext === ".html" ? "no-store" : "public, max-age=300",
  });
  res.end(readFileSync(filePath));
}

function loadOrCreateDevSecrets(dir: string) {
  mkdirSync(dir, { recursive: true });
  const secretsPath = join(dir, "dev-keys.json");
  if (existsSync(secretsPath)) {
    const existing = JSON.parse(readFileSync(secretsPath, "utf8")) as {
      cookieSecret: string;
      csrfSecret: string;
      notificationKeyHex: string;
      oidcSecretKeyHex?: string;
      signingPrivateKey: string;
      signingPublicKey: string;
    };
    if (!existing.oidcSecretKeyHex) {
      existing.oidcSecretKeyHex = randomBytes(32).toString("hex");
      writeFileSync(secretsPath, JSON.stringify(existing, null, 2), { mode: 0o600 });
    }
    return existing as {
      cookieSecret: string;
      csrfSecret: string;
      notificationKeyHex: string;
      oidcSecretKeyHex: string;
      signingPrivateKey: string;
      signingPublicKey: string;
    };
  }
  const kp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const created = {
    cookieSecret: randomBytes(32).toString("hex"),
    csrfSecret: randomBytes(32).toString("hex"),
    notificationKeyHex: randomBytes(32).toString("hex"),
    oidcSecretKeyHex: randomBytes(32).toString("hex"),
    signingPrivateKey: kp.privateKey,
    signingPublicKey: kp.publicKey,
  };
  writeFileSync(secretsPath, JSON.stringify(created, null, 2), { mode: 0o600 });
  return created;
}

function buildOptionalGlobalOidc(publicUrl: string): OidcConfig | undefined {
  const issuer = process.env.HANDRAIL_OIDC_ISSUER?.trim();
  const clientId = process.env.HANDRAIL_OIDC_CLIENT_ID?.trim();
  if (!issuer || !clientId) return undefined;
  return {
    issuer,
    clientId,
    clientSecret: process.env.HANDRAIL_OIDC_CLIENT_SECRET?.trim() || undefined,
    redirectUri: process.env.HANDRAIL_OIDC_REDIRECT_URI?.trim() || `${publicUrl}/auth/oidc/callback`,
    tenantId: process.env.HANDRAIL_OIDC_TENANT_ID?.trim() || "00000000-0000-4000-8000-000000000000",
    scopes: process.env.HANDRAIL_OIDC_SCOPES?.trim() || "openid profile email",
    allowOrganizationAdministration: true,
    allowProductionApprovals: false,
    allowHttpIssuer: process.env.HANDRAIL_OIDC_ALLOW_HTTP_DEV === "true",
  };
}

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("start-local-app is for local zero-state development only; use dist/index.js in production.");
  }
  if (!existsSync(join(WEB_DIST, "index.html"))) {
    throw new Error("apps/web/dist/index.html not found. Run `pnpm -r build` first.");
  }

  if (FRESH && existsSync(DATA_DIR)) {
    rmSync(DATA_DIR, { recursive: true, force: true });
  }
  mkdirSync(DATA_DIR, { recursive: true });

  const secrets = loadOrCreateDevSecrets(DATA_DIR);
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const wakeupHub = new OutboxWakeupHub();

  let pool: Pool | null = null;
  let sqliteDb: ControlPlaneSqliteDb | null = null;
  let listener: { close: () => Promise<void> } | null = null;
  let storageLabel = "";
  const backupDir = resolve(process.env.HANDRAIL_BACKUP_DIR ?? join(DATA_DIR, "backups"));
  const backupIntervalMs = Number.parseInt(process.env.HANDRAIL_BACKUP_INTERVAL_MS ?? "900000", 10) || 900_000;

  const store = databaseUrl
    ? (() => {
        pool = new Pool({ connectionString: databaseUrl, max: 20 });
        storageLabel = "PostgreSQL (DATABASE_URL)";
        return new PostgresControlPlaneStore(pool);
      })()
    : (() => {
        const sqlitePath = join(DATA_DIR, "control-plane.sqlite");
        const existedBeforeBoot = existsSync(sqlitePath);
        const db = openControlPlaneSqlite(sqlitePath);
        sqliteDb = db;
        applySqliteControlPlaneMigrations(db, resolve(ROOT, "db/sqlite"));
        if (existedBeforeBoot) {
          try {
            createSqliteBackup(db, { backupDir, label: "startup" });
          } catch (err) {
            console.error("[backup] startup snapshot warning:", err instanceof Error ? err.message : String(err));
          }
        }
        storageLabel = sqlitePath;
        return new SqliteControlPlaneStore(db);
      })();

  if (databaseUrl) {
    listener = await startPostgresWakeupListener(databaseUrl, wakeupHub);
  }

  const service = new ControlPlaneService(store, {
    signingKid: "local-ed25519-k1",
    signingPrivateKeyPem: secrets.signingPrivateKey,
    signingPublicKeyPem: secrets.signingPublicKey,
    expectedAudience: "handrail-api",
    allowLoopbackWebhooks: true,
    onOutboxEnqueued: (tenantId, environmentId) => wakeupHub.notify(tenantId, environmentId),
  });
  await service.ensureSigningKeyRegistered();

  const notificationQueue = new EncryptedNotificationQueue({
    keyId: "local-notif-k1",
    encryptionKey: Buffer.from(secrets.notificationKeyHex, "hex"),
    store,
  });
  const mailSink = new InMemoryNotificationProvider();

  const publicUrl = `http://127.0.0.1:${PORT}`;
  const optionalOidc = buildOptionalGlobalOidc(publicUrl);
  const app = await buildControlPlaneApp({
    store,
    service,
    cookieSecret: secrets.cookieSecret,
    csrfSecret: secrets.csrfSecret,
    oidc: optionalOidc,
    oidcSecretEncryptionKey: secrets.oidcSecretKeyHex,
    oidcDefaultRedirectUri: `${publicUrl}/auth/oidc/callback`,
    allowHttpOrgOidcForTests: process.env.HANDRAIL_OIDC_ALLOW_HTTP_DEV === "true",
    wakeupHub,
    notificationQueue,
    invitationAcceptBaseUrl: publicUrl,
    logger: false,
  });

  const apiAddress = await app.listen({ host: "127.0.0.1", port: 0 });
  const apiPort = Number(new URL(apiAddress).port);

  const drainTimer = setInterval(() => {
    void notificationQueue.drainOnce(mailSink).catch(() => undefined);
  }, 2000);
  drainTimer.unref?.();

  const backupTimer =
    sqliteDb && backupIntervalMs >= 10_000
      ? setInterval(() => {
          if (!sqliteDb) return;
          try {
            createSqliteBackup(sqliteDb, { backupDir, label: "scheduled" });
          } catch (err) {
            console.error("[backup] scheduled snapshot warning:", err instanceof Error ? err.message : String(err));
          }
        }, backupIntervalMs)
      : null;
  backupTimer?.unref?.();

  const API_PREFIXES = ["/health", "/metrics", "/auth/", "/v1/", "/edge/", "/admin/"];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    if (API_PREFIXES.some((prefix) => urlPath === prefix || urlPath.startsWith(prefix))) {
      const proxyReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: apiPort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: req.headers.host ?? `127.0.0.1:${PORT}` },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res);
        }
      );
      proxyReq.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "BAD_GATEWAY", message: "Control Plane API unreachable" } }));
      });
      req.pipe(proxyReq);
      return;
    }

    const safeRel = urlPath.replace(/^\/+/, "");
    const candidate = resolve(WEB_DIST, safeRel);
    if (candidate.startsWith(WEB_DIST) && existsSync(candidate) && statSync(candidate).isFile()) {
      sendStaticFile(res, candidate);
      return;
    }
    sendStaticFile(res, join(WEB_DIST, "index.html"));
  });

  await new Promise<void>((resolveListen) => server.listen(PORT, "127.0.0.1", resolveListen));

  console.log("");
  console.log("=================================================================");
  console.log(" Handrail Control Plane — Persistent App Ready");
  console.log("=================================================================");
  console.log(` Console URL : ${publicUrl}`);
  console.log(` Storage     : ${storageLabel}`);
  if (sqliteDb) {
    console.log(` Backups     : ${backupDir} (auto startup/15m/shutdown)`);
  }
  console.log(" MCP Server  : node packages/mcp-server/dist/cli.js");
  console.log(" Edge Runtime: node apps/edge-gateway/dist/index.js");
  console.log("=================================================================");

  const shutdown = async () => {
    clearInterval(drainTimer);
    if (backupTimer) clearInterval(backupTimer);
    await new Promise<void>((r) => server.close(() => r()));
    await app.close();
    await listener?.close();
    if (sqliteDb) {
      try {
        createSqliteBackup(sqliteDb, { backupDir, label: "shutdown" });
      } catch {
        // Best-effort shutdown snapshot
      }
      sqliteDb.close();
    }
    if (pool) await pool.end();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
