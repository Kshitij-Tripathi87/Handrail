import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createInterface } from "node:readline";
import { z } from "zod";
import { HandrailError } from "@handrail/contracts";
import { HandrailSdkError, type AllowedActionDescriptor, type HandrailClient } from "@handrail/sdk";
import {
  buildProtectedResourceMetadata,
  buildWwwAuthenticateHeader,
  verifyMcpAccessToken,
  type OAuthVerifierConfig,
} from "./oauth.js";

/**
 * Handrail MCP Server (Handbook §7.4 & ADR-004).
 *
 * Exposes STRICTLY 5 tools:
 *   1. list_allowed_actions
 *   2. propose_change
 *   3. get_change_status
 *   4. apply_change
 *   5. request_undo
 *
 * Never exposes approve, reject, run_sql, publish_policy, kill_switch, or get_secrets.
 */

export const MCP_TOOL_NAMES = [
  "list_allowed_actions",
  "propose_change",
  "get_change_status",
  "apply_change",
  "request_undo",
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

const ListAllowedSchema = z.object({ environment: z.string().min(1) }).strict();
const ProposeChangeSchema = z
  .object({
    action_name: z.string().min(1),
    action_version: z.number().int().positive().optional(),
    environment: z.string().min(1),
    parameters: z.record(z.unknown()),
    reason: z.string().max(2000).default(""),
    mode: z.enum(["shadow", "live"]).default("shadow"),
    idempotency_key: z.string().min(1),
  })
  .strict();
const GetChangeStatusSchema = z.object({ proposal_id: z.string().uuid() }).strict();
const ApplyChangeSchema = z.object({ proposal_id: z.string().uuid() }).strict();
const RequestUndoSchema = z.object({ proposal_id: z.string().uuid(), reason: z.string().min(1).max(1000) }).strict();

const TOOL_REQUIRED_SCOPE: Record<McpToolName, string> = {
  list_allowed_actions: "handrail:read",
  propose_change: "handrail:propose",
  get_change_status: "handrail:read",
  apply_change: "handrail:apply",
  request_undo: "handrail:undo",
};

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface HandrailMcpOptions {
  client: HandrailClient;
  environment?: string;
  serverName?: string;
  serverVersion?: string;
  undoClient?: HandrailClient;
}

export interface McpExecutionContext {
  /** Must be resolved from the verified OAuth subject to a principal-scoped Handrail credential. */
  client: HandrailClient;
  /** Optional reviewer-scoped credential. Never fall back to the process-wide credential over HTTP. */
  undoClient?: HandrailClient;
}

export type McpPrincipalClientResolver = (principal: {
  sub: string;
  aud: string;
  scopes: string[];
  expiresAtMs: number;
}) => McpExecutionContext | null;

export class HandrailMcpCore {
  private readonly client: HandrailClient;
  private readonly undoClient?: HandrailClient;
  private readonly defaultEnv?: string;
  private readonly serverName: string;
  private readonly serverVersion: string;

  constructor(opts: HandrailMcpOptions) {
    this.client = opts.client;
    this.undoClient = opts.undoClient;
    this.defaultEnv = opts.environment;
    this.serverName = opts.serverName ?? "handrail-mcp-server";
    this.serverVersion = opts.serverVersion ?? "0.1.0";
  }

  getToolDescriptors(allowedActions?: AllowedActionDescriptor[]) {
    const actionHint =
      allowedActions && allowedActions.length > 0
        ? ` Registered actions: ${allowedActions.map((a) => `${a.action}@v${a.version}`).join(", ")}.`
        : "";

    return [
      {
        name: "list_allowed_actions",
        description: "List registered database actions and typed schemas allowed for this agent.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["environment"],
          properties: {
            environment: { type: "string", description: "Target environment name (e.g., staging, production)." },
          },
        },
      },
      {
        name: "propose_change",
        description: `Submit a typed change proposal for preview, deterministic policy evaluation, and human approval.${actionHint}`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["action_name", "environment", "parameters", "idempotency_key"],
          properties: {
            action_name: { type: "string" },
            action_version: { type: "integer", minimum: 1 },
            environment: { type: "string" },
            parameters: { type: "object" },
            reason: { type: "string" },
            mode: { type: "string", enum: ["shadow", "live"], default: "shadow" },
            idempotency_key: { type: "string", minLength: 1 },
          },
        },
      },
      {
        name: "get_change_status",
        description: "Retrieve current lifecycle state, redacted preview diff, and approval status of a proposal.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["proposal_id"],
          properties: {
            proposal_id: { type: "string", format: "uuid" },
          },
        },
      },
      {
        name: "apply_change",
        description: "Dispatch an APPROVED change proposal to the customer-side Edge Execution Gateway.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["proposal_id"],
          properties: {
            proposal_id: { type: "string", format: "uuid" },
          },
        },
      },
      {
        name: "request_undo",
        description: "Request conditional undo of an APPLIED change proposal (requires reviewer-scoped credentials).",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["proposal_id", "reason"],
          properties: {
            proposal_id: { type: "string", format: "uuid" },
            reason: { type: "string", minLength: 1 },
          },
        },
      },
    ];
  }

  getRequiredScope(req: JsonRpcRequest): string {
    if (req.method !== "tools/call") {
      return "handrail:read";
    }
    const name = (req.params?.name as string | undefined) ?? "";
    return TOOL_REQUIRED_SCOPE[name as McpToolName] ?? "handrail:read";
  }

  async handleRpc(req: JsonRpcRequest, executionContext?: McpExecutionContext): Promise<JsonRpcResponse | null> {
    const activeClient = executionContext?.client ?? this.client;
    const activeUndoClient = executionContext ? executionContext.undoClient : this.undoClient;
    const id = req.id ?? null;

    if (req.method === "notifications/initialized") {
      return null;
    }
    if (req.method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (req.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: this.serverName, version: this.serverVersion },
        },
      };
    }

    if (req.method === "tools/list") {
      let allowed: AllowedActionDescriptor[] | undefined;
      if (this.defaultEnv) {
        try {
          allowed = await activeClient.listAllowedActions(this.defaultEnv);
        } catch {
          allowed = undefined;
        }
      }
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: this.getToolDescriptors(allowed) },
      };
    }

    if (req.method === "tools/call") {
      const name = req.params?.name;
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof name !== "string" || !(MCP_TOOL_NAMES as readonly string[]).includes(name)) {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Tool '${String(name)}' is not permitted or does not exist` },
        };
      }

      try {
        const resultPayload = await this.executeTool(name as McpToolName, args, activeClient, activeUndoClient);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(resultPayload) }],
            structuredContent: resultPayload,
            isError: false,
          },
        };
      } catch (err) {
        const msg =
          err instanceof HandrailSdkError
            ? `[${err.code}] ${err.message}`
            : err instanceof HandrailError
            ? `[${err.code}] ${err.message}`
            : (err as Error).message;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: msg }],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unknown MCP method: ${req.method}` },
    };
  }

  private async executeTool(
    name: McpToolName,
    rawArgs: Record<string, unknown>,
    client: HandrailClient,
    undoClient?: HandrailClient
  ): Promise<unknown> {
    switch (name) {
      case "list_allowed_actions": {
        const parsed = ListAllowedSchema.parse(rawArgs);
        return { actions: await client.listAllowedActions(parsed.environment) };
      }
      case "propose_change": {
        const parsed = ProposeChangeSchema.parse(rawArgs);
        return client.proposeChange(
          {
            action_name: parsed.action_name,
            action_version: parsed.action_version,
            environment: parsed.environment,
            parameters: parsed.parameters,
            reason: parsed.reason,
            mode: parsed.mode,
          },
          { idempotencyKey: parsed.idempotency_key }
        );
      }
      case "get_change_status": {
        const parsed = GetChangeStatusSchema.parse(rawArgs);
        return client.getChangeStatus(parsed.proposal_id);
      }
      case "apply_change": {
        const parsed = ApplyChangeSchema.parse(rawArgs);
        return client.applyChange(parsed.proposal_id);
      }
      case "request_undo": {
        const parsed = RequestUndoSchema.parse(rawArgs);
        if (!undoClient) {
          throw new HandrailError(
            "FORBIDDEN",
            "Undo requires human reviewer session/credentials configured on undoClient"
          );
        }
        return undoClient.requestUndo(parsed.proposal_id, parsed.reason);
      }
    }
  }
}

