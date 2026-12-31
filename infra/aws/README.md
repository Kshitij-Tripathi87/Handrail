# Handrail Two-Account AWS Infrastructure (Account A + Account B)

This directory contains hardened, zero-secret Terraform modules for deploying Handrail's two-account security boundary (ADR-015, D5):

| Account / Environment | Directory | Responsibility | Explicit Prohibitions |
|---|---|---|---|
| **Account A (Control Plane)** | `environments/account-a-pilot` | Multi-AZ RDS PostgreSQL 16, ECS Fargate (`control-plane-api`, `control-plane-workers`, `control-plane-web`), CloudWatch SLO dashboard & SNS alerts | Zero access to Account B KMS signing keys, zero S3 WORM delete/admin rights, zero customer target DB credentials |
| **Account B (Evidence Security)** | `environments/account-b-evidence` | Private-only VPC (no IGW), asymmetric Ed25519 KMS signing key (`ECC_NIST_EDWARDS25519`), separate symmetric SSE-KMS key, S3 Object Lock `COMPLIANCE` bucket (>= 90d, `prevent_destroy`) + CloudTrail S3 data events, SQS FIFO + DLQ, isolated Checkpoint Service & Witness | Zero access to Account A Control Plane DB or customer business payloads (receives opaque leaf hashes only) |

## Deployment Sequence (No Secrets in Terraform State)

1. Provision separate encrypted S3 + DynamoDB Terraform remote state buckets in Account A and Account B.
2. Create runtime secrets directly in AWS Secrets Manager in each account and collect their ARNs.
3. Apply `environments/account-b-evidence` first (or bootstrap `account-a-pilot` IAM role ARN, then wire `account_a_publisher_role_arn` and `account_b_sqs_queue_arn`).
4. Run `pnpm run db:migrate` (Control Plane) and `pnpm run db:migrate -- --target=checkpoint` (Checkpoint Service) from a privileged deployment task inside each private VPC.
5. Run the live D5 qualification script (`node scripts/d5/qualify-aws-evidence.mjs`) against real Account B resources and archive its JSON report before signing off Gate D5.
