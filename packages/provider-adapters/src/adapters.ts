import { buildProposeToolJsonSchema, normalizeModelToolOutput } from "./normalizer.js";
import type { ModelPromptInput, ModelProviderAdapter, NormalizedIntentResult, ProviderName } from "./types.js";

export interface HttpProviderConfig {
  provider: ProviderName;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_BASE_URLS: Record<ProviderName, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://127.0.0.1:11434",
  vllm: "http://127.0.0.1:8000/v1",
};

function buildSystemPrompt(input: ModelPromptInput): string {
  return [
    "You are generating a proposed database action for the Handrail deterministic execution platform.",
    `Target environment: ${input.environment}. Default mode: ${input.mode ?? "shadow"}.`,
    "You MUST call the 'propose_change' tool using ONLY registered actions and exact parameters.",
    "Never emit raw SQL and never claim authorization to bypass human approval.",
  ].join(" ");
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => null)) as unknown;
    return { ok: res.ok, status: res.status, data };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

function buildProviderPayload(provider: ProviderName, model: string, input: ModelPromptInput): {
  path: string;
  headers: Record<string, string>;
  body: unknown;
  apiKeyHeader?: string;
} {
  const schema = buildProposeToolJsonSchema(input.allowedActions);
  const sys = buildSystemPrompt(input);

  if (provider === "openai" || provider === "vllm") {
    return {
      path: "/chat/completions",
      headers: {},
      body: {
        model,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: input.userPrompt },
        ],
        tools: [{ type: "function", function: schema }],
        tool_choice: { type: "function", function: { name: "propose_change" } },
      },
    };
  }

  if (provider === "anthropic") {
    return {
      path: "/messages",
      headers: { "anthropic-version": "2023-06-01" },
      body: {
        model,
        max_tokens: 1024,
        system: sys,
        messages: [{ role: "user", content: input.userPrompt }],
        tools: [
          {
            name: schema.name,
            description: schema.description,
            input_schema: schema.parameters,
          },
        ],
        tool_choice: { type: "tool", name: "propose_change" },
      },
    };
  }

  if (provider === "gemini") {
    return {
      path: `/models/${encodeURIComponent(model)}:generateContent`,
      headers: {},
      body: {
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text: input.userPrompt }] }],
        tools: [{ functionDeclarations: [schema] }],
        toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["propose_change"] } },
      },
    };
  }

  // ollama native /api/chat
  return {
    path: "/api/chat",
    headers: {},
    body: {
      model,
      stream: false,
      messages: [
        { role: "system", content: sys },
        { role: "user", content: input.userPrompt },
      ],
      tools: [{ type: "function", function: schema }],
    },
  };
}

function extractVendorToolCall(
  provider: ProviderName,
  data: unknown
): { found: true; toolName?: string; rawArgs: unknown } | { found: false; reason: string } {
  const obj = data as Record<string, unknown> | null;
  if (!obj) return { found: false, reason: "Empty response body from provider" };

  if (provider === "openai" || provider === "vllm") {
    const choices = obj.choices as Array<{ message?: { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } }> | undefined;
    const call = choices?.[0]?.message?.tool_calls?.[0]?.function;
    if (!call) return { found: false, reason: "No tool call emitted by OpenAI-compatible provider" };
    return { found: true, toolName: call.name, rawArgs: call.arguments };
  }

  if (provider === "anthropic") {
    const content = obj.content as Array<{ type?: string; name?: string; input?: unknown }> | undefined;
    const block = content?.find((b) => b.type === "tool_use");
    if (!block) return { found: false, reason: "No tool_use block emitted by Anthropic" };
    return { found: true, toolName: block.name, rawArgs: block.input };
  }

  if (provider === "gemini") {
    const candidates = obj.candidates as Array<{ content?: { parts?: Array<{ functionCall?: { name?: string; args?: unknown } }> } }> | undefined;
    const fc = candidates?.[0]?.content?.parts?.find((p) => Boolean(p.functionCall))?.functionCall;
    if (!fc) return { found: false, reason: "No functionCall part emitted by Gemini" };
    return { found: true, toolName: fc.name, rawArgs: fc.args };
  }

  // ollama
  const msg = obj.message as { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> } | undefined;
  const call = msg?.tool_calls?.[0]?.function;
  if (!call) return { found: false, reason: "No tool call emitted by Ollama" };
  return { found: true, toolName: call.name, rawArgs: call.arguments };
}

export function createProviderAdapter(cfg: HttpProviderConfig): ModelProviderAdapter {
  const baseUrl = (cfg.baseUrl ?? DEFAULT_BASE_URLS[cfg.provider]).replace(/\/$/, "");
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const timeoutMs = cfg.timeoutMs ?? 30_000;

  return {
    provider: cfg.provider,
    model: cfg.model,
    async proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult> {
      const req = buildProviderPayload(cfg.provider, cfg.model, input);
      const authHeaders: Record<string, string> = {};
      let targetUrl = `${baseUrl}${req.path}`;

      if (cfg.apiKey) {
        if (cfg.provider === "anthropic") {
          authHeaders["x-api-key"] = cfg.apiKey;
        } else if (cfg.provider === "gemini") {
          targetUrl = `${targetUrl}?key=${encodeURIComponent(cfg.apiKey)}`;
        } else {
          authHeaders["Authorization"] = `Bearer ${cfg.apiKey}`;
        }
      }

      let resp: { ok: boolean; status: number; data: unknown };
      try {
        resp = await postJson(targetUrl, { ...req.headers, ...authHeaders }, req.body, fetchImpl, timeoutMs);
      } catch (err) {
        return {
          status: "REFUSED",
          provider: cfg.provider,
          model: cfg.model,
          code: "PROVIDER_ERROR",
          reason: `Provider network error: ${(err as Error).message}`,
        };
      }

      if (!resp.ok) {
        return {
          status: "REFUSED",
          provider: cfg.provider,
          model: cfg.model,
          code: "PROVIDER_ERROR",
          reason: `Provider HTTP ${resp.status}`,
        };
      }

      const extracted = extractVendorToolCall(cfg.provider, resp.data);
      if (!extracted.found) {
        return {
          status: "REFUSED",
          provider: cfg.provider,
          model: cfg.model,
          code: "NO_ACTION_PROPOSED",
          reason: extracted.reason,
        };
      }

      return normalizeModelToolOutput({
        provider: cfg.provider,
        model: cfg.model,
        toolName: extracted.toolName,
        rawArgs: extracted.rawArgs,
        expectedEnvironment: input.environment,
        allowedActions: input.allowedActions,
      });
    },
  };
}
