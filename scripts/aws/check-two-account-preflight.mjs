#!/usr/bin/env node
/**
 * Handrail Phase B / Gate D5 — Zero-Mutation Two-Account AWS Preflight Readiness Check.
 *
 * Strictly read-only: NEVER mutates AWS resources, NEVER creates IAM roles/buckets/keys,
 * and NEVER prints secret values. Fails closed if only a single AWS account is configured
 * (Gate D5 mandates two distinct AWS accounts: Account A != Account B) or if required
 * operator tools (`aws`, `terraform`, `docker`, `openssl`, `node`) are absent.
 *
 * Usage:
 *   node scripts/aws/check-two-account-preflight.mjs
 *   node scripts/aws/check-two-account-preflight.mjs --account-a-profile=handrail-acct-a --account-b-profile=handrail-acct-b
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

const repoRoot = resolve(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "../..");

function parseArgs(argv) {
  let accountAProfile = process.env.HANDRAIL_AWS_PROFILE_A?.trim() || "handrail-acct-a";
  let accountBProfile = process.env.HANDRAIL_AWS_PROFILE_B?.trim() || "handrail-acct-b";
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/aws/check-two-account-preflight.mjs [--account-a-profile=handrail-acct-a] [--account-b-profile=handrail-acct-b]"
      );
      process.exit(0);
    } else if (arg.startsWith("--account-a-profile=")) {
      accountAProfile = arg.slice("--account-a-profile=".length).trim();
    } else if (arg.startsWith("--account-b-profile=")) {
      accountBProfile = arg.slice("--account-b-profile=".length).trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { accountAProfile, accountBProfile };
}

function runCmd(cmd, args, envExtra = {}) {
  const res = spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
    timeout: 15_000,
  });
  return {
    ok: res.status === 0 && !res.error,
    status: res.status,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    error: res.error ? res.error.message : null,
  };
}

function checkIdentity(profile) {
  const res = runCmd("aws", ["sts", "get-caller-identity", "--profile", profile, "--output", "json"]);
  if (!res.ok) {
    return {
      ok: false,
      profile,
      account: null,
      arn: null,
      reason: res.stderr || res.error || `AWS profile '${profile}' is not configured or expired`,
    };
  }
  try {
    const parsed = JSON.parse(res.stdout);
    const account = typeof parsed.Account === "string" ? parsed.Account : null;
    const arn = typeof parsed.Arn === "string" ? parsed.Arn : null;
    return {
      ok: Boolean(account && /^\d{12}$/.test(account)),
      profile,
      account,
      arn,
      reason: null,
    };
  } catch (err) {
    return {
      ok: false,
      profile,
      account: null,
      arn: null,
      reason: `Failed to parse STS response: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function main() {
  const { accountAProfile, accountBProfile } = parseArgs(process.argv.slice(2));

  const tools = {
    node: runCmd("node", ["--version"]),
    aws: runCmd("aws", ["--version"]),
    terraform: runCmd("terraform", ["version"]),
    docker: runCmd("docker", ["--version"]),
    openssl: runCmd("openssl", ["version"]),
  };

  const requiredFiles = [
    "infra/aws/environments/account-a-pilot/main.tf",
    "infra/aws/environments/account-a-pilot/terraform.tfvars.example",
    "infra/aws/environments/account-b-evidence/main.tf",
    "infra/aws/environments/account-b-evidence/terraform.tfvars.example",
    "infra/aws/modules/observability/main.tf",
    "scripts/aws/bootstrap-state-and-ecr.sh",
    "scripts/aws/build-and-push-images.sh",
    "scripts/aws/seed-secrets-manager.sh",
    "scripts/d5/qualify-aws-evidence.mjs",
    "docs/deployment/AWS-STAGING-BOOTSTRAP-AND-D5-RUNBOOK.md",
  ];
  const missingFiles = requiredFiles.filter((rel) => !existsSync(resolve(repoRoot, rel)));

  const d5DryRun = runCmd("node", ["scripts/d5/qualify-aws-evidence.mjs", "--dry-run"]);
  const d5UnitTests = runCmd("node", ["--test", "scripts/d5/proofs.test.mjs"]);

  const acctA = tools.aws.ok
    ? checkIdentity(accountAProfile)
    : { ok: false, profile: accountAProfile, account: null, arn: null, reason: "aws CLI unavailable" };
  const acctB = tools.aws.ok
    ? checkIdentity(accountBProfile)
    : { ok: false, profile: accountBProfile, account: null, arn: null, reason: "aws CLI unavailable" };

  const distinctTwoAccounts = Boolean(acctA.ok && acctB.ok && acctA.account && acctB.account && acctA.account !== acctB.account);

  const blockers = [];
  for (const [name, check] of Object.entries(tools)) {
    if (!check.ok) blockers.push(`Missing or non-executable CLI tool: ${name}`);
  }
  if (missingFiles.length > 0) {
    blockers.push(`Missing Phase B kit files: ${missingFiles.join(", ")}`);
  }
  if (!d5DryRun.ok) blockers.push("scripts/d5/qualify-aws-evidence.mjs --dry-run failed");
  if (!d5UnitTests.ok) blockers.push("scripts/d5/proofs.test.mjs failed");
  if (!acctA.ok) blockers.push(`Account A AWS profile '${accountAProfile}' unavailable: ${acctA.reason}`);
  if (!acctB.ok) blockers.push(`Account B AWS profile '${accountBProfile}' unavailable: ${acctB.reason}`);
  if (acctA.ok && acctB.ok && acctA.account === acctB.account) {
    blockers.push(
      `Account separation violation: profiles '${accountAProfile}' and '${accountBProfile}' resolved to the same AWS account (${acctA.account}); Gate D5 requires two distinct AWS accounts.`
    );
  }

  const readyForApply = blockers.length === 0;
  const report = {
    gate: "PHASE_B_TWO_ACCOUNT_AWS_PREFLIGHT",
    executed_at: new Date().toISOString(),
    release_verdict: "NOT_QUALIFIED",
    preflight_status: readyForApply ? "READY_FOR_TERRAFORM_APPLY" : "BLOCKED_PREREQUISITES",
    g7_customer_writes_enabled: false,
    toolchain: Object.fromEntries(
      Object.entries(tools).map(([k, v]) => [
        k,
        { ok: v.ok, version: v.ok ? v.stdout.split(/\r?\n/)[0] : null },
      ])
    ),
    kit_files_complete: missingFiles.length === 0,
    d5_dry_run_ok: d5DryRun.ok,
    d5_proof_unit_tests_ok: d5UnitTests.ok,
    two_account_separation: {
      distinct_accounts_verified: distinctTwoAccounts,
      account_a: { profile: acctA.profile, ok: acctA.ok, account_id: acctA.account, arn: acctA.arn },
      account_b: { profile: acctB.profile, ok: acctB.ok, account_id: acctB.account, arn: acctB.arn },
    },
    blockers,
  };

  console.log(JSON.stringify(report, null, 2));
  process.exitCode = readyForApply ? 0 : 2;
}

main();
