# SOURCE PART 004

Snapshot: 7fffebf1bd1426b52ae6a776007562eac6ed9ca18e731f2ea9a8599cd9ce5c7f


## FILE: `db/target/002_customers_sqlite.sql`

- Blob SHA: `df50a456d22ea61aeb25cea86b35c8297fbc2733c6c4fbcb09e952f16f1d8750`
- Characters: 1151

```sql
-- Handrail Synthetic Pilot Target Fixture (SQLite STRICT)
-- Engine: sqlite | Generated deterministically from tests/support/schema-spec.ts

CREATE TABLE IF NOT EXISTS customers (
  customer_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  support_tier TEXT NOT NULL CHECK (support_tier IN ('standard', 'priority')),
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  payment_reference TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (customer_id)
) STRICT;
CREATE INDEX IF NOT EXISTS idx_customers_support_tier ON customers (support_tier);

CREATE TABLE IF NOT EXISTS handrail_execution_receipt (
  receipt_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('apply', 'undo')),
  request_digest TEXT NOT NULL,
  target_set_digest TEXT NOT NULL,
  affected_count INTEGER NOT NULL,
  effect_digest TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  action_version INTEGER NOT NULL,
  policy_version INTEGER NOT NULL,
  applied_values_json TEXT NOT NULL,
  executed_at TEXT NOT NULL,
  PRIMARY KEY (receipt_id),
  UNIQUE (proposal_id, kind, request_digest)
) STRICT;
```


## FILE: `db/target/002_shadow_grants.sql`

- Blob SHA: `5c3a615523b4cc6698a5f351fa97d62d594a37a41d1ef6ef759401a2d6522d18`
- Characters: 405

```sql
-- Local synthetic reader only: no target write or execution authority.
BEGIN;
CREATE ROLE handrail_reader LOGIN PASSWORD 'local_demo_target_reader' NOSUPERUSER NOCREATEROLE NOCREATEDB;
REVOKE ALL ON SCHEMA handrail FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA handrail FROM PUBLIC;
GRANT USAGE ON SCHEMA handrail TO handrail_reader;
GRANT SELECT ON handrail.account TO handrail_reader;
COMMIT;
```


## FILE: `db/target/003_service_roles.sql`

- Blob SHA: `16c503d84d50299f4b78bf7a9a827d476678f8c52426cb8e83a3298710ae2caa`
- Characters: 259

```sql
-- Worker does not need target reads or writes during Day 3.
BEGIN;
CREATE ROLE handrail_target_worker LOGIN PASSWORD 'local_demo_target_worker' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT;
REVOKE ALL ON SCHEMA handrail FROM handrail_target_worker;
COMMIT;
```


## FILE: `deploy/compose/Caddyfile.pilot`

- Blob SHA: `a8ec24671d42fa931d2d09cdd639184d8f2629317f1aa31177e8de2d693ad3e2`
- Characters: 606

```text
{$HANDRAIL_PUBLIC_HOST} {
  encode gzip zstd

  header {
    Strict-Transport-Security "max-age=31536000; includeSubDomains"
    X-Content-Type-Options "nosniff"
    X-Frame-Options "DENY"
    Referrer-Policy "strict-origin-when-cross-origin"
    Content-Security-Policy "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; upgrade-insecure-requests"
    Permissions-Policy "camera=(), microphone=(), geolocation=()"
  }

  reverse_proxy control-plane-web:8080
}
```


## FILE: `deploy/compose/compose.local-demo.yaml`

- Blob SHA: `2abb1ae7d8caf27badb696c1b78171a914860129273d210c6a5d3b31a4945ec0`
- Characters: 4730

