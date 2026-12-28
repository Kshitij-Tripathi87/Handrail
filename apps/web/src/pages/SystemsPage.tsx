import { useSearchParams } from "react-router-dom";
import React, { useCallback, useEffect, useState } from "react";
import { PlusCircle, Radio } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type DeadLetterTaskInfo,
  type EdgeCredentialInfo,
  type EnvironmentInfo,
  type SessionInfo,
} from "../api";
import { edgeStatus } from "../lib/edgeStatus";
import { CopyExample } from "../components/CopyExample";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { canManageSecurity } from "../lib/rbac";

export function SystemsPage({ session }: { session: SessionInfo | null }) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [edgeCreds, setEdgeCreds] = useState<EdgeCredentialInfo[]>([]);
  const [deadLetters, setDeadLetters] = useState<DeadLetterTaskInfo[]>([]);
  const [ksTarget, setKsTarget] = useState<{ env: EnvironmentInfo; nextState: boolean } | null>(null);
  const [replayTarget, setReplayTarget] = useState<DeadLetterTaskInfo | null>(null);
  const [newEnvName, setNewEnvName] = useState("");
  const [enrollEnvId, setEnrollEnvId] = useState("");
  const [credentialDays, setCredentialDays] = useState(1);
  const [enrollEdgeName, setEnrollEdgeName] = useState("");
  const [enrolledSecret, setEnrolledSecret] = useState<{
    edgeName: string;
    expiresAt: string;
    token: string;
    envVars: Record<string, string>;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [envRes, edgeRes, dlqRes] = await Promise.all([
        consoleApi.listEnvironments(),
        consoleApi.listEdges(),
        consoleApi.listDeadLetterOutbox(),
      ]);
      setEnvs(envRes.environments);
      setEdgeCreds(edgeRes.credentials);
      setDeadLetters(dlqRes.tasks);
      setEnrollEnvId((prev) =>
        prev && envRes.environments.some((e) => e.id === prev) ? prev : envRes.environments.find((item) => item.id === requestedEnv)?.id ?? envRes.environments[0]?.id ?? ""
      );
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load systems");
    } finally {
      setLoading(false);
    }
  }, [session, requestedEnv]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateEnv = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.createEnvironment(newEnvName.trim(), false);
      setNewEnvName("");
      setMsg(
        `Created shadow-only environment '${res.environment.name}' with signed policy v${res.initial_policy_version}.`
      );
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to create environment");
    }
  };

  const handleEnrollEdge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollEnvId) return;
    setErr(null);
    setMsg(null);
    setEnrolledSecret(null);
    try {
      const targetEnv = envs.find((x) => x.id === enrollEnvId);
      const res = await consoleApi.enrollEdge(enrollEnvId, enrollEdgeName.trim(), !targetEnv?.write_enabled, credentialDays);
      setEnrollEdgeName("");
      setEnrolledSecret({
        edgeName: res.edge.edge_name,
        expiresAt: res.edge.expires_at,
        token: res.token,
        envVars: res.enrollment_env,
      });
      setMsg(`Enrolled Edge Gateway '${res.edge.edge_name}' (${res.edge.edge_id}).`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge enrollment failed");
    }
  };

  const handleRevokeEdge = async (credId: string) => {
    setErr(null);
    setMsg(null);
    try {
      const res = await consoleApi.revokeEdge(credId);
      setMsg(`Revoked Edge credential (${res.edge_id}).`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Edge revocation failed");
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Systems &amp; Edge Gateways</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Systems, Edges &amp; Kill Switch</h1>
        <p className="text-xs text-slate-600 mt-0.5">
          Database credentials and AES-256-GCM preimages stay inside the customer-side outbound-only Edge Execution
          Gateway. The Control Plane holds zero target database credentials.
        </p>
      </div>

      {!loading && !err && envs.length === 0 && <p className="text-sm">No environments configured. {isAdmin ? "Create a shadow environment to connect an Edge." : "Ask an organization administrator to create a shadow environment."}</p>}
      {msg && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{msg}</div>}
      {loading && <p role="status">Loading environments?</p>}
      {err && <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err} <button type="button" className="underline" onClick={() => { setErr(null); void load(); }}>Refresh</button></div>}

      {isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <form
            onSubmit={(e) => void handleCreateEnv(e)}
            className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5"
          >
            <label htmlFor="new-env-name" className="block text-xs font-semibold text-slate-900">
              Provision shadow-only environment
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="new-env-name"
                type="text"
                required
                value={newEnvName}
                onChange={(e) => setNewEnvName(e.target.value)}
                placeholder="e.g. prod-shadow or qa-shadow"
                className="flex-1 min-w-[160px] rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded bg-sky-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
              >
                <PlusCircle className="w-3.5 h-3.5" /> Create environment
              </button>
            </div>
          </form>

          {envs.length > 0 && (
            <form
              onSubmit={(e) => void handleEnrollEdge(e)}
              className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5"
            >
              <label htmlFor="enroll-edge-name" className="block text-xs font-semibold text-slate-900">
                Enroll outbound-only Edge Gateway
              </label>
              <div className="flex flex-wrap gap-2 text-xs">
                <input
                  id="enroll-edge-name"
                  type="text"
                  required
                  value={enrollEdgeName}
                  onChange={(e) => setEnrollEdgeName(e.target.value)}
                  placeholder="edge-aws-prod-shadow-01"
                  className="flex-1 min-w-[140px] rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                />
                <select
                  aria-label="Edge environment"
                  value={enrollEnvId}
                  onChange={(e) => setEnrollEnvId(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-1.5"
                >
                  {envs.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name}
                    </option>
                  ))}
                </select>
                <label>Credential lifetime <select value={credentialDays} onChange={(event) => setCredentialDays(Number(event.target.value))}>
                  <option value={1}>1 day</option><option value={30}>30 days</option>
                </select></label>
                <button
                  type="submit"
                  className="rounded bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-800"
                >
                  Enroll Edge
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {enrolledSecret && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-xs text-emerald-950">
          <div className="font-semibold">
            Edge credential for <code>{enrolledSecret.edgeName}</code> (shown once — save into your Edge secret file):
          </div>
          <pre className="overflow-x-auto rounded bg-slate-900 p-3 text-[11px] text-slate-100">
            {Object.entries(enrolledSecret.envVars)
              .map(([k, v]) => `${k}=${v}`)
              .join("\n") + `\nHANDRAIL_EDGE_TOKEN=${enrolledSecret.token}`}
          </pre>
          <p>Expires {enrolledSecret.expiresAt}. The Edge uses this credential on each check-in.</p>
          <p>On your Edge host, save the token alone in a protected file. From the Handrail checkout, put the following settings in pilot-edge.env and replace the three paths with your secret file locations.</p>
          <CopyExample label="Edge configuration" value={[
            ...Object.entries(enrolledSecret.envVars).map(([key, value]) => key + "=" + value),
            "HANDRAIL_CONTROL_PLANE_URL=" + window.location.origin,
            "HANDRAIL_EDGE_TOKEN_HOST_PATH=/secure/edge-token",
            "HANDRAIL_DB_URL_HOST_PATH=/secure/read-only-postgres-url",
            "HANDRAIL_DB_CA_HOST_PATH=/secure/postgres-ca.pem",
          ].join("\n")} />
          <CopyExample label="Edge startup command" value="docker compose --env-file pilot-edge.env -f deploy/compose/compose.pilot-edge.yaml up -d --build" />
          <p>Use the hosted HTTPS address and DBA-approved read-only role for a partner deployment. Open Overview and refresh setup to check for a heartbeat.</p>
          <button type="button" className="underline" onClick={() => setEnrolledSecret(null)}>Hide credential</button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {envs.map((env) => (
          <div key={env.id} className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-900 uppercase">{env.name}</div>
                <div className="text-[11px] font-mono text-slate-500">{env.id}</div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <span
                  className={`px-2 py-0.5 rounded text-xs font-medium ${
                    env.write_enabled ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900"
                  }`}
                >
                  {env.write_enabled ? "Write-Enabled" : "Shadow-Only"}
                </span>
                <span
                  className={`px-2 py-0.5 rounded text-xs font-medium ${
                    env.kill_switch_state ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  {env.kill_switch_state ? "KILL SWITCH ENGAGED" : "Stop inactive"}
                </span>
              </div>
            </div>

            {env.kill_switch_reason && <div className="text-xs text-rose-700">Reason: {env.kill_switch_reason}</div>}

            <div className="rounded border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
              <div className="font-medium text-slate-800 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-sky-700" />
                Edge Gateways ({env.edges?.length ?? 0})
              </div>
              {env.edges && env.edges.length > 0 ? (
                env.edges.map((edge) => (
                  <div key={edge.id} className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="text-slate-900">
                      {edge.edge_name} ({edgeStatus(edge, edgeCreds.find((item) => item.edge_id === edge.id))})
                    </span>
                    <span className="text-slate-500">
                      bundle v{edge.bundle_version} | hb: {edge.last_heartbeat_at ?? "never"}
                    </span>
                  </div>
                ))
              ) : (
                <div className="text-slate-500">
                  No Edge heartbeat observed yet. Enroll an Edge above or deploy{" "}
                  <code>deploy/compose/compose.pilot-edge.yaml</code>.
                </div>
              )}
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setErr(null);
                  setKsTarget({ env, nextState: !env.kill_switch_state });
                }}
                className={`rounded px-3 py-1.5 text-xs font-medium text-white ${
                  env.kill_switch_state ? "bg-emerald-700 hover:bg-emerald-800" : "bg-rose-700 hover:bg-rose-800"
                }`}
              >
                {env.kill_switch_state ? "Clear Kill Switch" : "Engage Emergency Kill Switch"}
              </button>
            )}
          </div>
        ))}
      </div>

      {edgeCreds.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
          <h2 className="text-sm font-semibold text-slate-900">Enrolled Edge Credentials ({edgeCreds.length})</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Edge</th>
                  <th className="py-2 pr-3">Key ID</th>
                  <th className="py-2 pr-3">Boundary</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 pr-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {edgeCreds.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-3 font-mono">{c.edge_name}</td>
                    <td className="py-2 pr-3 font-mono">{c.key_id}</td>
                    <td className="py-2 pr-3">{c.shadow_only ? "Shadow-only" : "Write-capable"}</td>
                    <td className="py-2 pr-3 tabular-nums">{c.expires_at}</td>
                    <td className="py-2 pr-3">
                      {c.revoked_at ? (
                        <span className="text-rose-700 font-medium">Revoked</span>
                      ) : isAdmin ? (
                        <button
                          type="button"
                          onClick={() => void handleRevokeEdge(c.id)}
                          className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                        >
                          Revoke
                        </button>
                      ) : (
                        <span className="text-emerald-700">Active</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Incident Recovery — Dead-Letter Outbox ({deadLetters.length})
          </h2>
          <span className="text-xs text-slate-500">Failed or expired Edge leases require operator review</span>
        </div>
        {deadLetters.length === 0 ? (
          <p className="text-xs text-slate-500">No dead-lettered Edge tasks. All deliveries are healthy.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Task</th>
                  <th className="py-2 pr-3">Proposal</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3">Attempts</th>
                  <th className="py-2 pr-3">Recovery</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deadLetters.map((dlq) => (
                  <tr key={dlq.id}>
                    <td className="py-2 pr-3 font-mono">{dlq.task_type}</td>
                    <td className="py-2 pr-3 font-mono">{dlq.proposal_id.slice(0, 12)}</td>
                    <td className="py-2 pr-3">{dlq.dead_letter_reason ?? dlq.last_error_code ?? "lease_expired"}</td>
                    <td className="py-2 pr-3 tabular-nums">{dlq.attempts}</td>
                    <td className="py-2 pr-3">
                      {isAdmin ? (
                        <button
                          type="button"
                          onClick={() => setReplayTarget(dlq)}
                          className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-sky-900 hover:bg-sky-100"
                        >
                          Replay task
                        </button>
                      ) : (
                        <span className="text-slate-400">Observer</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmationDialog
        open={ksTarget !== null}
        title={ksTarget?.nextState ? "Engage Environment Kill Switch" : "Clear Kill Switch"}
        description={
          ksTarget?.nextState
            ? "Immediately blocks new proposals and cancels queued PENDING_REVIEW / APPROVED items."
            : "Resumes proposal ingestion and Edge execution after verification."
        }
        confirmLabel={ksTarget?.nextState ? "Activate Kill Switch" : "Resume Environment"}
        danger={ksTarget?.nextState}
        busy={busy}
        error={err}
        onCancel={() => setKsTarget(null)}
        onConfirm={async (reason) => {
          if (!ksTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.setKillSwitch(ksTarget.env.id, ksTarget.nextState, reason);
            setKsTarget(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={replayTarget !== null}
        title="Replay Dead-Letter Outbox Task"
        description={`Idempotently requeue ${replayTarget?.task_type ?? "task"} for proposal ${replayTarget?.proposal_id ?? ""} with higher priority.`}
        confirmLabel="Replay task"
        busy={busy}
        error={err}
        onCancel={() => setReplayTarget(null)}
        onConfirm={async (reason) => {
          if (!replayTarget) return;
          setBusy(true);
          setErr(null);
          try {
            await consoleApi.replayDeadLetterOutbox(replayTarget.id, reason);
            setReplayTarget(null);
            setMsg("Requeued dead-letter task with audit record.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Replay failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