export function startStdioMcpServer(core: HandrailMcpCore): { close: () => void } {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    void (async () => {
      try {
        const req = JSON.parse(trimmed) as JsonRpcRequest;
        const resp = await core.handleRpc(req);
        if (resp) {
          process.stdout.write(`${JSON.stringify(resp)}\n`);
        }
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
      }
    })();
  });
  return { close: () => rl.close() };
}

export function createHttpMcpServer(
  core: HandrailMcpCore,
  oauth: OAuthVerifierConfig,
  resolveClientForPrincipal?: McpPrincipalClientResolver
) {
  const resourceMetadataUrl = `${oauth.expectedResource.replace(/\/$/, "")}/.well-known/oauth-protected-resource`;

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? "/").split("?")[0];

    if (req.method === "GET" && urlPath === "/.well-known/oauth-protected-resource") {
      const body = JSON.stringify(buildProtectedResourceMetadata(oauth));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
      return;
    }

    if (req.method === "POST" && urlPath === "/mcp") {
      const chunks: Buffer[] = [];
      const maxBodyBytes = oauth.maxRequestBytes ?? 262_144;
      let receivedBytes = 0;
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        receivedBytes += buffer.byteLength;
        if (receivedBytes > maxBodyBytes) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "request_too_large", message: "MCP request body exceeds configured limit" }));
          req.resume();
          return;
        }
        chunks.push(buffer);
      }
      let rpc: JsonRpcRequest;
      try {
        rpc = JSON.parse(Buffer.concat(chunks).toString("utf8")) as JsonRpcRequest;
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
        return;
      }

      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        res.writeHead(401, {
          "Content-Type": "application/json",
          "WWW-Authenticate": buildWwwAuthenticateHeader(resourceMetadataUrl),
        });
        res.end(JSON.stringify({ error: "unauthorized", message: "Bearer token required" }));
        return;
      }

      const requiredScope = core.getRequiredScope(rpc);
      const auth = verifyMcpAccessToken(authHeader.slice(7), requiredScope, oauth);
      if (!auth.ok) {
        res.writeHead(auth.status, {
          "Content-Type": "application/json",
          "WWW-Authenticate": buildWwwAuthenticateHeader(resourceMetadataUrl, auth.error, auth.description),
        });
        res.end(JSON.stringify({ error: auth.error, message: auth.description }));
        return;
      }

      const executionContext = resolveClientForPrincipal?.(auth.principal);
      if (!executionContext) {
        res.writeHead(403, {
          "Content-Type": "application/json",
          "WWW-Authenticate": buildWwwAuthenticateHeader(resourceMetadataUrl, "insufficient_scope", "No Handrail principal mapping is configured for this OAuth subject"),
        });
        res.end(JSON.stringify({ error: "principal_not_mapped" }));
        return;
      }

      const rpcResp = await core.handleRpc(rpc, executionContext);
      if (!rpcResp) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(rpcResp));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  };

  const server = createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      if (!res.writableEnded) res.end(JSON.stringify({ error: "internal_error" }));
    });
  });

  return server;
}