```yaml
# =============================================================================
# Handrail Isolated Local Synthetic Demo Stack (NOT FOR PARTNER DATA)
# =============================================================================
# Uses disposable synthetic databases and clearly marked development secrets.
# =============================================================================

services:
  cp-postgres:
    image: postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
    environment:
      POSTGRES_USER: handrail_cp
      POSTGRES_PASSWORD: handrail_cp_dev_only
      POSTGRES_DB: handrail_control_plane
    volumes:
      - ../../db/migrations/002_handbook_v1_schema.sql:/docker-entrypoint-initdb.d/002_handbook_v1_schema.sql:ro
      - ../../db/migrations/003_backend_scale_rls_and_harness.sql:/docker-entrypoint-initdb.d/003_backend_scale_rls_and_harness.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U handrail_cp -d handrail_control_plane"]
      interval: 5s
      timeout: 3s
      retries: 10
    networks:
      - control-plane-net

  target-postgres:
    image: postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
    environment:
      POSTGRES_USER: handrail_target
      POSTGRES_PASSWORD: handrail_target_dev_only
      POSTGRES_DB: crm_target
    volumes:
      - ../../db/target/002_customers_pg.sql:/docker-entrypoint-initdb.d/002_customers_pg.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U handrail_target -d crm_target"]
      interval: 5s
      timeout: 3s
      retries: 10
    networks:
      - customer-private-net

  target-mysql:
    image: mysql:8.4@sha256:2eefa37102820b382a2655dd5f0d3c237dc9e7101881cf8606f0552b134676ac
    profiles: ["mysql-fixture"]
    environment:
      MYSQL_USER: handrail_target
      MYSQL_PASSWORD: handrail_target_dev_only
      MYSQL_ROOT_PASSWORD: handrail_root_dev_only
      MYSQL_DATABASE: crm_target
    healthcheck:
      test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -u handrail_target -phandrail_target_dev_only"]
      interval: 5s
      timeout: 3s
      retries: 15
    networks:
      - customer-private-net

  control-plane-api:
    build:
      context: ../..
      dockerfile: deploy/compose/Dockerfile.control-plane
    depends_on:
      cp-postgres:
        condition: service_healthy
    environment:
      NODE_ENV: development
      PORT: "3000"
      DATABASE_URL: postgres://handrail_cp:handrail_cp_dev_only@cp-postgres:5432/handrail_control_plane
      COOKIE_SECRET: local-dev-cookie-secret-do-not-use-in-prod
      CSRF_SECRET: local-dev-csrf-secret-do-not-use-in-prod
      HANDRAIL_EDGE_TOKEN: ${HANDRAIL_EDGE_TOKEN:-edge-local-dev-token}
      HANDRAIL_TENANT_ID: ${HANDRAIL_TENANT_ID:-00000000-0000-4000-8000-000000000001}
      HANDRAIL_ENVIRONMENT_ID: ${HANDRAIL_ENVIRONMENT_ID:-00000000-0000-4000-8000-000000000002}
    ports:
      - "127.0.0.1:3000:3000"
    networks:
      - control-plane-net

  control-plane-web:
    build:
      context: ../..
      dockerfile: deploy/compose/Dockerfile.web
    depends_on:
      control-plane-api:
        condition: service_healthy
    ports:
      - "127.0.0.1:8080:8080"
    networks:
      - control-plane-net

  edge-gateway:
    build:
      context: ../..
      dockerfile: deploy/compose/Dockerfile.edge
    depends_on:
      control-plane-api:
        condition: service_healthy
      target-postgres:
        condition: service_healthy
    environment:
      NODE_ENV: development
      HANDRAIL_DEPLOYMENT_MODE: local-dev
      HANDRAIL_EDGE_SHADOW_ONLY: ${HANDRAIL_EDGE_SHADOW_ONLY:-false}
      HANDRAIL_CONTROL_PLANE_URL: http://control-plane-api:3000
      HANDRAIL_EDGE_TOKEN: ${HANDRAIL_EDGE_TOKEN:-edge-local-dev-token}
      HANDRAIL_EDGE_ID: ${HANDRAIL_EDGE_ID:-00000000-0000-4000-8000-000000000003}
      HANDRAIL_TENANT_ID: ${HANDRAIL_TENANT_ID:-00000000-0000-4000-8000-000000000001}
      HANDRAIL_ENVIRONMENT_ID: ${HANDRAIL_ENVIRONMENT_ID:-00000000-0000-4000-8000-000000000002}
      HANDRAIL_ENVIRONMENT_NAME: ${HANDRAIL_ENVIRONMENT_NAME:-staging}
      HANDRAIL_DB_ENGINE: postgres
      HANDRAIL_DB_URL: postgres://handrail_target:handrail_target_dev_only@target-postgres:5432/crm_target
      HANDRAIL_EDGE_LOCAL_DB: /var/lib/handrail-edge/edge-local.sqlite
      HANDRAIL_PREIMAGE_KEY_HEX: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef # gitleaks:allow
    volumes:
      - demo_edge_local:/var/lib/handrail-edge
    networks:
      - control-plane-net
      - customer-private-net

volumes:
  demo_edge_local:

networks:
  control-plane-net:
    driver: bridge
  customer-private-net:
    driver: bridge
    internal: true
```


