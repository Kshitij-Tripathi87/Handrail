import { useSearchParams } from "react-router-dom";
import React, { useCallback, useEffect, useState } from "react";
import {
  consoleApi,
  ConsoleApiError,
  type AgentInfo,
  type DelegationInfo,
  type EnvironmentInfo,
  type SessionInfo,
} from "../api";
import { CopyExample } from "../components/CopyExample";
import { ConfirmationDialog } from "../components/ConfirmationDialog";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import { canManageSecurity } from "../lib/rbac";

export function AgentsPage({ session }: { session: SessionInfo | null }) {
  const [query] = useSearchParams();
  const requestedEnv = query.get("environment");
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [delegations, setDelegations] = useState<DelegationInfo[]>([]);
  const [envs, setEnvs] = useState<EnvironmentInfo[]>([]);
  const [clientId, setClientId] = useState("");
  const [envId, setEnvId] = useState("");
  const [issuedToken, setIssuedToken] = useState<{ token: string; clientId: string; expiresAt: string; scopes: string[] } | null>(null);
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const [agRes, envRes, delRes] = await Promise.all([
        consoleApi.listAgents(),
        consoleApi.listEnvironments(),
        consoleApi.listDelegations(),
      ]);
      setAgents(agRes.agents);
      setEnvs(envRes.environments);
      setDelegations(delRes.delegations);
      setEnvId((prev) =>
        prev && envRes.environments.some((e) => e.id === prev) ? prev : envRes.environments.find((item) => item.id === requestedEnv)?.id ?? envRes.environments[0]?.id ?? ""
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

  const handleRevokeDelegation = async (delId: string) => {
    setErr(null);
    try {
      await consoleApi.revokeDelegation(delId);
      await load();
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Delegation revocation failed");
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envId) return;
    setErr(null);
    setIssuedToken(null);
    try {
      const selectedEnv = envs.find((x) => x.id === envId);
      const scopes = selectedEnv?.write_enabled ? ["propose", "read", "apply"] : ["propose", "read"];
      const res = await consoleApi.registerAgent(clientId.trim(), envId, scopes);
      setClientId("");
      setIssuedToken({
        token: res.token,
        clientId: res.agent.client_id,
        expiresAt: res.agent.expires_at, scopes: res.agent.scopes,
      });
      await load();
    } catch (ex: unknown) {
      setErr(ex instanceof ConsoleApiError ? `[${ex.code}] ${ex.message}` : "Agent registration failed");
    }
  };

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Agent Identities</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const isAdmin = canManageSecurity(session);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Agent Identities &amp; Token Scopes</h1>
        <p className="text-xs text-slate-600 mt-0.5">
          Each external agent receives a dedicated least-privilege bearer token. Agents never receive target database
          credentials.
        </p>
      </div>

      {loading && <p role="status">Loading agent identities?</p>}
      {err && <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err} <button type="button" className="underline" onClick={() => { setErr(null); void load(); }}>Refresh</button></div>}

      {!loading && !err && agents.length === 0 && <p className="text-sm">No registered agents. {isAdmin ? "Select an environment to register your first agent." : "Ask an organization owner or security administrator to register one."}</p>}
      {isAdmin && envs.length > 0 && (
        <form
          onSubmit={(e) => void handleRegister(e)}
          className="rounded-lg border border-slate-200 bg-white p-4 space-y-3"
        >
          <div className="text-sm font-semibold text-slate-900">Register scoped agent identity</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <input
              type="text"
              required
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="agent-support-triage"
              className="rounded border border-slate-300 px-3 py-1.5 font-mono"
            />
            <select
              aria-label="Target environment"
              value={envId}
              onChange={(e) => setEnvId(e.target.value)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5"
            >
              {envs.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name} ({env.write_enabled ? "write-enabled" : "shadow-only"})
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="rounded bg-sky-700 px-3.5 py-1.5 font-medium text-white hover:bg-sky-800"
            >
              Register agent
            </button>
          </div>
          {issuedToken && (
            <div className="rounded border border-emerald-200 bg-emerald-50 p-3 space-y-2 text-xs text-emerald-950">
              <div className="font-semibold">
                Bearer token for <code>{issuedToken.clientId}</code> (shown once — stored hashed):
              </div>
              <p>Scopes: {issuedToken.scopes.join(", ")}. Expires {issuedToken.expiresAt}.</p>
              <p>Save this value as HANDRAIL_TOKEN in your agent?s secret store.</p>
              <code className="block break-all">{issuedToken.token}</code>
              <button type="button" onClick={() => setIssuedToken(null)} className="underline">Hide token</button>
            </div>
          )}
        </form>
      )}

      {isAdmin && envs.some((env) => env.id === envId && !env.write_enabled) && <section className="space-y-3 rounded-lg border bg-white p-4">
        <h2 className="font-semibold">Send your first shadow proposal</h2>
        <p className="text-sm">Run either example with the Handrail SDK installed. Set HANDRAIL_TOKEN in your process environment and HANDRAIL_CUSTOMER_ID to an approved test record. Repeat the same request to retrieve the same proposal.</p>
        <CopyExample label="TypeScript example" value={`import { HandrailClient } from "@handrail/sdk";
const token = process.env.HANDRAIL_TOKEN;
const customer = process.env.HANDRAIL_CUSTOMER_ID;
if (!token || !customer) throw new Error("Set HANDRAIL_TOKEN and HANDRAIL_CUSTOMER_ID");
const client = new HandrailClient({baseUrl: ${JSON.stringify(window.location.origin)}, token});
const result = await client.proposeChange({
  action_name: "customer.set_support_tier", environment: ${JSON.stringify(envs.find((env) => env.id === envId)?.name)},
  parameters: {customer_id: customer, support_tier: "priority"},
  reason: "First shadow preview", mode: "shadow"
}, {idempotencyKey: "first-shadow-" + customer});
console.log(result.proposal_id);`} />
        <CopyExample label="Python example" value={`import os
from handrail import CreateProposalRequest, HandrailClient

customer = os.environ["HANDRAIL_CUSTOMER_ID"]
with HandrailClient(${JSON.stringify(window.location.origin)}, os.environ["HANDRAIL_TOKEN"]) as client:
    request = CreateProposalRequest(
        action_name="customer.set_support_tier", environment=${JSON.stringify(envs.find((env) => env.id === envId)?.name)},
        parameters={"customer_id": customer, "support_tier": "priority"},
        reason="First shadow preview", mode="shadow")
    print(client.propose_change(request, idempotency_key="first-shadow-" + customer).proposal_id)`} />
      </section>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
            <tr>
              <th className="p-3">Client ID</th>
              <th className="p-3">Key ID</th>
              <th className="p-3">Scopes</th>
              <th className="p-3">Expires</th>
              <th className="p-3">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {agents.map((ag) => (
              <tr key={ag.id}>
                <td className="p-3 font-mono">{ag.client_id}</td>
                <td className="p-3 font-mono">{ag.key_id}</td>
                <td className="p-3 font-mono">{ag.scopes.join(", ")}</td>
                <td className="p-3 tabular-nums">{ag.expires_at}</td>
                <td className="p-3">
                  {ag.revoked_at ? (
                    <span className="text-rose-700 font-medium">Revoked</span>
                  ) : isAdmin ? (
                    <button
                      type="button"
                      onClick={() => setRevokeId(ag.id)}
                      className="rounded border border-rose-300 px-2 py-1 text-rose-700 hover:bg-rose-50"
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

      {delegations.length > 0 && (
        <section className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
          <h2 className="text-sm font-semibold text-slate-900">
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
                          onClick={() => void handleRevokeDelegation(d.id)}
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
        description="Immediately rejects all future requests using this agent bearer token."
        confirmLabel="Revoke Immediately"
        requireReason={false}
        danger
        onCancel={() => setRevokeId(null)}
        onConfirm={async () => {
          if (!revokeId) return;
          try {
            await consoleApi.revokeAgent(revokeId);
            setRevokeId(null);
            await load();
          } catch (e: unknown) {
            setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Revoke failed");
          }
        }}
      />
    </div>
  );
}
