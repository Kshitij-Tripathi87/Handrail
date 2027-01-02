/**
 * Canonical TypeScript, Python, and HTTP quickstart generators aligned to
 * @handrail/sdk, handrail-sdk (packages/sdk-python), and OpenAPI v1.
 *
 * Security invariant: generated snippets NEVER embed raw bearer tokens.
 * Secrets are always read from process environment variables populated by
 * the customer's secret manager.
 */

export interface QuickstartContext {
  baseUrl: string;
  environmentName: string;
  mode: "shadow" | "live";
}

function shellSingleQuoteEscape(value: string): string {
  return value.replace(/'/g, "'\\''");
}

export function buildTypeScriptQuickstart(ctx: QuickstartContext): string {
  return `import { HandrailClient, isHandrailSdkError } from "@handrail/sdk";

const token = process.env.HANDRAIL_TOKEN;
const customer = process.env.HANDRAIL_CUSTOMER_ID;
if (!token || !customer) {
  throw new Error("Set HANDRAIL_TOKEN and HANDRAIL_CUSTOMER_ID");
}

const client = new HandrailClient({
  baseUrl: ${JSON.stringify(ctx.baseUrl)},
  token,
});

try {
  const allowed = await client.listAllowedActions(${JSON.stringify(ctx.environmentName)});
  if (!allowed.some((a) => a.action === "customer.set_support_tier")) {
    throw new Error("Action customer.set_support_tier is not allowed in this environment");
  }

  const result = await client.proposeChange(
    {
      action_name: "customer.set_support_tier",
      action_version: 1,
      environment: ${JSON.stringify(ctx.environmentName)},
      parameters: { customer_id: customer, support_tier: "priority" },
      reason: "First shadow preview",
      mode: ${JSON.stringify(ctx.mode)},
    },
    { idempotencyKey: "first-shadow-" + customer }
  );

  // HTTP 202/200 accepts the proposal; never treat submission as a verified write.
  const status = await client.getChangeStatus(result.proposal_id);
  if (status.proposal.reconciliation_required) {
    throw new Error("Proposal requires target-side reconciliation before retrying");
  }
  console.log(result.proposal_id);
} catch (err) {
  if (isHandrailSdkError(err)) {
    console.error(\`Handrail [\${err.code}] (request \${err.requestId ?? "n/a"}): \${err.message}\`);
    process.exit(1);
  }
  throw err;
}`;
}

export function buildPythonQuickstart(ctx: QuickstartContext): string {
  return `import os
import sys
from handrail import CreateProposalRequest, HandrailApiError, HandrailClient

token = os.environ["HANDRAIL_TOKEN"]
customer = os.environ["HANDRAIL_CUSTOMER_ID"]

try:
    with HandrailClient(${JSON.stringify(ctx.baseUrl)}, token) as client:
        allowed = client.list_allowed_actions(${JSON.stringify(ctx.environmentName)})
        if not any(a.action == "customer.set_support_tier" for a in allowed):
            raise RuntimeError("Action customer.set_support_tier is not allowed in this environment")

        request = CreateProposalRequest(
            action_name="customer.set_support_tier",
            action_version=1,
            environment=${JSON.stringify(ctx.environmentName)},
            parameters={"customer_id": customer, "support_tier": "priority"},
            reason="First shadow preview",
            mode=${JSON.stringify(ctx.mode)},
        )
        result = client.propose_change(request, idempotency_key="first-shadow-" + customer)
        # Acceptance is not proof of execution; inspect status and audit events explicitly.
        _status = client.get_change_status(result.proposal_id)
        _events = client.get_proposal_events(result.proposal_id, cursor=0, limit=25)
        print(result.proposal_id)
except HandrailApiError as exc:
    print(f"Handrail [{exc.code}] (request {exc.request_id}): {exc.message}", file=sys.stderr)
    sys.exit(1)`;
}

export function buildCurlQuickstart(ctx: QuickstartContext): string {
  const endpoint = `${ctx.baseUrl.replace(/\/$/, "")}/v1/change-proposals`;
  const payload = JSON.stringify({
    action_name: "customer.set_support_tier",
    action_version: 1,
    environment: ctx.environmentName,
    parameters: { customer_id: "cus_101", support_tier: "priority" },
    reason: "First shadow preview",
    mode: ctx.mode,
  });

  return `# Store the one-time agent bearer token in your secret manager and export HANDRAIL_TOKEN in your shell.
curl -sS -X POST '${shellSingleQuoteEscape(endpoint)}' \\
  -H "Authorization: Bearer \${HANDRAIL_TOKEN:?Set HANDRAIL_TOKEN}" \\
  -H 'Idempotency-Key: first-shadow-cus_101' \\
  -H 'Content-Type: application/json' \\
  -d '${shellSingleQuoteEscape(payload)}'`;
}

export function buildMcpConfigSnippet(ctx: QuickstartContext): string {
  return JSON.stringify(
    {
      mcpServers: {
        handrail: {
          command: "node",
          args: ["packages/mcp-server/dist/cli.js"],
          env: {
            HANDRAIL_BASE_URL: ctx.baseUrl,
            HANDRAIL_TOKEN: "${HANDRAIL_TOKEN}",
            HANDRAIL_ENVIRONMENT: ctx.environmentName,
          },
        },
      },
    },
    null,
    2
  );
}

export function buildMcpVerifySnippet(ctx: QuickstartContext): string {
  return `# Verify agent sign-in before starting your MCP client:
HANDRAIL_BASE_URL='${shellSingleQuoteEscape(ctx.baseUrl)}' \\
HANDRAIL_TOKEN="\${HANDRAIL_TOKEN:?Set HANDRAIL_TOKEN}" \\
node packages/mcp-server/dist/cli.js --verify`;
}