## FILE: `deploy/compose/compose.pilot-control-plane.yaml`

- Blob SHA: `53a00842b9fd6fd906e3a3040ce51df4b5b34beefee276bd2d05d1dc2938e463`
- Characters: 5392

```yaml
# =============================================================================
# Handrail Partner Pilot — Control Plane Bundle
# =============================================================================
# API runtime uses handrail_cp_runtime (never the bootstrap superuser).
# Control Plane has no target database credentials or network route.
# Runtime secrets are mounted as files under /run/secrets.
# =============================================================================

services:
  cp-postgres:
    image: postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${CP_POSTGRES_SUPERUSER:?Set CP_POSTGRES_SUPERUSER}
      POSTGRES_PASSWORD_FILE: /run/secrets/cp_bootstrap_password
      POSTGRES_DB: ${CP_POSTGRES_DB:-handrail_control_plane}
    secrets:
      - cp_bootstrap_password
    volumes:
      - cp_postgres_data:/var/lib/postgresql/data
      - ../../db/migrations/002_handbook_v1_schema.sql:/docker-entrypoint-initdb.d/002_handbook_v1_schema.sql:ro
      - ../../db/migrations/003_backend_scale_rls_and_harness.sql:/docker-entrypoint-initdb.d/003_backend_scale_rls_and_harness.sql:ro
      - ../pilot/sql/002_handrail_cp_runtime.sql:/docker-entrypoint-initdb.d/003_handrail_cp_runtime.sql:ro
      - ../../db/migrations/004_production_identity_membership.sql:/docker-entrypoint-initdb.d/004_production_identity_membership.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${CP_POSTGRES_SUPERUSER:?Set CP_POSTGRES_SUPERUSER} -d ${CP_POSTGRES_DB:-handrail_control_plane}"]
      interval: 10s
      timeout: 5s
      retries: 10
    networks:
      - cp-data-net

  control-plane-api:
    build:
      context: ../..
      dockerfile: deploy/compose/Dockerfile.control-plane
    restart: unless-stopped
    init: true
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    depends_on:
      cp-postgres:
        condition: service_healthy
    environment:
      NODE_ENV: production
      PORT: "3000"
      HANDRAIL_COOKIE_SECURE: "true"
      DATABASE_URL_FILE: /run/secrets/cp_database_url
      COOKIE_SECRET_FILE: /run/secrets/cp_cookie_secret
      CSRF_SECRET_FILE: /run/secrets/cp_csrf_secret
      HANDRAIL_SIGNING_KID: ${HANDRAIL_SIGNING_KID:?Set HANDRAIL_SIGNING_KID}
      HANDRAIL_SIGNING_PRIVATE_KEY_FILE: /run/secrets/cp_signing_private.pem
      HANDRAIL_SIGNING_PUBLIC_KEY_FILE: /run/secrets/cp_signing_public.pem
      HANDRAIL_EDGE_TOKEN_FILE: /run/secrets/cp_edge_token
      HANDRAIL_EDGE_ID: ${HANDRAIL_EDGE_ID:?Set provisioned HANDRAIL_EDGE_ID}
      HANDRAIL_TENANT_ID: ${HANDRAIL_TENANT_ID:?Set provisioned HANDRAIL_TENANT_ID}
      HANDRAIL_ENVIRONMENT_ID: ${HANDRAIL_ENVIRONMENT_ID:?Set provisioned HANDRAIL_ENVIRONMENT_ID}
      HANDRAIL_OIDC_ISSUER: ${HANDRAIL_OIDC_ISSUER:?Set HTTPS HANDRAIL_OIDC_ISSUER}
      HANDRAIL_OIDC_CLIENT_ID: ${HANDRAIL_OIDC_CLIENT_ID:?Set HANDRAIL_OIDC_CLIENT_ID}
      HANDRAIL_OIDC_REDIRECT_URI: ${HANDRAIL_OIDC_REDIRECT_URI:?Set HTTPS HANDRAIL_OIDC_REDIRECT_URI}
      HANDRAIL_OIDC_ROLE_CLAIM: ${HANDRAIL_OIDC_ROLE_CLAIM:-groups}
      HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS: ${HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS:-}
      HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN: ${HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN:-false}
    secrets:
      - cp_database_url
      - cp_cookie_secret
      - cp_csrf_secret
      - cp_signing_private.pem
      - cp_signing_public.pem
      - cp_edge_token
    networks:
      - cp-data-net
      - cp-app-net

  control-plane-web:
    build:
      context: ../..
      dockerfile: deploy/compose/Dockerfile.web
    restart: unless-stopped
    init: true
    read_only: true
    tmpfs:
      - /tmp
      - /var/cache/nginx
      - /var/run
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    depends_on:
      control-plane-api:
        condition: service_healthy
    networks:
      - cp-app-net

  reverse-proxy:
    image: caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
    restart: unless-stopped
    depends_on:
      control-plane-web:
        condition: service_healthy
    environment:
      HANDRAIL_PUBLIC_HOST: ${HANDRAIL_PUBLIC_HOST:?Set HTTPS HANDRAIL_PUBLIC_HOST}
    ports:
      - "443:443"
      - "80:80"
    volumes:
      - ./Caddyfile.pilot:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    networks:
      - cp-app-net

secrets:
  cp_bootstrap_password:
    file: ${CP_POSTGRES_PASSWORD_HOST_PATH:?Set bootstrap password secret file path}
  cp_database_url:
    file: ${DATABASE_URL_HOST_PATH:?Set restricted runtime DATABASE_URL secret file path}
  cp_cookie_secret:
    file: ${COOKIE_SECRET_HOST_PATH:?Set cookie secret file path}
  cp_csrf_secret:
    file: ${CSRF_SECRET_HOST_PATH:?Set CSRF secret file path}
  cp_signing_private.pem:
    file: ${HANDRAIL_SIGNING_PRIVATE_KEY_HOST_PATH:?Set Ed25519 private key file path}
  cp_signing_public.pem:
    file: ${HANDRAIL_SIGNING_PUBLIC_KEY_HOST_PATH:?Set Ed25519 public key file path}
  cp_edge_token:
    file: ${HANDRAIL_EDGE_TOKEN_HOST_PATH:?Set scoped Edge token secret file path}

volumes:
  cp_postgres_data:
  caddy_data:
  caddy_config:

networks:
  cp-data-net:
    internal: true
  cp-app-net:
    driver: bridge
```


