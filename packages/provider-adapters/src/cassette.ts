import { createHash } from "node:crypto";
import { canonicalizeJson } from "@handrail/contracts";
import type { ModelPromptInput, ModelProviderAdapter, NormalizedIntentResult, ProviderName } from "./types.js";

/**
 * Scrubbed Deterministic Model Replay Cassettes (Plan Phase 3).
 * Records model outputs with automatic PII/secret redaction so CI replays exact
 * multi-step trajectories deterministically WITHOUT mocking Control Plane policy
 * or Edge execution verification.
 */

const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|authorization|cookie|email|phone|ssn|payment)/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_RE = /\b(Bearer\s+[A-Za-z0-9._-]+|hr_(?:ag|edg|del|inv)_[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]{12,})\b/gi;
const PHONE_RE = /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?!\w)/g;
const CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g;

export function scrubForCassette(value: unknown): unknown {
  if (typeof value === "string") {
    return value
      .replace(EMAIL_RE, "[REDACTED_EMAIL]")
      .replace(BEARER_RE, "[REDACTED_TOKEN]")
      .replace(CARD_RE, "[REDACTED_CARD]")
      .replace(PHONE_RE, "[REDACTED_PHONE]");
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(scrubForCassette);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY_RE.test(k) ? "[REDACTED]" : scrubForCassette(v);
  }
  return out;
}

export interface CassetteEntry {
  index: number;
  request_digest: string;
  provider: ProviderName;
  model: string;
  environment: string;
  prompt_scrubbed: string;
  result: NormalizedIntentResult;
  recorded_at: string;
}

export interface CassetteBundle {
  schema_version: 1;
  cassette_id: string;
  created_at: string;
  entries: CassetteEntry[];
}

function digestPromptInput(input: ModelPromptInput): string {
  return createHash("sha256")
    .update(
      canonicalizeJson({
        userPrompt: input.userPrompt,
        environment: input.environment,
        mode: input.mode ?? "shadow",
        allowedActions: input.allowedActions.map((a) => `${a.action}@${a.version}`).sort(),
      }),
      "utf8"
    )
    .digest("hex");
}

export class CassetteRecorderAdapter implements ModelProviderAdapter {
  readonly provider: ProviderName;
  readonly model: string;
  private readonly entries: CassetteEntry[] = [];

  constructor(
    private readonly inner: ModelProviderAdapter,
    private readonly cassetteId: string,
    private readonly now: () => Date = () => new Date()
  ) {
    this.provider = inner.provider;
    this.model = inner.model;
  }

  async proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult> {
    const result = await this.inner.proposeIntent(input);
    const scrubbedResult = scrubForCassette(result) as NormalizedIntentResult;
    this.entries.push({
      index: this.entries.length,
      request_digest: digestPromptInput(input),
      provider: this.provider,
      model: this.model,
      environment: input.environment,
      prompt_scrubbed: String(scrubForCassette(input.userPrompt)),
      result: scrubbedResult,
      recorded_at: this.now().toISOString(),
    });
    return result;
  }

  exportCassette(): CassetteBundle {
    return {
      schema_version: 1,
      cassette_id: this.cassetteId,
      created_at: this.now().toISOString(),
      entries: [...this.entries],
    };
  }
}

export class CassetteReplayAdapter implements ModelProviderAdapter {
  readonly provider: ProviderName;
  readonly model: string;
  private cursor = 0;

  constructor(
    private readonly bundle: CassetteBundle,
    private readonly strictRequestDigest = true
  ) {
    this.provider = bundle.entries[0]?.provider ?? "openai";
    this.model = bundle.entries[0]?.model ?? "cassette-replay";
  }

  async proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult> {
    const entry = this.bundle.entries[this.cursor];
    if (!entry) {
      return {
        status: "REFUSED",
        provider: this.provider,
        model: this.model,
        code: "PROVIDER_ERROR",
        reason: `Cassette '${this.bundle.cassette_id}' exhausted at step ${this.cursor}`,
      };
    }
    const reqDigest = digestPromptInput(input);
    if (this.strictRequestDigest && entry.request_digest !== reqDigest) {
      return {
        status: "REFUSED",
        provider: this.provider,
        model: this.model,
        code: "PROVIDER_ERROR",
        reason: `Cassette '${this.bundle.cassette_id}' request digest mismatch at step ${this.cursor}`,
      };
    }
    this.cursor += 1;
    return entry.result;
  }
}
