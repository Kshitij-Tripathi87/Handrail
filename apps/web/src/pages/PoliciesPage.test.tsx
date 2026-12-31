// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  consoleApi,
  type EnvironmentInfo,
  type PolicyVersionsResponse,
  type SessionInfo,
} from "../api";
import { computePolicyDiff } from "../lib/policyDiff";
import { PoliciesPage } from "./PoliciesPage";

const ownerSession: SessionInfo = {
  authenticated: true,
  id: "u-owner",
  tenant_id: "t-1",
  role: "org_owner",
  roles: ["org_owner", "policy_admin"],
  mfa_verified: true,
  subject: "owner@acme.test",
};

const rulesV1 = {
  schema_version: 1,
  policy_id: "pol-pilot-shadow",
  version: 1,
  environment: "pilot-shadow",
  valid_until: "2027-01-01T00:00:00.000Z",
  default_decision: "deny",
  rules: [
    {
      action: "customer.set_support_tier",
      allowed_environments: ["pilot-shadow"],
      max_rows_override: 1,
      decision: "require_approval",
      approver_role: "reviewer",
      approval_ttl_seconds: 900,
    },
  ],
};

const rulesV2 = {
  ...rulesV1,
  version: 2,
  rules: [
    {
      action: "customer.set_support_tier",
      allowed_environments: ["pilot-shadow"],
      max_rows_override: 1,
      decision: "require_approval",
      approver_role: "security_admin",
      approval_ttl_seconds: 600,
    },
  ],
};

const envFixture: EnvironmentInfo = {
  id: "00000000-0000-4000-8000-000000000010",
  name: "pilot-shadow",
  mode: "shadow_only",
  write_enabled: false,
  kill_switch_state: false,
  kill_switch_reason: null,
  active_policy_version: 2,
  active_policy_digest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  active_policy_rules: rulesV2,
  edges: [],
  updated_at: "2026-12-29T12:00:00.000Z",
};

const versionsFixture: PolicyVersionsResponse = {
  environment_id: envFixture.id,
  environment_name: "pilot-shadow",
  write_enabled: false,
  active_version: 2,
  versions: [
    {
      id: "pv-2",
      environment_id: envFixture.id,
      version: 2,
      digest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      kid: "cp-k1",
      valid_until: "2027-01-01T00:00:00.000Z",
      published_by: "u-owner",
      published_at: "2026-12-29T12:00:00.000Z",
      rules: rulesV2,
    },
    {
      id: "pv-1",
      environment_id: envFixture.id,
      version: 1,
      digest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      kid: "cp-k1",
      valid_until: "2027-01-01T00:00:00.000Z",
      published_by: "u-owner",
      published_at: "2026-12-28T12:00:00.000Z",
      rules: rulesV1,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("computePolicyDiff", () => {
  it("detects rule-level field diffs, metadata changes, and unified JSON lines deterministically", () => {
    const diff = computePolicyDiff(rulesV1, rulesV2);
    expect(diff.hasChanges).toBe(true);
    expect(diff.modifiedRules).toBe(1);
    expect(diff.addedRules).toBe(0);
    expect(diff.removedRules).toBe(0);
    expect(diff.metadataChanges).toEqual([{ field: "version", before: "1", after: "2" }]);
    const ruleDiff = diff.ruleChanges[0];
    expect(ruleDiff.kind).toBe("changed");
    expect(ruleDiff.fieldChanges).toEqual([
      { field: "approver_role", before: "reviewer", after: "security_admin" },
      { field: "approval_ttl_seconds", before: "900", after: "600" },
    ]);
    expect(diff.lineDiff.some((l) => l.type === "removed" && l.line.includes("900"))).toBe(true);
    expect(diff.lineDiff.some((l) => l.type === "added" && l.line.includes("600"))).toBe(true);
  });
});

describe("PoliciesPage version history & diff", () => {
  it("renders signed version history, computes side-by-side diffs between versions, and detects unpublished draft edits", async () => {
    vi.spyOn(consoleApi, "listEnvironments").mockResolvedValue({ environments: [envFixture] });
    vi.spyOn(consoleApi, "listPolicyVersions").mockResolvedValue(versionsFixture);

    render(
      <MemoryRouter>
        <PoliciesPage session={ownerSession} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Active Policy Rules — pilot-shadow \(v2\)/i)).toBeTruthy();
    });

    // Switch to Version History & Diff tab -> shows v2 (Active) and v1
    fireEvent.click(screen.getByRole("button", { name: /Version History & Diff/i }));

    await waitFor(() => {
      expect(screen.getByText("Signed Policy Version History — pilot-shadow")).toBeTruthy();
      expect(screen.getByText("Deterministic Policy Diff")).toBeTruthy();
      expect(screen.getByText("approver_role:")).toBeTruthy();
      expect(screen.getByText("approval_ttl_seconds:")).toBeTruthy();
    });

    // Load v1 into editor -> marks unpublished draft changes against active v2
    const loadButtons = screen.getAllByRole("button", { name: "Load into editor" });
    fireEvent.click(loadButtons[1]);

    await waitFor(() => {
      expect(screen.getByText(/Unpublished draft changes — review diff/i)).toBeTruthy();
    });
  });
});
