# Handrail Phase B — AWS Account A & Account B Staging Bootstrap and Gate D5 Runbook

**Target Region:** `ap-south-1` (Mumbai)
**Required Prerequisites (Operator Workstation / Bastion / CI Runner):**
- Two **distinct** AWS accounts: **Account A** (Control Plane) and **Account B** (Evidence Security Domain) with separate IAM administrators (`AWS_PROFILE=handrail-acct-a` and `AWS_PROFILE=handrail-acct-b`).
- AWS CLI v2, Terraform `>= 1.9.0`, Docker, OpenSSL, Node.js `24+`, and `pnpm@11.24.0`.
- **Gate G7 remains strictly disabled (`write_enabled=false`, `shadow_only=true`). Zero customer data is connected until Gate D5 and Gate G6 both pass.**

---

## Step 0 — Verify Two-Account Operator Preflight (Read-Only, Fail-Closed)

Before creating any cloud resources, verify that both distinct AWS account profiles (`handrail-acct-a` != `handrail-acct-b`), the operator toolchain (`aws`, `terraform`, `docker`, `openssl`, `node`), and local D5 dry-run/proof tests pass:

```bash
node scripts/aws/check-two-account-preflight.mjs \
  --account-a-profile=handrail-acct-a \
  --account-b-profile=handrail-acct-b
```

Proceed only when `preflight_status` is `"READY_FOR_TERRAFORM_APPLY"` and `distinct_accounts_verified` is `true`.

## Step 1 — Bootstrap Remote State Buckets, Lock Tables, ECR & D5 Control Bucket

```bash
AWS_PROFILE=handrail-acct-a ./scripts/aws/bootstrap-state-and-ecr.sh --account=a --region=ap-south-1 --env=pilot
AWS_PROFILE=handrail-acct-b ./scripts/aws/bootstrap-state-and-ecr.sh --account=b --region=ap-south-1 --env=pilot
```

Record the printed `terraform init -backend-config=...` flags for both accounts and the Account B `HANDRAIL_D5_CONTROL_BUCKET` name.

## Step 2 — Build & Push Digest-Pinned Container Images (`@sha256:...`)

```bash
AWS_PROFILE=handrail-acct-a ./scripts/aws/build-and-push-images.sh --account=a --region=ap-south-1
AWS_PROFILE=handrail-acct-b ./scripts/aws/build-and-push-images.sh --account=b --region=ap-south-1
```

Copy all four `PINNED_URI` values into `terraform.tfvars` (never use mutable `:latest` tags).

## Step 3 — Seed AWS Secrets Manager (Zero Plaintext in State or Git)

```bash
AWS_PROFILE=handrail-acct-a ./scripts/aws/seed-secrets-manager.sh --account=a --region=ap-south-1 --env=pilot
AWS_PROFILE=handrail-acct-b ./scripts/aws/seed-secrets-manager.sh --account=b --region=ap-south-1 --env=pilot
```

