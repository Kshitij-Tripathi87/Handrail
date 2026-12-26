#!/usr/bin/env node
import { readFileSync } from "node:fs";
import {
  verifyOfflineBundle,
  verifySignedProbeReceipt,
  type CheckpointAnchorInput,
  type EvidenceBundleInput,
  type ExportedAuditEvent,
  type KeyHistoryEntry,
} from "./verifier.js";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--") && i + 1 < argv.length) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function loadBundle(path: string): EvidenceBundleInput {
  const raw = readFileSync(path, "utf8").trim();
  if (raw.startsWith("{")) {
    return JSON.parse(raw) as EvidenceBundleInput;
  }
  const events = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExportedAuditEvent);
  return { events };
}

function loadKeys(path?: string): KeyHistoryEntry[] {
  if (!path) return [];
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (Array.isArray(raw)) return raw as KeyHistoryEntry[];
  return Object.entries(raw as Record<string, string>).map(([kid, public_key_pem]) => ({
    kid,
    public_key_pem,
    status: "active",
  }));
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args["probe-receipt"]) {
    const receipt = JSON.parse(readFileSync(args["probe-receipt"], "utf8")) as Record<string, unknown>;
    const res = verifySignedProbeReceipt(receipt);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (!args.bundle) {
    console.error(
      "Usage: handrail-verify --bundle <bundle.json|events.ndjson> [--keys <keys.json>] [--checkpoint <cp.json> --hmac-secret-file <secret>] | --probe-receipt <probe.json>"
    );
    process.exit(2);
  }

  const bundle = loadBundle(args.bundle);
  const keys = loadKeys(args.keys);
  const checkpoints: CheckpointAnchorInput[] | undefined = args.checkpoint
    ? (() => {
        const parsed = JSON.parse(readFileSync(args.checkpoint, "utf8")) as unknown;
        return Array.isArray(parsed) ? (parsed as CheckpointAnchorInput[]) : [parsed as CheckpointAnchorInput];
      })()
    : undefined;
  const hmacSecret = args["hmac-secret-file"]
    ? readFileSync(args["hmac-secret-file"], "utf8").trim()
    : undefined;

  const result = verifyOfflineBundle({
    bundle,
    keys,
    checkpoints,
    checkpointHmacSecret: hmacSecret,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main();
