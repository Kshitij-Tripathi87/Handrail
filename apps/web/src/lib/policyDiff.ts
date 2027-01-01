export interface ParsedPolicyRule {
  action?: string;
  allowed_environments?: string[];
  max_rows_override?: number;
  decision?: string;
  approver_role?: string;
  approval_ttl_seconds?: number;
  enforce_creator_sod?: boolean;
  min_approvals?: number;
  [key: string]: unknown;
}

export interface ParsedPolicyRuleset {
  schema_version?: number;
  policy_id?: string;
  version?: number;
  environment?: string;
  default_decision?: string;
  valid_until?: string;
  rules?: ParsedPolicyRule[];
  [key: string]: unknown;
}

export interface PolicyFieldChange {
  field: string;
  before: string;
  after: string;
}

export interface PolicyRuleDiffEntry {
  key: string;
  action: string;
  kind: "added" | "removed" | "changed" | "unchanged";
  before?: ParsedPolicyRule;
  after?: ParsedPolicyRule;
  fieldChanges: PolicyFieldChange[];
}

export interface PolicyLineDiffRow {
  type: "context" | "added" | "removed";
  line: string;
}

export interface PolicyDiffSummary {
  hasChanges: boolean;
  metadataChanges: PolicyFieldChange[];
  ruleChanges: PolicyRuleDiffEntry[];
  addedRules: number;
  removedRules: number;
  modifiedRules: number;
  lineDiff: PolicyLineDiffRow[];
}

function fmtVal(value: unknown): string {
  if (value === undefined || value === null) return "—";
  if (Array.isArray(value)) return value.join(", ") || "[]";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function ruleIdentityKey(rule: ParsedPolicyRule, index: number): string {
  return `${rule.action ?? `*#${index}`}::${index}`;
}

function stableJsonLines(obj: Record<string, unknown> | null | undefined): string[] {
  if (!obj) return [];
  return JSON.stringify(obj, null, 2).split("\n");
}

/**
 * Simple bounded LCS diff for policy JSON documents (typically < 300 lines).
 */
function computeLineDiff(beforeLines: string[], afterLines: string[]): PolicyLineDiffRow[] {
  const m = beforeLines.length;
  const n = afterLines.length;
  // Guard against huge pasted blobs in the editor
  if (m * n > 250_000) {
    return [
      ...beforeLines.map((line) => ({ type: "removed" as const, line })),
      ...afterLines.map((line) => ({ type: "added" as const, line })),
    ];
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (beforeLines[i] === afterLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }
  const rows: PolicyLineDiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      rows.push({ type: "context", line: beforeLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      rows.push({ type: "removed", line: beforeLines[i] });
      i += 1;
    } else {
      rows.push({ type: "added", line: afterLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    rows.push({ type: "removed", line: beforeLines[i] });
    i += 1;
  }
  while (j < n) {
    rows.push({ type: "added", line: afterLines[j] });
    j += 1;
  }
  return rows;
}

export function computePolicyDiff(
  baseRaw: Record<string, unknown> | null | undefined,
  targetRaw: Record<string, unknown> | null | undefined
): PolicyDiffSummary {
  const base = (baseRaw ?? {}) as ParsedPolicyRuleset;
  const target = (targetRaw ?? {}) as ParsedPolicyRuleset;

  const metadataFields: Array<keyof ParsedPolicyRuleset> = [
    "policy_id",
    "version",
    "environment",
    "default_decision",
    "valid_until",
  ];
  const metadataChanges: PolicyFieldChange[] = [];
  for (const field of metadataFields) {
    const b = fmtVal(base[field]);
    const t = fmtVal(target[field]);
    if (b !== t) {
      metadataChanges.push({ field: String(field), before: b, after: t });
    }
  }

  const baseRules = Array.isArray(base.rules) ? base.rules : [];
  const targetRules = Array.isArray(target.rules) ? target.rules : [];

  // Match rules by action name when unique, falling back to positional action index
  const baseBuckets = new Map<string, ParsedPolicyRule[]>();
  for (const r of baseRules) {
    const k = r.action ?? "*";
    const list = baseBuckets.get(k) ?? [];
    list.push(r);
    baseBuckets.set(k, list);
  }
  const targetBuckets = new Map<string, ParsedPolicyRule[]>();
  for (const r of targetRules) {
    const k = r.action ?? "*";
    const list = targetBuckets.get(k) ?? [];
    list.push(r);
    targetBuckets.set(k, list);
  }

  const allActions = Array.from(new Set([...baseBuckets.keys(), ...targetBuckets.keys()]));
  const ruleChanges: PolicyRuleDiffEntry[] = [];
  const comparedFields: Array<keyof ParsedPolicyRule> = [
    "decision",
    "approver_role",
    "approval_ttl_seconds",
    "enforce_creator_sod",
    "min_approvals",
    "max_rows_override",
    "allowed_environments",
  ];

  for (const action of allActions) {
    const bList = baseBuckets.get(action) ?? [];
    const tList = targetBuckets.get(action) ?? [];
    const count = Math.max(bList.length, tList.length);
    for (let idx = 0; idx < count; idx += 1) {
      const bRule = bList[idx];
      const tRule = tList[idx];
      if (!bRule && tRule) {
        ruleChanges.push({
          key: ruleIdentityKey(tRule, idx),
          action,
          kind: "added",
          after: tRule,
          fieldChanges: [],
        });
      } else if (bRule && !tRule) {
        ruleChanges.push({
          key: ruleIdentityKey(bRule, idx),
          action,
          kind: "removed",
          before: bRule,
          fieldChanges: [],
        });
      } else if (bRule && tRule) {
        const fieldChanges: PolicyFieldChange[] = [];
        for (const f of comparedFields) {
          const bv = fmtVal(bRule[f]);
          const tv = fmtVal(tRule[f]);
          if (bv !== tv) {
            fieldChanges.push({ field: String(f), before: bv, after: tv });
          }
        }
        ruleChanges.push({
          key: ruleIdentityKey(tRule, idx),
          action,
          kind: fieldChanges.length > 0 ? "changed" : "unchanged",
          before: bRule,
          after: tRule,
          fieldChanges,
        });
      }
    }
  }

  const lineDiff = computeLineDiff(stableJsonLines(baseRaw), stableJsonLines(targetRaw));
  const addedRules = ruleChanges.filter((r) => r.kind === "added").length;
  const removedRules = ruleChanges.filter((r) => r.kind === "removed").length;
  const modifiedRules = ruleChanges.filter((r) => r.kind === "changed").length;
  const hasChanges =
    metadataChanges.length > 0 ||
    addedRules > 0 ||
    removedRules > 0 ||
    modifiedRules > 0 ||
    lineDiff.some((row) => row.type !== "context");

  return {
    hasChanges,
    metadataChanges,
    ruleChanges,
    addedRules,
    removedRules,
    modifiedRules,
    lineDiff,
  };
}