Copy ONLY the printed Secret ARNs (including Account A's `oidc_secret_encryption_key` for per-organization OIDC client secret encryption at rest) into:
- `infra/aws/environments/account-a-pilot/terraform.tfvars` (from `terraform.tfvars.example`)
- `infra/aws/environments/account-b-evidence/terraform.tfvars` (from `terraform.tfvars.example`)

## Step 4 — Apply Account A and Account B Terraform Stacks

1. **Account A Pass 1 (provision VPC, IAM role, RDS, ECS):**
   ```bash
   cd infra/aws/environments/account-a-pilot
   AWS_PROFILE=handrail-acct-a terraform init \
     -backend-config="bucket=handrail-tfstate-pilot-acct-a-<ACCT_A_ID>" \
     -backend-config="key=handrail/pilot/account-a.tfstate" \
     -backend-config="region=ap-south-1" \
     -backend-config="dynamodb_table=handrail-tflock-pilot-acct-a"
   AWS_PROFILE=handrail-acct-a terraform plan -out=acct-a.plan
   AWS_PROFILE=handrail-acct-a terraform apply acct-a.plan
   ```
   Copy output `workers_publisher_role_arn` into Account B's `terraform.tfvars`.

2. **Account B Apply (KMS Ed25519, S3 Object Lock COMPLIANCE + CloudTrail, SQS FIFO, Checkpoint Service & Witness):**
   ```bash
   cd ../account-b-evidence
   AWS_PROFILE=handrail-acct-b terraform init \
     -backend-config="bucket=handrail-tfstate-pilot-acct-b-<ACCT_B_ID>" \
     -backend-config="key=handrail/pilot/account-b.tfstate" \
     -backend-config="region=ap-south-1" \
     -backend-config="dynamodb_table=handrail-tflock-pilot-acct-b"
   AWS_PROFILE=handrail-acct-b terraform plan -out=acct-b.plan
   AWS_PROFILE=handrail-acct-b terraform apply acct-b.plan
   ```
   Copy Account B's `sqs_queue_arn` back into Account A's `terraform.tfvars` and re-apply Account A so Workers IAM policy binds the exact Account B queue ARN.

## Step 5 — Run Idempotent PostgreSQL 16 Migrations & Verify Least-Privilege Runtime Role

From a private VPC migration task / bastion with access to the RDS master secret:

1. **Account A Control Plane (`002..020` + `handrail_cp_runtime`):**
   ```bash
   DATABASE_URL="postgres://<master>@<acct-a-rds-endpoint>:5432/handrail_control_plane?sslmode=require" \
     pnpm run db:migrate
   ```
   Confirm log output: `verified handrail_cp_runtime (rolcanlogin=true, rolsuper=false, rolbypassrls=false)` and all migrations through `020_notification_and_recovery_reconcilers.sql` applied.
   Set a strong password on `handrail_cp_runtime` via `ALTER ROLE` and update `handrail/pilot/acct-a/database_url` in AWS Secrets Manager with the restricted `handrail_cp_runtime` DSN.

2. **Account B Checkpoint Service (`db/checkpoint-service/postgres/001_checkpoint_log.sql`):**
   ```bash
   CHECKPOINT_DATABASE_URL="postgres://<ckpt-user>@<acct-b-ckpt-rds-endpoint>:5432/handrail_checkpoints?sslmode=require" \
     pnpm run db:migrate -- --target=checkpoint
   ```
   Update `handrail/pilot/acct-b/checkpoint_database_url`, `witness_database_url`, and pin Account B's KMS public key in `witness_trusted_log_keys`.

## Step 6 — Execute Live Gate D5 AWS Evidence Qualification

1. Verify local unit tests and dry-run first:
   ```bash
   pnpm -r build
   node --test scripts/d5/proofs.test.mjs
   node scripts/d5/qualify-aws-evidence.mjs --dry-run
   ```
2. Assume a scoped Account B D5 staging test role (`aws sts assume-role`) — never use root or the Terraform deployment role — and execute:
   ```bash
   AWS_REGION=ap-south-1 \
   HANDRAIL_D5_ACCOUNT_A="<12-digit-acct-a-id>" \
   HANDRAIL_D5_PRINCIPAL_ARN="<exact-assumed-sts-role-arn>" \
   HANDRAIL_D5_TRAIL_ARN="<acct-b-cloudtrail_arn>" \
   HANDRAIL_D5_CONTROL_BUCKET="handrail-d5-control-pilot-<acct-b-id>" \
   HANDRAIL_CHECKPOINT_KMS_KEY_ID="<acct-b-checkpoint_signing_key_arn>" \
   HANDRAIL_ARCHIVE_BUCKET="<acct-b-archive_bucket_name>" \
   HANDRAIL_ARCHIVE_SSE_KMS_KEY_ID="<acct-b-archive_sse_key_arn>" \
   HANDRAIL_WITNESS_URL="<https-witness-endpoint>" \
   HANDRAIL_WITNESS_AUTH_TOKEN="<witness-token>" \
     node scripts/d5/qualify-aws-evidence.mjs --output="reports/d5-aws-$(date -u +%Y%m%dT%H%M%SZ).json"
   ```
3. Confirm `live_probes: "PASS"` (exit code `2` is expected until an independent security reviewer signs off Account A separation and Witness ownership), verify CloudWatch alarm wiring (`P0-CRITICAL-checkpoint-fork-detected` in Account B, `CRITICAL-evidence-tamper` and `worker-tick-errors` in Account A), verify the `/recovery` Operator Recovery Console renders clean zero-alert status with `g7_customer_writes_enabled: false`, archive the JSON report, and run one live **RDS PostgreSQL 16 PITR restore drill** per `docs/runbooks/postgres-backup-restore-and-dr.md`.