## FILE: `deploy/compose/compose.pilot-edge.yaml`

- Blob SHA: `bc0c898382ecfa7128b0f340ed0530d1b7754fd45acb366e95d13f94eee24251`
- Characters: 2318

```yaml
# =============================================================================
# Handrail Partner Pilot — Customer-Side Shadow-Only Edge Gateway Bundle
# =============================================================================
# - Production runtime enforces shadow-only mode and PostgreSQL-only target.
# - Outbound HTTPS to Control Plane; no inbound published ports.
# - PostgreSQL TLS verifies the configured partner CA.
# - Secrets are mounted as files under /run/secrets.
# - Host firewall must restrict egress to CP HTTPS + approved PostgreSQL host.
# =============================================================================

services:
  edge-gateway:
    build:
      context: ../..
      dockerfile: deploy/compose/Dockerfile.edge
    restart: unless-stopped
    init: true
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    environment:
      NODE_ENV: production
      HANDRAIL_EDGE_SHADOW_ONLY: "true"
      HANDRAIL_CONTROL_PLANE_URL: ${HANDRAIL_CONTROL_PLANE_URL:?Set HTTPS Control Plane URL}
      HANDRAIL_EDGE_TOKEN_FILE: /run/secrets/edge_token
      HANDRAIL_EDGE_ID: ${HANDRAIL_EDGE_ID:?Set provisioned edge UUID}
      HANDRAIL_TENANT_ID: ${HANDRAIL_TENANT_ID:?Set provisioned tenant UUID}
      HANDRAIL_ENVIRONMENT_ID: ${HANDRAIL_ENVIRONMENT_ID:?Set provisioned environment UUID}
      HANDRAIL_ENVIRONMENT_NAME: ${HANDRAIL_ENVIRONMENT_NAME:-pilot-shadow}
      HANDRAIL_DB_ENGINE: postgres
      HANDRAIL_DB_CONNECTION_NAME: ${HANDRAIL_DB_CONNECTION_NAME:-crm_primary}
      HANDRAIL_DB_URL_FILE: /run/secrets/partner_target_db_url
      HANDRAIL_DB_CA_FILE: /run/secrets/partner_pg_ca.pem
      HANDRAIL_EDGE_LOCAL_DB: /var/lib/handrail-edge/edge-local.sqlite
      HANDRAIL_POLICY_BUNDLE_MAX_AGE_SECONDS: 300
    secrets:
      - edge_token
      - partner_target_db_url
      - partner_pg_ca.pem
    volumes:
      - edge_local_state:/var/lib/handrail-edge

secrets:
  edge_token:
    file: ${HANDRAIL_EDGE_TOKEN_HOST_PATH:?Set scoped Edge token secret file path}
  partner_target_db_url:
    file: ${HANDRAIL_DB_URL_HOST_PATH:?Set read-only target DSN secret file path}
  partner_pg_ca.pem:
    file: ${HANDRAIL_DB_CA_HOST_PATH:?Set partner PostgreSQL CA certificate file path}

volumes:
  edge_local_state:
```


