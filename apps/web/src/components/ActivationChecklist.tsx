import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { edgeStatus } from "../lib/edgeStatus";
import { consoleApi } from "../api";

async function loadSetup() {
  const [environments, agents, edges, proposals] = await Promise.all([
    consoleApi.listEnvironments(), consoleApi.listAgents(), consoleApi.listEdges(), consoleApi.listProposals(),
  ]);
  return { environments: environments.environments, agents: agents.agents, edges, proposals: proposals.proposals };
}

export function ActivationChecklist() {
  const [data, setData] = useState<Awaited<ReturnType<typeof loadSetup>>>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState("");
  useEffect(() => {
    let current = true;
    setData(undefined);
    setError("");
    loadSetup().then((result) => {
      if (current) setData(result);
    }).catch((ex: unknown) => {
      if (current) setError(ex instanceof Error ? ex.message : "Setup status unavailable");
    });
    return () => { current = false; };
  }, [revision]);

  const environments = data?.environments.filter((env) => env.write_enabled === false) ?? [];
  const env = environments.find((item) => item.id === selection) ?? environments.find((item) => item.name === "pilot-shadow") ?? environments[0];
  const credentials = data?.edges.credentials.filter((item) => item.environment_id === env?.id) ?? [];
  const valid = credentials.filter((item) => !item.revoked_at && Date.parse(item.expires_at) > Date.now());
  const heartbeat = data?.edges.gateways.filter((item) => item.environment_id === env?.id &&
    valid.some((credential) => credential.edge_id === item.id) && item.last_heartbeat_at)
    .sort((a, b) => String(b.last_heartbeat_at).localeCompare(String(a.last_heartbeat_at)))[0];
  const connection = edgeStatus(heartbeat, valid[0]);
  const agent = data?.agents.find((item) => item.environment_id === env?.id && !item.revoked_at &&
    Date.parse(item.expires_at) > Date.now() && item.scopes.includes("propose"));
  const proposal = data?.proposals.find((item) => item.environment_id === env?.id && item.mode === "shadow" && item.preview_digest);
  const query = env ? "?environment=" + encodeURIComponent(env.id) : "";
  const steps = [
    { label: "Select a shadow environment", done: !!env?.active_policy_version, to: "/systems" + query,
      detail: env ? env.name + " ? policy v" + (env.active_policy_version ?? "unavailable") : "An administrator can create a shadow environment in Systems." },
    { label: "Connect your Edge", done: connection === "Recent heartbeat", to: "/systems" + query,
      detail: heartbeat ? connection + " ? " + heartbeat.last_heartbeat_at + (connection === "Recent heartbeat" ? "" : ". Check the Edge process and outbound connection, then refresh.") : valid.length ? "Waiting for first heartbeat" :
        credentials.length ? "Credential expired or revoked. Enroll a replacement in Systems." : "Enroll an Edge, then start it on your network." },
    { label: "Register an agent", done: !!agent, to: "/agents" + query, detail: agent?.client_id ?? "Issue an environment-scoped token in Agents." },
    { label: proposal ? "Inspect shadow result" : "Send a shadow proposal", done: !!proposal,
      to: proposal ? "/actions?proposal=" + encodeURIComponent(proposal.id) : "/agents" + query,
      detail: proposal ? "Open the policy decision, preview and evidence." : "Run the SDK example with an approved customer ID." },
  ];
  const next = steps.find((step) => !step.done);
  return <section aria-label="First shadow proposal" className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Your first shadow proposal</h2>
      <button type="button" className="text-sm text-sky-800 underline" onClick={() => setRevision(revision + 1)}>Refresh setup</button>
    </div>
    <p className="max-w-prose text-sm text-slate-700">Handrail records the policy decision. Your Edge connects outbound and reads the proposed change with credentials kept on your network. Shadow proposals leave the target unchanged.</p>
    {error ? <p role="alert">{error}. Refresh setup to retry.</p> : !data ? <p role="status">Checking organization setup?</p> : <>
      {environments.length > 1 && <label className="block text-sm">Shadow environment <select value={env?.id} onChange={(e) => setSelection(e.target.value)}>
        {environments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <ol className="divide-y divide-slate-200">{steps.map((step) => <li key={step.to + step.label} className="py-2">
        <Link className="font-medium text-sky-800 underline" to={step.to}>{step.label}</Link>
        <span className="ml-2 text-xs">{step.done ? "Confirmed" : step === next ? "Next step" : "Pending"}</span>
        <p className="text-sm text-slate-600">{step.detail}</p>
      </li>)}</ol>
      <Link to="/organization" className="text-sm text-sky-800 underline">Invite reviewers and auditors</Link>
    </>}
  </section>;
}
