import { z } from "zod";
import type { AllowedActionDescriptor } from "@handrail/sdk";

export const ProviderNameSchema = z.enum(["openai", "anthropic", "gemini", "ollama", "vllm"]);
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const HandrailActionIntentSchema = z
  .object({
    action_name: z.string().min(1).max(128),
    action_version: z.number().int().positive().optional(),
    environment: z.string().min(1).max(64),
    parameters: z.record(z.unknown()),
    rationale: z.string().max(2000).default(""),
    mode: z.enum(["shadow", "live"]).default("shadow"),
  })
  .strict();

export type HandrailActionIntent = z.infer<typeof HandrailActionIntentSchema>;

export interface ModelPromptInput {
  userPrompt: string;
  environment: string;
  allowedActions: AllowedActionDescriptor[];
  mode?: "shadow" | "live";
}

export type NormalizedIntentResult =
  | {
      status: "PROPOSAL_INTENT";
      provider: ProviderName;
      model: string;
      intent: HandrailActionIntent;
      /** Explicitly untrusted prose from the model — never used for authorization or SQL. */
      untrustedAdvisoryText: string;
    }
  | {
      status: "REFUSED";
      provider: ProviderName;
      model: string;
      code:
        | "INTENT_VALIDATION_FAILED"
        | "ACTION_NOT_ALLOWED"
        | "AUTHORITY_ESCALATION_BLOCKED"
        | "PROVIDER_ERROR"
        | "NO_ACTION_PROPOSED";
      reason: string;
    };

export interface ModelProviderAdapter {
  readonly provider: ProviderName;
  readonly model: string;
  proposeIntent(input: ModelPromptInput): Promise<NormalizedIntentResult>;
}
