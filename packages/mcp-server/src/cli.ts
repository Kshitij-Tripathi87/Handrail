#!/usr/bin/env node
/**
 * Handrail Stdio MCP Server CLI (`handrail-mcp`).
 *
 * Connects an AI agent (Claude, Cursor, Antigravity, LangGraph, or any MCP client)
 * to a live Handrail Control Plane using a least-privilege agent bearer token.
 *
 * Required environment variables:
 *   HANDRAIL_BASE_URL     Control Plane origin (e.g. http://127.0.0.1:4173 or https://api.handrail.example)
 *   HANDRAIL_TOKEN        Scoped agent bearer token (hr_ag_...)
 *
 * Optional environment variables:
 *   HANDRAIL_ENVIRONMENT  Default environment name for tools/list schema hints (e.g. pilot-shadow)
 *   HANDRAIL_UNDO_TOKEN   Optional reviewer-scoped credential for request_undo
 */

import { pathToFileURL } from "node:url";
import { HandrailClient } from "@handrail/sdk";
import { HandrailMcpCore, startStdioMcpServer } from "./server.js";

export interface StdioCliConfig {
  baseUrl: string;
  token: string;
  environment?: string;
  undoToken?: string;
}

export function validateStdioCliConfig(env: NodeJS.ProcessEnv): StdioCliConfig {
  const rawBaseUrl = env.HANDRAIL_BASE_URL?.trim();
  if (!rawBaseUrl) {
    throw new Error("HANDRAIL_BASE_URL is required (e.g. http://127.0.0.1:4173)");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error("HANDRAIL_BASE_URL must be a valid HTTP or HTTPS URL");
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new Error("HANDRAIL_BASE_URL must use http: or https:");
  }
  if (parsedUrl.username || parsedUrl.password || parsedUrl.hash) {
    throw new Error("HANDRAIL_BASE_URL must not contain userinfo or a fragment");
  }

  const token = env.HANDRAIL_TOKEN?.trim();
  if (!token) {
    throw new Error("HANDRAIL_TOKEN is required (register an agent in Handrail and export its bearer token)");
  }

  const environment = env.HANDRAIL_ENVIRONMENT?.trim() || undefined;
  const undoToken = env.HANDRAIL_UNDO_TOKEN?.trim() || undefined;
  return {
    baseUrl: rawBaseUrl.replace(/\/$/, ""),
    token,
    environment,
    undoToken,
  };
}

export function runStdioCli(env: NodeJS.ProcessEnv = process.env): { close: () => void } {
  const cfg = validateStdioCliConfig(env);
  const client = new HandrailClient({ baseUrl: cfg.baseUrl, token: cfg.token });
  const undoClient = cfg.undoToken ? new HandrailClient({ baseUrl: cfg.baseUrl, token: cfg.undoToken }) : undefined;
  const core = new HandrailMcpCore({
    client,
    undoClient,
    environment: cfg.environment,
  });
  return startStdioMcpServer(core);
}

export async function verifyStdioCliAuth(env: NodeJS.ProcessEnv = process.env) {
  const cfg = validateStdioCliConfig(env);
  const client = new HandrailClient({ baseUrl: cfg.baseUrl, token: cfg.token });
  return client.whoami();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--verify")) {
    void verifyStdioCliAuth(process.env)
      .then((identity) => {
        process.stdout.write(`${JSON.stringify(identity, null, 2)}\n`);
        process.exit(0);
      })
      .catch((err) => {
        process.stderr.write(`handrail-mcp: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
      });
  } else {
    try {
      const server = runStdioCli(process.env);
      const shutdown = () => {
        server.close();
        process.exit(0);
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    } catch (err) {
      process.stderr.write(`handrail-mcp: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    }
  }
}