## FILE: `deploy/compose/compose.yaml`

- Blob SHA: `b1311035f6c2b2846bffec8d12c17f0ddfc2bcb1a73bc6b23f5e89c5c7ee8dab`
- Characters: 310

```yaml
# Compatibility wrapper pointing developers to the isolated local synthetic demo.
# For partner pilot deployments, NEVER use this file; deploy the split manifests:
#   1. deploy/compose/compose.pilot-control-plane.yaml
#   2. deploy/compose/compose.pilot-edge.yaml
include:
  - path: ./compose.local-demo.yaml
```


## FILE: `deploy/compose/Dockerfile.control-plane`

- Blob SHA: `80484d4ca0456cd71bd2af7b065a959811b40b4bc00a056a1331989c63c0b1ac`
- Characters: 2896

```text
# syntax=docker/dockerfile:1.7
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS builder

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.24.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/control-plane-api/package.json ./apps/control-plane-api/
COPY apps/edge-gateway/package.json ./apps/edge-gateway/
COPY apps/reference-agent/package.json ./apps/reference-agent/
COPY apps/web/package.json ./apps/web/
COPY apps/workers/package.json ./apps/workers/
COPY examples/demo-agent/package.json ./examples/demo-agent/
COPY packages/action-contracts/package.json ./packages/action-contracts/
COPY packages/connectors/package.json ./packages/connectors/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/db-adapters/package.json ./packages/db-adapters/
COPY packages/edge-gateway/package.json ./packages/edge-gateway/
COPY packages/evidence/package.json ./packages/evidence/
COPY packages/mcp-server/package.json ./packages/mcp-server/
COPY packages/observability/package.json ./packages/observability/
COPY packages/policy/package.json ./packages/policy/
COPY packages/proposal-domain/package.json ./packages/proposal-domain/
COPY packages/provider-adapters/package.json ./packages/provider-adapters/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/verify/package.json ./packages/verify/
COPY tests/package.json ./tests/

RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY packages/contracts ./packages/contracts
COPY packages/action-contracts ./packages/action-contracts
COPY packages/policy ./packages/policy
COPY packages/evidence ./packages/evidence
COPY packages/observability ./packages/observability
COPY packages/db-adapters ./packages/db-adapters
COPY packages/edge-gateway ./packages/edge-gateway
COPY packages/proposal-domain ./packages/proposal-domain
COPY apps/control-plane-api ./apps/control-plane-api

RUN pnpm --filter @handrail/control-plane-api... build \
  && pnpm --filter @handrail/control-plane-api --prod --legacy deploy /prod

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime

WORKDIR /app
ENV NODE_ENV=production

RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
     /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*

COPY --from=builder --chown=node:node /prod/package.json ./package.json
COPY --from=builder --chown=node:node /prod/dist ./dist
COPY --from=builder --chown=node:node /prod/node_modules ./node_modules

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/index.js"]
```


