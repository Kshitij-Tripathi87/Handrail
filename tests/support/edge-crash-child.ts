/**
 * Isolated child-process Edge worker for real OS process-termination recovery tests (DRR-1 / R2).
 * Invoked exclusively by tests/security/pr-r1-r2-restart-recovery.test.ts via child_process.spawn.
 * Never imported by production runtime code.
 */
import type { EdgeTaskAckRequest, EdgeTaskAssignment } from "@handrail/contracts";
import type { SignedPolicyBundle } from "@handrail/action-contracts";
import {
  createSqliteAdapter,
  openSqliteConnection,
  type FailpointPhase,
  type FaultInjector,
} from "@handrail/db-adapters";
import {
  EdgeGateway,
  EdgeLocalStore,
  type EdgeControlPlaneClient,
  type EdgeWorkCompletionPayload,
} from "@handrail/edge-gateway-core";

function envRequired(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required env var: ${name}`);
  return val;
}

async function main(): Promise<void> {
  const cpUrl = envRequired("HANDRAIL_TEST_CP_URL").replace(/\/$/, "");
  const edgeToken = envRequired("HANDRAIL_TEST_EDGE_TOKEN");
  const edgeId = envRequired("HANDRAIL_TEST_EDGE_ID");
  const tenantId = envRequired("HANDRAIL_TEST_TENANT_ID");
  const environmentId = envRequired("HANDRAIL_TEST_ENV_ID");
  const targetDbPath = envRequired("HANDRAIL_TEST_TARGET_DB");
  const localDbPath = envRequired("HANDRAIL_TEST_EDGE_LOCAL_DB");
  const preimageKeyHex = envRequired("HANDRAIL_TEST_PREIMAGE_KEY_HEX");
  const mode = process.env.HANDRAIL_TEST_MODE ?? "execute_once";
  const crashAt = (process.env.HANDRAIL_TEST_CRASH_AT ?? "none") as FailpointPhase | "none";
  const shadowOnly = process.env.HANDRAIL_TEST_SHADOW_ONLY === "1";
  const fixedNowIso = process.env.HANDRAIL_TEST_NOW_ISO;

  const targetDb = openSqliteConnection(targetDbPath);
  const adapter = createSqliteAdapter(targetDb);
  const localStore = new EdgeLocalStore(localDbPath);

  const authHeaders = {
    authorization: `Bearer ${edgeToken}`,
    "content-type": "application/json",
  };

  const client: EdgeControlPlaneClient = {
    async getKeys() {
      const res = await fetch(`${cpUrl}/edge/v1/keys`, { headers: { authorization: `Bearer ${edgeToken}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status} on keys: ${await res.text()}`);
      return (await res.json()) as Record<string, string>;
    },
    async fetchCurrentBundle() {
      const res = await fetch(`${cpUrl}/edge/v1/policy-bundles/current`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ tenant_id: tenantId, environment_id: environmentId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on bundle: ${await res.text()}`);
      return (await res.json()) as SignedPolicyBundle;
    },
    async heartbeat(payload) {
      const res = await fetch(`${cpUrl}/edge/v1/heartbeat`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on heartbeat: ${await res.text()}`);
      return (await res.json()) as {
        kill_switch_active: boolean;
        latest_bundle_version: number;
        revoked_agent_ids: string[];
        server_time: string;
      };
    },
    async claimWork(req) {
      const res = await fetch(`${cpUrl}/edge/v1/work/claim`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(req),
      });
      if (res.status === 204) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} on claim: ${await res.text()}`);
      return (await res.json()) as EdgeTaskAssignment;
    },
    async ackTask(leaseId: string, body: EdgeTaskAckRequest) {
      const res = await fetch(`${cpUrl}/edge/v1/tasks/${encodeURIComponent(leaseId)}/ack`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} on ack: ${await res.text()}`);
      return (await res.json()) as { lease_expires_at?: string };
    },
    async completeWork(payload: EdgeWorkCompletionPayload) {
      const res = await fetch(`${cpUrl}/edge/v1/work/complete`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`HTTP ${res.status} on complete: ${body}`);
      }
    },
  };

  const faultInjector: FaultInjector | undefined =
    crashAt !== "none"
      ? {
          check(phase: FailpointPhase) {
            if (phase === crashAt) {
              // Simulate abrupt OS crash (SIGKILL / power loss) with zero cleanup hooks
              process.stderr.write(`SIMULATED_CRASH_AT=${phase}\n`);
              process.exit(137);
            }
          },
        }
      : undefined;

  const gateway = new EdgeGateway({
    config: {
      edgeId,
      tenantId,
      environmentId,
      environmentName: "staging",
      shadowOnly,
      policyBundleMaxAgeSeconds: 300,
      preimageKeyId: "edge-k1",
      preimageKeysById: { "edge-k1": Buffer.from(preimageKeyHex, "hex") },
    },
    client,
    adapters: { crm_primary: adapter },
    localStore,
    ...(fixedNowIso ? { now: () => new Date(fixedNowIso) } : {}),
    faultInjector,
  });

  await gateway.refreshBundle();

  if (mode === "recover_only") {
    const recovery = await gateway.recoverOnStartup();
    const metrics = gateway.getLocalRecoveryMetrics();
    const journals = localStore.listAllJournals().map((j) => ({
      lease_id: j.lease_id,
      proposal_id: j.proposal_id,
      task_type: j.task_type,
      stage: j.stage,
      effect_state: j.effect_state,
      receipt_id: j.receipt_id,
    }));
    localStore.close();
    targetDb.close();
    process.stdout.write(JSON.stringify({ mode, recovery, metrics, journals }) + "\n");
    return;
  }

  const assignment = await gateway.claimNextWork({ leaseTtlMs: 15_000, waitMs: 0 });
  if (!assignment) {
    localStore.close();
    targetDb.close();
    process.stdout.write(JSON.stringify({ mode, claimed: false }) + "\n");
    return;
  }

  const completion = await gateway.executeAssignment(assignment);
  const metrics = gateway.getLocalRecoveryMetrics();
  localStore.close();
  targetDb.close();
  process.stdout.write(JSON.stringify({ mode, claimed: true, completion, metrics }) + "\n");
}

main().catch((err) => {
  process.stderr.write(`EDGE_CHILD_ERROR=${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
