import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Bot, Check, Copy, Lock, RefreshCw, ShieldAlert } from "lucide-react";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type DelegationInfo,
  type EnvironmentInfo,
  type SessionInfo,
} from "../api";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { CopyExample } from "../components/CopyExample";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { canManageSecurity } from "../lib/rbac";
import { buildCurlQuickstart, buildPythonQuickstart, buildTypeScriptQuickstart } from "../lib/sdkSnippets";

export function AgentsPage({ session }: { session: SessionInfo | null }) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");

  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [delegations, setDelegations] = useState<DelegationInfo[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [clientId, setClientId] = useState("");
  const [envId, setEnvId] = useState("");
  const [ttlDays, setTtlDays] = useState(30);
  const [sdkTab, setSdkTab] = useState<"typescript" | "python" | "curl">("typescript");
  const [tokenCopied, setTokenCopied] = useState(false);

  const [issuedToken, setIssuedToken] = useState<{
    token: string;
    clientId: string;
    envName: string;
    expiresAt: string;
    scopes: string[];
  } | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [revokeDelId, setRevokeDelId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [agRes, envRes, delRes] = await Promise.all([
        consoleApi.listAgents(),
        consoleApi.listEnvironments(),
        consoleApi.listDelegations().catch(() => ({ delegations: [] as DelegationInfo[] })),
      ]);
      const environments = Array.isArray(envRes?.environments) ? envRes.environments : [];
      setAgents(Array.isArray(agRes?.agents) ? agRes.agents : []);
      setEnvs(environments);
      setDelegations(Array.isArray(delRes?.delegations) ? delRes.delegations : []);
      setEnvId((prev) =>
        prev && environments.some((e) => e.id === prev)
          ? prev
          : environments.find((item) => item.id === requestedEnv)?.id ?? environments[0]?.id ?? ""
      );
      setErr(null);
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Failed to load agent identities");
    } finally {
      setLoading(false);
    }
  }, [session, requestedEnv]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envId) return;
    setSubmitting(true);
    setErr(null);
    setMsg(null);
    setIssuedToken(null);
    setTokenCopied(false);
    try {
      const selectedEnv = envs.find((x) => x.id === envId);
      const scopes = selectedEnv?.write_enabled ? ["propose", "read", "apply"] : ["propose", "read"];
      const res = await consoleApi.registerAgent(clientId.trim(), envId, scopes, ttlDays);
      setClientId("");
      setIssuedToken({
        token: res.token,
        clientId: res.agent.client_id,
        envName: res.agent.environment_name ?? selectedEnv?.name ?? "pilot-shadow",
        expiresAt: res.agent.expires_at,
        scopes: res.agent.scopes,
      });
      setMsg(`Registered agent '${res.agent.client_id}' scoped to ${res.agent.scopes.join(", ")}.`);
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Agent registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyToken = async () => {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken.token);
      setTokenCopied(true);
      window.setTimeout(() => setTokenCopied(false), 2500);
    } catch {
      setTokenCopied(false);
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Agents &amp; SDK Integration</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);
  const selectedEnv = envs.find((e) => e.id === envId) ?? envs[0];
  const origin =
    typeof window !== "undefined" && window.location.origin ? window.location.origin : "https://handrail.example";
  const quickstartCtx = {
    baseUrl: origin,
    environmentName: selectedEnv?.name ?? "pilot-shadow",
    mode: "shadow" as const,
  };
  const tsSnippet = buildTypeScriptQuickstart(quickstartCtx);
  const pySnippet = buildPythonQuickstart(quickstartCtx);
  const curlSnippet = buildCurlQuickstart(quickstartCtx);

  const now = Date.now();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <Bot className="w-5 h-5 text-[#0b5cad]" />
            Agents &amp; SDK Integration
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
            Register a distinct least-privilege identity per agent and environment. Agents can propose and inspect
            scoped actions; they can never approve proposals, modify policies, or access target database credentials.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {loading && (
        <p role="status" className="text-xs text-slate-500">
          Loading agent identities...
        </p>
      )}
      {msg && (
        <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
          {msg}
        </div>
      )}
      {err && (
        <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 flex items-center justify-between gap-2">
          <span>{err}</span>
          <button
            type="button"
            className="underline font-medium"
            onClick={() => {
              setErr(null);
              void load();
            }}
          >
            Retry
          </button>
        </div>
      )}

      {/* Register Scoped Agent Identity */}
      {isAdmin ? (
        envs.length > 0 ? (
          <form
            onSubmit={(e) => void handleRegister(e)}
            className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3"
          >
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Register scoped agent identity</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Avoid sharing one token across multiple agents or environments. Rotate by registering a new credential
                and revoking the old one.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label htmlFor="agent-client-id" className="block text-slate-700 font-medium mb-1">
                  Agent client name
                </label>
                <input
                  id="agent-client-id"
                  type="text"
                  required
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="agent-support-triage"
                  className="w-full rounded border border-slate-300 px-3 py-1.5 font-mono"
                />
              </div>
              <div>
                <label htmlFor="agent-env-select" className="block text-slate-700 font-medium mb-1">
                  Target environment
                </label>
                <select
                  id="agent-env-select"
                  aria-label="Target environment"
                  value={envId}
                  onChange={(e) => setEnvId(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
                >
                  {envs.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="agent-ttl-select" className="block text-slate-700 font-medium mb-1">
                  Token expiry
                </label>
                <select
                  id="agent-ttl-select"
                  value={ttlDays}
                  onChange={(e) => setTtlDays(Number(e.target.value))}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
                >
                  <option value={7}>7 days</option>
                  <option value={30}>30 days</option>
                  <option value={90}>90 days</option>
                </select>
              </div>
            </div>

            {selectedEnv && (
              <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-slate-700">
                  <Lock className="w-3.5 h-3.5 text-[#0b5cad] shrink-0" />
                  <span>
                    Effective scopes for <code>{selectedEnv.name}</code>:{" "}
                    <strong className="font-mono">
                      {selectedEnv.write_enabled ? "propose, read, apply" : "propose, read"}
                    </strong>
                    {!selectedEnv.write_enabled
                      ? " — server clamps shadow-only agents (apply/write scopes are rejected server-side)."
                      : " — human approval with fresh MFA is still required before execution."}
                  </span>
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded bg-[#0b5cad] px-3.5 py-1.5 font-medium text-white hover:bg-sky-800 disabled:opacity-50"
                >
                  {submitting ? "Registering..." : "Register agent"}
                </button>
              </div>
            )}

            {issuedToken && (
              <div
                aria-label="One-time agent bearer token"
                className="rounded-md border border-emerald-300 bg-emerald-50 p-3.5 space-y-2 text-xs text-emerald-950"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold">
                    Bearer token for <code>{issuedToken.clientId}</code> (shown once — stored hashed):
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyToken()}
                      className="inline-flex items-center gap-1 rounded border border-emerald-400 bg-white px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-50"
                    >
                      {tokenCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {tokenCopied ? "Copied token" : "Copy token"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIssuedToken(null)}
                      className="rounded border border-emerald-400 bg-white px-2.5 py-1 text-xs font-medium text-emerald-900 hover:bg-emerald-50"
                    >
                      Hide token
                    </button>
                  </div>
                </div>
                <p>
                  Environment: <code>{issuedToken.envName}</code> · Scopes:{" "}
                  <code>{issuedToken.scopes.join(", ")}</code> · Expires{" "}
                  <span className="font-mono">{issuedToken.expiresAt}</span>.
                </p>
                <p>
                  Save this value as <code>HANDRAIL_TOKEN</code> in your agent&apos;s secret manager. Handrail never
                  stores or displays it again, and it is never persisted in browser storage.
                </p>
                <code className="block break-all rounded bg-slate-900 p-2.5 text-[11px] text-slate-100">
                  {issuedToken.token}
                </code>
              </div>
            )}
          </form>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs text-slate-600">
            Create a shadow-only environment in{" "}
            <Link to="/systems" className="text-[#0b5cad] underline font-medium">
              Systems
            </Link>{" "}
            before registering an agent.
          </div>
        )
      ) : (
        <div className="rounded-md border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
          Read-only view: registering or revoking agent tokens requires <code>security_admin</code> or{" "}
          <code>org_owner</code>.
        </div>
      )}

      {/* Developer Quickstart — Canonical TypeScript, Python & HTTP Examples */}
      {selectedEnv && (
        <section
          aria-label="Send your first shadow proposal"
          className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Send your first shadow proposal ({selectedEnv.name})
              </h2>
              <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
                Connect your existing agent via the canonical action <code>customer.set_support_tier@1</code>. Store the
                bearer token in <code>HANDRAIL_TOKEN</code> and set <code>HANDRAIL_CUSTOMER_ID</code> to an approved
                test record. Re-sending with the same <code>Idempotency-Key</code> returns the same proposal ID; changing
                arguments with the same key returns <code>409 IDEMPOTENCY_CONFLICT</code>.
              </p>
            </div>

            <div
              role="tablist"
              aria-label="SDK quickstart language"
              className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sdkTab === "typescript"}
                onClick={() => setSdkTab("typescript")}
                className={`rounded px-3 py-1 text-xs font-medium ${
                  sdkTab === "typescript" ? "bg-white text-[#0b5cad] shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                TypeScript SDK
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sdkTab === "python"}
                onClick={() => setSdkTab("python")}
                className={`rounded px-3 py-1 text-xs font-medium ${
                  sdkTab === "python" ? "bg-white text-[#0b5cad] shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Python SDK
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sdkTab === "curl"}
                onClick={() => setSdkTab("curl")}
                className={`rounded px-3 py-1 text-xs font-medium ${
                  sdkTab === "curl" ? "bg-white text-[#0b5cad] shadow-sm" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                HTTP (curl)
              </button>
            </div>
          </div>

          {sdkTab === "typescript" && (
            <div className="space-y-2">
              <div className="text-xs text-slate-600">
                Package: <code>@handrail/sdk</code> (workspace package <code>packages/sdk</code>). Uses{" "}
                <code>HandrailClient</code>, <code>listAllowedActions</code>, <code>proposeChange</code>, and{" "}
                <code>getChangeStatus</code>.
              </div>
              <CopyExample label="TypeScript example" value={tsSnippet} />
            </div>
          )}

          {sdkTab === "python" && (
            <div className="space-y-2">
              <div className="text-xs text-slate-600">
                Install: <code>python -m pip install ./packages/sdk-python</code> (<code>handrail-sdk</code> v0.1.0,
                Python 3.11+). Uses <code>HandrailClient</code> and Pydantic <code>CreateProposalRequest</code>.
              </div>
              <CopyExample label="Python example" value={pySnippet} />
            </div>
          )}

          {sdkTab === "curl" && (
            <div className="space-y-2">
              <div className="text-xs text-slate-600">
                Raw HTTPS request against canonical OpenAPI v1 endpoint <code>POST /v1/change-proposals</code>. Never
                paste live tokens directly into shell history.
              </div>
              <CopyExample label="HTTP curl example" value={curlSnippet} />
            </div>
          )}

          <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
            <span>
              After running your agent, open{" "}
              <Link to="/actions" className="text-[#0b5cad] font-medium underline">
                Actions
              </Link>{" "}
              or{" "}
              <Link to="/" className="text-[#0b5cad] font-medium underline">
                Overview
              </Link>{" "}
              to inspect the policy decision, redacted diff, and evidence bundle.
            </span>
          </div>
        </section>
      )}

      {/* Registered Agents Table */}
      <section className="rounded-lg border border-[#dce3ec] bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Registered Agent Identities ({agents.length})</h2>
          <span className="text-xs text-slate-500">Token secrets are hashed at rest and never returned again.</span>
        </div>

        {!loading && agents.length === 0 ? (
          <div className="p-5 text-xs text-slate-600">
            No registered agents yet.{" "}
            {isAdmin
              ? "Use the registration form above to create a scoped identity for your first agent."
              : "Ask an organization owner or security administrator to register an agent."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-3">Client ID</th>
                  <th className="p-3">Environment</th>
                  <th className="p-3">Key ID</th>
                  <th className="p-3">Scopes</th>
                  <th className="p-3">Expires</th>
                  <th className="p-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {agents.map((ag) => {
                  const env = envs.find((e) => e.id === ag.environment_id);
                  const expired = !ag.revoked_at && Date.parse(ag.expires_at) <= now;
                  return (
                    <tr key={ag.id}>
                      <td className="p-3 font-mono font-medium text-slate-900">{ag.client_id}</td>
                      <td className="p-3 font-mono text-slate-600">
                        {ag.environment_name ?? env?.name ?? ag.environment_id.slice(0, 8)}
                      </td>
                      <td className="p-3 font-mono text-slate-600">{ag.key_id}</td>
                      <td className="p-3 font-mono">{ag.scopes.join(", ")}</td>
                      <td className="p-3 tabular-nums">{ag.expires_at}</td>
                      <td className="p-3">
                        {ag.revoked_at ? (
                          <span className="rounded bg-rose-100 px-2 py-0.5 text-rose-800 font-medium">Revoked</span>
                        ) : expired ? (
                          <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-900 font-medium">Expired</span>
                        ) : isAdmin ? (
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-800 font-medium">
                              Active
                            </span>
                            <button
                              type="button"
                              onClick={() => setRevokeId(ag.id)}
                              className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                            >
                              Revoke
                            </button>
                          </div>
                        ) : (
                          <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-800 font-medium">
                            Active
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Sub-Agent Delegations */}
      {delegations.length > 0 && (
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-2.5">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-[#0b5cad]" />
            Attenuated Sub-Agent Delegations ({delegations.length})
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Delegate</th>
                  <th className="py-2 pr-3">Depth</th>
                  <th className="py-2 pr-3">Scopes</th>
                  <th className="py-2 pr-3">Call budget</th>
                  <th className="py-2 pr-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {delegations.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3 font-mono">{d.delegate_name}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {d.depth} / {d.max_depth}
                    </td>
                    <td className="py-2 pr-3 font-mono">{d.scopes.join(", ")}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {d.used_calls} / {d.max_calls}
                    </td>
                    <td className="py-2 pr-3">
                      {d.revoked_at ? (
                        <span className="text-rose-700 font-medium">Revoked</span>
                      ) : isAdmin ? (
                        <button
                          type="button"
                          onClick={() => setRevokeDelId(d.id)}
                          className="rounded border border-rose-300 px-2 py-0.5 text-rose-700 hover:bg-rose-50"
                        >
                          Cascade revoke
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

      <ConfirmationDialog
        open={revokeId !== null}
        title="Revoke Agent Token"
        description="Immediately rejects all future requests using this agent bearer token and cascades revocation to any child delegations."
        confirmLabel="Revoke Immediately"
        requireReason={false}
        danger
        busy={busy}
        error={err}
        onCancel={() => setRevokeId(null)}
        onConfirm={async () => {
          if (!revokeId) return;
          setBusy(true);
          try {
            await consoleApi.revokeAgent(revokeId);
            setRevokeId(null);
            setMsg("Agent token revoked.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Revoke failed");
          } finally {
            setBusy(false);
          }
        }}
      />

      <ConfirmationDialog
        open={revokeDelId !== null}
        title="Cascade Revoke Sub-Agent Delegation"
        description="Immediately revokes this delegated token and all descendant delegations."
        confirmLabel="Cascade Revoke"
        requireReason={false}
        danger
        busy={busy}
        error={err}
        onCancel={() => setRevokeDelId(null)}
        onConfirm={async () => {
          if (!revokeDelId) return;
          setBusy(true);
          try {
            await consoleApi.revokeDelegation(revokeDelId);
            setRevokeDelId(null);
            setMsg("Delegation and descendants revoked.");
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Delegation revocation failed");
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
