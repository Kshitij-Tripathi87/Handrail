# Day 1 pilot qualification — candidate-only

Baseline: `ea42b394cf38dcb514307df3a27656ba18d32e3c24a22d8a6001371ae901e825`. Do not merge `main`, close the existing PRs, or connect customer data. Gate G7 remains disabled. A local synthetic pass does not qualify D5 or G6.

## CI acceptance

- Trigger the 14 jobs on the exact final candidate SHA; do not accept an older green run.
- Validate fail-closed split Compose config for Control Plane, Edge, and Evidence. Build and scan five unique runtime images (API, Web, Edge, Workers, Checkpoint). Witness uses the same Checkpoint image with its separate entrypoint; syntax-check both executable entrypoints and record image IDs. Live service health is still a separate assertion.
- Produce five CycloneDX SBOMs and five Trivy image reports. HIGH/CRITICAL findings, including unpatched ones, fail the gate. Remediate rather than relaxing exclusions. Retain Gitleaks and Terraform/source misconfiguration checks. Archive evidence.
- Verify PG16 RLS under NOBYPASSRLS, MySQL, 20-table restore, browser OIDC and smoke rehearsal remotely.

## Synthetic demo acceptance

Run `pnpm -r build`, then `pnpm demo:live --smoke-exit` three times, and `pnpm demo:live` for the manual walkthrough. Use the local loopback URL printed by the runner. Synthetic OIDC is not a real partner IdP. In shadow mode, proposals stay PROPOSED after preview; the no-op is an audit event, not a synthetic status. The legacy `policy_deny` trigger exercises ZERO_MATCH (invalid target); it is honestly marked FAILED, not policy REJECTED. The selected action has no write authority in shadow mode. In the disposable synthetic execution environment only, demonstrate approval, stale rejection (0 receipts), and lost acknowledgement (1 receipt). Verify the unanchored evidence bundle (exit 2) and tampered bundle (exit 1). Do not imply AWS anchoring.

## D5 staging probes

Run `node --test scripts/d5/proofs.test.mjs` and `node scripts/d5/qualify-aws-evidence.mjs --dry-run` first. These do not use AWS. The live command creates retained objects and requires explicit staging authorization. Never use customer data or the deployment role. Build the workspace first. Use Node 24 and AWS CLI v2 on PATH.

Provide the six original environment values listed by dry-run, including full Account B key ARNs and an HTTPS witness. In addition set HANDRAIL_D5_ACCOUNT_A (12 digits), HANDRAIL_D5_PRINCIPAL_ARN (exact Account B STS caller ARN including session name), HANDRAIL_D5_TRAIL_ARN (regional Terraform trail ARN), and HANDRAIL_D5_CONTROL_BUCKET. Use a session valid throughout the run. The script pins its session. Bucket names must be DNS safe without dots.

Use a separate disposable versioned Account B control bucket with Object Lock enabled, no default retention and permission to use the configured encryption key. Restrict the test principal to synthetic keys under d5-control/ with upload, read, read retention, set retention and delete version permissions. Two versions of one random key share a principal. The unlocked version must delete successfully while the COMPLIANCE version must survive for one day. The archive policy independently denies all deletes. Its denial cannot by itself establish lock attribution. Do not relax this policy.

Grant the staging principal archive write/retention and latest plus pinned reads for checkpoints/d5-qual-* in addition to configuration checks. Each run leaves two retained versions at a new synthetic key for about 90 days. Require read-only access to CloudTrail trail, status and event selectors, versioned audit bucket list/get and log decryption. The reader expects the Terraform advanced selector and standard regional AWSLogs delivery layout. It matches request IDs returned by S3 for replacement PUT, pinned GET and denied DELETE, plus caller, account, region, key, result and requested version where applicable. Polling waits up to 15 minutes plus any in-flight request. Raw events are not written to the report.

Use a fresh output path for each invocation. A failed probe exits 1. A successful probe set emits live_probes PASS and exits 2 with NOT_QUALIFIED pending independent review of Account A separation and witness ownership. No probe authorizes G6 or G7.
