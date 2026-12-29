#!/usr/bin/env node
import { readFileSync } from "node:fs";
import {
  verifyEvidenceBundleV2Offline,
  type OfflineBundleV2VerificationResult,
  type OfflineEvidenceBundleV2,
  type OfflineEvidenceTrustStoreV1,
  type OfflineLatestTreeHeadInput,
} from "./bundle-v2-offline.js";
import {
  verifyOfflineBundle,
  verifySignedProbeReceipt,
  type CheckpointAnchorInput,
  type EvidenceBundleInput,
  type ExportedAuditEvent,
  type KeyHistoryEntry,
} from "./verifier.js";

interface ParsedCliArgs {
  values: Record<string, string>;
  flags: Set<string>;
}

function parseArgs(argv: string[]): ParsedCliArgs {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const booleanFlags = new Set(["allow-pre-compromise-historical", "help"]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    if (booleanFlags.has(key)) {
      flags.add(key);
      continue;
    }
    if (i + 1 < argv.length) {
      values[key] = argv[i + 1];
      i += 1;
    }
  }
  return { values, flags };
}

function loadJsonFile<T>(path: string, label: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (err) {
    console.error(`Failed to read/parse ${label} file '${path}': ${(err as Error).message}`);
    process.exit(64);
  }
}

function loadBundleRaw(path: string): Record<string, unknown> {
  try {
    const raw = readFileSync(path, "utf8").trim();
    if (raw.startsWith("{")) {
      return JSON.parse(raw) as Record<string, unknown>;
    }
    const events = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ExportedAuditEvent);
    return { events };
  } catch (err) {
    console.error(`Failed to read/parse bundle file '${path}': ${(err as Error).message}`);
    process.exit(64);
  }
}

function loadLegacyKeys(path?: string): KeyHistoryEntry[] {
  if (!path) return [];
  const raw = loadJsonFile<unknown>(path, "legacy keys");
  if (Array.isArray(raw)) return raw as KeyHistoryEntry[];
  return Object.entries(raw as Record<string, string>).map(([kid, public_key_pem]) => ({
    kid,
    public_key_pem,
    status: "active",
  }));
}

function formatHumanV2(res: OfflineBundleV2VerificationResult): string {
  const lines: string[] = [
    `Handrail Offline Evidence Verifier (schema v2 — zero network, public keys only)`,
    `Overall status       : ${res.overall_status} (exit ${res.exit_code})`,
    `Proposal / Tenant    : ${res.proposal_id ?? "unknown"} / ${res.tenant_id ?? "unknown"}`,
    `Manifest SHA-256     : ${res.manifest_valid ? "VALID" : "INVALID"}`,
    `Event chain          : ${res.chain_protocol} (${res.event_count} events; v2=${res.v2_events}, legacy_v1=${res.legacy_v1_events})`,
    `Trust store          : ${res.trust_store_verified ? `VERIFIED (root=${res.trust_store_root_fingerprint?.slice(0, 16)}...)` : "NOT VERIFIED / MISSING"}`,
    `External checkpoint  : ${res.anchor_verified ? `ANCHORED (${res.anchored_events} anchored, ${res.unanchored_tail_events} unanchored tail)` : `NOT ANCHORED (${res.unanchored_tail_events} unanchored)`}`,
    `Archive claim        : ${res.archive_claim_valid ? `VALID (versionId=${res.archive_version_id}, retainUntil=${res.archive_retain_until})` : "NOT PRESENT / INVALID"}`,
    `Witness & freshness  : ${res.witness_verified ? `VERIFIED (${res.witness_trust_domain})` : "NOT VERIFIED"} / ${res.freshness_status}`,
  ];
  if (res.errors.length > 0) {
    lines.push("Errors:");
    for (const e of res.errors) lines.push(`  - ${e}`);
  }
  if (res.warnings.length > 0) {
    lines.push("Warnings:");
    for (const w of res.warnings) lines.push(`  - ${w}`);
  }
  if (res.limitations.length > 0) {
    lines.push("Limitations:");
    for (const l of res.limitations) lines.push(`  - ${l}`);
  }
  return lines.join("\n");
}

