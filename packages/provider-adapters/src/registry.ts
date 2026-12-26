import type { ProviderName } from "./types.js";

export type DataClassification = "public" | "internal" | "confidential" | "restricted_pii";
export type ResidencyRegion = "us" | "eu" | "local";
export type TaskClass = "triage" | "proposal_generation" | "explanation" | "advisory_draft";

export interface ProviderCapability {
  provider: ProviderName;
  model: string;
  supportsStrictJsonSchema: boolean;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  zeroDataRetention: boolean;
  localOnly: boolean;
  residencyRegions: ResidencyRegion[];
  allowedDataClassifications: DataClassification[];
  costPer1MInputMicros: number;
  costPer1MOutputMicros: number;
}

export const DEFAULT_PROVIDER_CAPABILITIES: ReadonlyArray<ProviderCapability> = [
  {
    provider: "openai",
    model: "gpt-4.1-mini",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: false,
    localOnly: false,
    residencyRegions: ["us"],
    allowedDataClassifications: ["public", "internal"],
    costPer1MInputMicros: 400_000,
    costPer1MOutputMicros: 1_600_000,
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: false,
    localOnly: false,
    residencyRegions: ["us"],
    allowedDataClassifications: ["public", "internal"],
    costPer1MInputMicros: 3_000_000,
    costPer1MOutputMicros: 15_000_000,
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: false,
    localOnly: false,
    residencyRegions: ["us", "eu"],
    allowedDataClassifications: ["public", "internal"],
    costPer1MInputMicros: 300_000,
    costPer1MOutputMicros: 2_500_000,
  },
  {
    provider: "ollama",
    model: "qwen2.5:14b",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: true,
    localOnly: true,
    residencyRegions: ["local", "eu", "us"],
    allowedDataClassifications: ["public", "internal", "confidential", "restricted_pii"],
    costPer1MInputMicros: 10_000,
    costPer1MOutputMicros: 10_000,
  },
  {
    provider: "vllm",
    model: "llama-3.3-70b-instruct",
    supportsStrictJsonSchema: true,
    supportsToolCalling: true,
    supportsStreaming: true,
    zeroDataRetention: true,
    localOnly: true,
    residencyRegions: ["local", "eu", "us"],
    allowedDataClassifications: ["public", "internal", "confidential", "restricted_pii"],
    costPer1MInputMicros: 25_000,
    costPer1MOutputMicros: 25_000,
  },
];

export class ProviderCapabilityRegistry {
  private readonly items = new Map<string, ProviderCapability>();

  constructor(initial: ReadonlyArray<ProviderCapability> = DEFAULT_PROVIDER_CAPABILITIES) {
    for (const cap of initial) {
      this.register(cap);
    }
  }

  private key(provider: ProviderName, model: string): string {
    return `${provider}:${model}`;
  }

  register(cap: ProviderCapability): void {
    this.items.set(this.key(cap.provider, cap.model), cap);
  }

  get(provider: ProviderName, model: string): ProviderCapability | undefined {
    return this.items.get(this.key(provider, model));
  }

  list(): ProviderCapability[] {
    return [...this.items.values()];
  }
}