## FILE: `deploy/compose/Dockerfile.edge`

- Blob SHA: `78600bb317a98370b3c116c9b9a499f350ef69a6ef79095e44ddad90d263623e`
- Characters: 2910

```text
# syntax=docker/dockerfile:1.7
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS builder

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.24.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/control-plane-api/package.json ./apps/control-plane-api/
COPY apps/edge-gateway/package.json ./apps/edge-gateway/
COPY apps/reference-agent/package.json ./apps/reference-agent/
COPY apps/web/package.json ./apps/web/
COPY apps/workers/package.json ./apps/workers/
COPY examples/demo-agent/package.json ./examples/demo-agent/
COPY packages/action-contracts/package.json ./packages/action-contracts/
COPY packages/connectors/package.json ./packages/connectors/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/db-adapters/package.json ./packages/db-adapters/
COPY packages/edge-gateway/package.json ./packages/edge-gateway/
COPY packages/evidence/package.json ./packages/evidence/
COPY packages/mcp-server/package.json ./packages/mcp-server/
COPY packages/observability/package.json ./packages/observability/
COPY packages/policy/package.json ./packages/policy/
COPY packages/proposal-domain/package.json ./packages/proposal-domain/
COPY packages/provider-adapters/package.json ./packages/provider-adapters/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/verify/package.json ./packages/verify/
COPY tests/package.json ./tests/

RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY packages/contracts ./packages/contracts
COPY packages/action-contracts ./packages/action-contracts
COPY packages/policy ./packages/policy
COPY packages/db-adapters ./packages/db-adapters
COPY packages/edge-gateway ./packages/edge-gateway
COPY apps/edge-gateway ./apps/edge-gateway

RUN pnpm --filter @handrail/edge-gateway... build \
  && pnpm --filter @handrail/edge-gateway --prod --legacy deploy /prod

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS runtime

WORKDIR /app
ENV NODE_ENV=production
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
     /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* \
  && mkdir -p /var/lib/handrail-edge && chown node:node /var/lib/handrail-edge

COPY --from=builder --chown=node:node /prod/package.json ./package.json
COPY --from=builder --chown=node:node /prod/dist ./dist
COPY --from=builder --chown=node:node /prod/node_modules ./node_modules

USER node

# Outbound-only gateway: zero EXPOSE ports. Health verifies local state file accessibility.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const fs = require('node:fs'); const p = process.env.HANDRAIL_EDGE_LOCAL_DB || '/var/lib/handrail-edge/edge-local.sqlite'; process.exit(fs.existsSync(p) ? 0 : 1)"

CMD ["node", "dist/index.js"]
```


## FILE: `deploy/compose/Dockerfile.web`

- Blob SHA: `2611aacc25d9bbc5b3c2f740d3a2d0f04660095c52d2b6e6eb40c44e09dde40d`
- Characters: 2111

```text
# syntax=docker/dockerfile:1.7
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS builder

WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.24.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/control-plane-api/package.json ./apps/control-plane-api/
COPY apps/edge-gateway/package.json ./apps/edge-gateway/
COPY apps/reference-agent/package.json ./apps/reference-agent/
COPY apps/web/package.json ./apps/web/
COPY apps/workers/package.json ./apps/workers/
COPY examples/demo-agent/package.json ./examples/demo-agent/
COPY packages/action-contracts/package.json ./packages/action-contracts/
COPY packages/connectors/package.json ./packages/connectors/
COPY packages/contracts/package.json ./packages/contracts/
COPY packages/db-adapters/package.json ./packages/db-adapters/
COPY packages/edge-gateway/package.json ./packages/edge-gateway/
COPY packages/evidence/package.json ./packages/evidence/
COPY packages/mcp-server/package.json ./packages/mcp-server/
COPY packages/observability/package.json ./packages/observability/
COPY packages/policy/package.json ./packages/policy/
COPY packages/proposal-domain/package.json ./packages/proposal-domain/
COPY packages/provider-adapters/package.json ./packages/provider-adapters/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/verify/package.json ./packages/verify/
COPY tests/package.json ./tests/

RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY packages/contracts ./packages/contracts
COPY apps/web ./apps/web

RUN pnpm --filter @handrail/contracts build && pnpm --filter @handrail/web build

FROM nginx/nginx-unprivileged:1.31.11-alpine@sha256:7ed6972cf804e680256d3dabe6e60e74eb47ea5ca385e9bb82e49d534cc9d6c5 AS runtime

USER 0
RUN apk upgrade --no-cache

COPY deploy/compose/nginx.web.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

USER 101
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health >/dev/null 2>&1 || exit 1
```