function printUsage(): void {
  console.error(
    [
      "Usage (EvidenceBundleV2 — public keys only, zero shared secrets):",
      "  handrail-verify --bundle <bundle.json> --trust-store <trust-store.json> [--root-fingerprint <sha256>] [--latest-tree-head <latest.json>] [--allow-pre-compromise-historical] [--format json|human]",
      "",
      "Exit codes (v2):",
      "  0  : Cryptographically valid and fully anchored (zero unanchored tail)",
      "  2  : Valid chain/manifest, but unanchored, archived-unwitnessed, or unanchored tail remains",
      "  3  : Missing or untrusted public-key trust store / root fingerprint mismatch",
      "  1  : Invalid manifest, corrupt chain, forensic-only bundle, invalid signature/proof, fork, or rollback",
      "  64 : CLI usage or malformed JSON input error",
      "",
      "Legacy v1/HMAC compatibility:",
      "  handrail-verify --bundle <v1-bundle.json|events.ndjson> [--keys <keys.json>] [--checkpoint <cp.json> --hmac-secret-file <secret>]",
      "  handrail-verify --probe-receipt <probe.json>",
    ].join("\n")
  );
}

function main(): void {
  const { values: args, flags } = parseArgs(process.argv.slice(2));
  if (flags.has("help")) {
    printUsage();
    process.exit(0);
  }

  if (args["probe-receipt"]) {
    const receipt = loadJsonFile<Record<string, unknown>>(args["probe-receipt"], "probe receipt");
    const res = verifySignedProbeReceipt(receipt);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (!args.bundle) {
    printUsage();
    process.exit(64);
  }

  const format = args.format ?? "json";
  if (format !== "json" && format !== "human") {
    console.error(`Unsupported --format '${format}'. Expected 'json' or 'human'.`);
    process.exit(64);
  }

  const rawBundle = loadBundleRaw(args.bundle);

  // Version 2 bundle path (ADR-015, D3 — public-key-only, zero shared HMAC secrets)
  if (rawBundle.schema_version === 2) {
    const trustStore = args["trust-store"]
      ? loadJsonFile<OfflineEvidenceTrustStoreV1>(args["trust-store"], "trust store")
      : null;
    const latestTreeHead = args["latest-tree-head"]
      ? loadJsonFile<OfflineLatestTreeHeadInput>(args["latest-tree-head"], "latest tree head")
      : null;

    const result = verifyEvidenceBundleV2Offline({
      bundle: rawBundle as unknown as OfflineEvidenceBundleV2,
      trustStore,
      expectedRootFingerprint: args["root-fingerprint"],
      latestTreeHead,
      allowPreCompromiseHistorical: flags.has("allow-pre-compromise-historical"),
    });
    console.log(format === "human" ? formatHumanV2(result) : JSON.stringify(result, null, 2));
    process.exit(result.exit_code);
  }

  // Fail closed on unknown future mandatory schema versions (> 2)
  if (typeof rawBundle.schema_version === "number" && rawBundle.schema_version !== 1) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          exit_code: 1,
          error: `Unsupported bundle schema_version '${rawBundle.schema_version}'`,
        },
        null,
        2
      )
    );
    process.exit(1);
  }

  // Legacy v1 / NDJSON compatibility path
  const keys = loadLegacyKeys(args.keys);
  const checkpoints: CheckpointAnchorInput[] | undefined = args.checkpoint
    ? (() => {
        const parsed = loadJsonFile<unknown>(args.checkpoint, "legacy checkpoint");
        return Array.isArray(parsed) ? (parsed as CheckpointAnchorInput[]) : [parsed as CheckpointAnchorInput];
      })()
    : undefined;
  const hmacSecret = args["hmac-secret-file"]
    ? readFileSync(args["hmac-secret-file"], "utf8").trim()
    : undefined;

  const result = verifyOfflineBundle({
    bundle: rawBundle as unknown as EvidenceBundleInput,
    keys,
    checkpoints,
    checkpointHmacSecret: hmacSecret,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main();