## FILE: `deploy/compose/nginx.web.conf`

- Blob SHA: `5649a16daf84c21f4801fe599b30c07b0e50a3d9dd23ecf7fc2f0d82b658aed1`
- Characters: 1096

```text
server {
  listen 8080;
  server_name _;
  root /usr/share/nginx/html;
  index index.html;

  add_header X-Content-Type-Options "nosniff" always;
  add_header X-Frame-Options "DENY" always;
  add_header Referrer-Policy "strict-origin-when-cross-origin" always;

  location /v1/ {
    proxy_pass http://control-plane-api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  location /auth/ {
    proxy_pass http://control-plane-api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  location /edge/ {
    proxy_pass http://control-plane-api:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  location = /health {
    proxy_pass http://control-plane-api:3000/health;
  }

  location = /metrics {
    return 404;
  }

  location / {
    try_files $uri $uri/ /index.html;
  }
}
```


## FILE: `deploy/helm/edge-gateway/Chart.yaml`

- Blob SHA: `461d2da95264adc51b985549e32be78e52c671a44a1bc0e99aff4a6c35f773b5`
- Characters: 169

```yaml
apiVersion: v2
name: handrail-edge-gateway
description: Customer-side outbound-only Handrail Edge Execution Gateway
type: application
version: 0.1.0
appVersion: "1.0.0"
```


## FILE: `deploy/helm/edge-gateway/templates/deployment.yaml`

- Blob SHA: `d506ef44daba70450b6ed914b44a8eb6c146bd5c8fb5f5ad7cedc052f4ca41e1`
- Characters: 1910

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: handrail-edge-gateway
spec:
  replicas: {{ .Values.replicaCount }}
  selector:
    matchLabels:
      app: handrail-edge-gateway
  template:
    metadata:
      labels:
        app: handrail-edge-gateway
    spec:
      securityContext:
        runAsNonRoot: true
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: edge-gateway
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          envFrom:
            - secretRef:
                name: handrail-edge-secrets
          env:
            - name: NODE_ENV
              value: "production"
            - name: HANDRAIL_CONTROL_PLANE_URL
              value: "{{ .Values.controlPlane.url }}"
            - name: HANDRAIL_ENVIRONMENT_NAME
              value: "{{ .Values.controlPlane.environmentName }}"
            - name: HANDRAIL_POLL_INTERVAL_MS
              value: "{{ .Values.controlPlane.pollIntervalMs }}"
            - name: HANDRAIL_POLICY_BUNDLE_MAX_AGE_SECONDS
              value: "{{ .Values.controlPlane.policyBundleMaxAgeSeconds }}"
            - name: HANDRAIL_DB_ENGINE
              value: "{{ .Values.targetDatabase.engine }}"
            - name: HANDRAIL_DB_CONNECTION_NAME
              value: "{{ .Values.targetDatabase.connectionName }}"
            - name: HANDRAIL_EDGE_LOCAL_DB
              value: "/var/lib/handrail-edge/edge-local.sqlite"
          volumeMounts:
            - name: edge-state
              mountPath: /var/lib/handrail-edge
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
      volumes:
        - name: edge-state
          emptyDir: {}
```


## FILE: `deploy/helm/edge-gateway/templates/networkpolicy.yaml`

- Blob SHA: `55a5379df00dc5ad26ea208ef21dd183e334c477f29f8c616dd552bb16d4b0d7`
- Characters: 507

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: handrail-edge-egress-only
spec:
  podSelector:
    matchLabels:
      app: handrail-edge-gateway
  policyTypes:
    - Ingress
    - Egress
  # Zero inbound connections permitted into the customer Edge Gateway
  ingress: []
  egress:
    - ports:
        - protocol: TCP
          port: 443
        - protocol: TCP
          port: 5432
        - protocol: TCP
          port: 3306
    - ports:
        - protocol: UDP
          port: 53
```


## FILE: `deploy/helm/edge-gateway/templates/secret.example.yaml`

- Blob SHA: `1c6a0aa9ee71cbe2c06e99cebb21bade031e0e1a953ed8ab4db751e262f2f494`
- Characters: 525

```yaml
# Populate in a KMS/SealedSecret before applying — never commit real credentials.
apiVersion: v1
kind: Secret
metadata:
  name: handrail-edge-secrets
type: Opaque
stringData:
  HANDRAIL_EDGE_TOKEN: "replace-with-edge-token"
  HANDRAIL_EDGE_ID: "replace-with-edge-uuid"
  HANDRAIL_TENANT_ID: "replace-with-tenant-uuid"
  HANDRAIL_ENVIRONMENT_ID: "replace-with-environment-uuid"
  HANDRAIL_DB_URL: "postgres://handrail_writer:CHANGE_ME@db.internal:5432/crm?sslmode=verify-full"
  HANDRAIL_PREIMAGE_KEY_HEX: "CHANGE_ME_HEX_KEY"
```


## FILE: `deploy/helm/edge-gateway/values.yaml`

- Blob SHA: `c3b56d51b6fa05a144e87a60871b0bf28685dcc4595ef59156fe1b18dc2fa33f`
- Characters: 435

```yaml
replicaCount: 1

image:
  repository: ghcr.io/handrail/edge-gateway
  tag: "1.0.0"
  pullPolicy: IfNotPresent

controlPlane:
  url: "https://control.handrail.example.com"
  environmentName: "production"
  pollIntervalMs: 1000
  policyBundleMaxAgeSeconds: 300

targetDatabase:
  engine: "postgres"
  connectionName: "crm_primary"

resources:
  requests:
    cpu: "100m"
    memory: "128Mi"
  limits:
    cpu: "500m"
    memory: "512Mi"
```


## FILE: `deploy/pilot/.env.pilot-cp.example`

- Blob SHA: `c5bc53896337de413eeae6d7909f452e5d5027342b432eb5bb63218606598ce7`
- Characters: 1182

```text
# Handrail Partner Pilot — Control Plane Host Environment Template
# Secret values are not stored here; paths point to chmod 600 secret files.
HANDRAIL_PUBLIC_HOST=handrail-pilot.partner.example
CP_POSTGRES_SUPERUSER=handrail_cp_bootstrap
CP_POSTGRES_DB=handrail_control_plane
CP_POSTGRES_PASSWORD_HOST_PATH=./secrets/cp_bootstrap_password
DATABASE_URL_HOST_PATH=./secrets/cp_runtime_database_url
COOKIE_SECRET_HOST_PATH=./secrets/cp_cookie_secret
CSRF_SECRET_HOST_PATH=./secrets/cp_csrf_secret
HANDRAIL_SIGNING_KID=pilot-ed25519-2026-12
HANDRAIL_SIGNING_PRIVATE_KEY_HOST_PATH=./secrets/cp_signing_private.pem
HANDRAIL_SIGNING_PUBLIC_KEY_HOST_PATH=./secrets/cp_signing_public.pem
HANDRAIL_EDGE_TOKEN_HOST_PATH=./secrets/cp_edge_token

HANDRAIL_EDGE_ID=00000000-0000-4000-8000-000000000003
HANDRAIL_TENANT_ID=00000000-0000-4000-8000-000000000001
HANDRAIL_ENVIRONMENT_ID=00000000-0000-4000-8000-000000000002

HANDRAIL_OIDC_ISSUER=https://idp.partner.example
HANDRAIL_OIDC_CLIENT_ID=handrail-pilot-console
HANDRAIL_OIDC_REDIRECT_URI=https://handrail-pilot.partner.example/auth/oidc/callback
HANDRAIL_OIDC_ROLE_CLAIM=groups
HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS=handrail-pilot-observers
```
