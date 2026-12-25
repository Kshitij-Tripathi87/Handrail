import { describe, expect, it } from "vitest";
import {
  assertValidTransition,
  CreateChangeProposalRequestSchema,
  ProposalState,
  TERMINAL_PROPOSAL_STATES,
  TRANSITION_TABLE,
} from "../src/index.js";

describe("ChangeProposal State Machine (INV-1 + 21 transitions)", () => {
  it("enforces strict inbound proposal schema (T03)", () => {
    const valid = CreateChangeProposalRequestSchema.safeParse({
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      reason: "Upgrade requested",
      mode: "shadow",
    });
    expect(valid.success).toBe(true);

    const extraField = CreateChangeProposalRequestSchema.safeParse({
      action_name: "customer.set_support_tier",
      environment: "staging",
      parameters: { customer_id: "cus_101", support_tier: "priority" },
      injected_authority: true,
    });
    expect(extraField.success).toBe(false);
  });

  it("blocks all outgoing transitions from terminal states (INV-1)", () => {
    for (const terminal of TERMINAL_PROPOSAL_STATES) {
      for (const next of ProposalState.options) {
        expect(() =>
          assertValidTransition({
            from: terminal,
            trigger: "DISPATCH_APPLY",
            to: next,
            actorRole: "system",
            actorId: "sys-1",
          })
        ).toThrowError(/Terminal state/);
      }
    }
  });

  it("requires terminalReason when entering REJECTED", () => {
    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "REJECT",
        to: "REJECTED",
        actorRole: "reviewer",
        actorId: "rev-1",
      })
    ).toThrowError(/terminalReason/);
  });

  it("enforces separation of duties, digest match, expiry, and prod-approval invariants on APPROVE", () => {
    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "APPROVE",
        to: "APPROVED",
        actorRole: "reviewer",
        actorId: "agent-1",
        requesterId: "agent-1",
        digestMatch: true,
        policyVersionMatch: true,
      })
    ).toThrowError(/own proposal/);

    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "APPROVE",
        to: "APPROVED",
        actorRole: "reviewer",
        actorId: "rev-1",
        requesterId: "agent-1",
        digestMatch: false,
        policyVersionMatch: true,
      })
    ).toThrowError(/no longer matches/);

    expect(() =>
      assertValidTransition({
        from: "PENDING_REVIEW",
        trigger: "APPROVE",
        to: "APPROVED",
        actorRole: "reviewer",
        actorId: "rev-1",
        requesterId: "agent-1",
        digestMatch: true,
        policyVersionMatch: true,
        expiresAt: new Date("2026-01-01T00:00:00Z"),
        now: new Date("2026-01-01T00:01:00Z"),
      })
    ).toThrowError(/expired/);

    expect(() =>
      assertValidTransition({
        from: "PROPOSED",
        trigger: "POLICY_ALLOW",
        to: "APPROVED",
        actorRole: "system",
        actorId: "sys",
        environment: "production",
      })
    ).toThrowError(/human approval/);
  });

  it("rejects shadow transitions into APPROVED/APPLYING/APPLIED and validates reconciliation flag", () => {
    expect(() =>
      assertValidTransition({
        from: "PROPOSED",
        trigger: "POLICY_ALLOW",
        to: "APPROVED",
        actorRole: "system",
        actorId: "sys",
        mode: "shadow",
        environment: "staging",
      })
    ).toThrowError(/Shadow/);

    expect(() =>
      assertValidTransition({
        from: "APPLYING",
        trigger: "RECONCILE_RESOLVE",
        to: "APPLIED",
        actorRole: "security_admin",
        actorId: "sec-1",
        reconciliationRequired: false,
      })
    ).toThrowError(/reconciliation_required/);
  });

  it("permits valid happy path and undo paths defined in TRANSITION_TABLE", () => {
    expect(TRANSITION_TABLE.length).toBeGreaterThanOrEqual(21);
    expect(() =>
      assertValidTransition({
        from: null,
        trigger: "PROPOSE",
        to: "PROPOSED",
        actorRole: "agent",
        actorId: "agent-1",
      })
    ).not.toThrow();
    expect(() =>
      assertValidTransition({
        from: "APPLIED",
        trigger: "REQUEST_UNDO",
        to: "UNDO_PENDING",
        actorRole: "reviewer",
        actorId: "rev-1",
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        now: new Date("2026-01-01T00:00:00Z"),
      })
    ).not.toThrow();
    expect(() =>
      assertValidTransition({
        from: "UNDO_PENDING",
        trigger: "UNDO_ERROR",
        to: "FAILED",
        actorRole: "edge_gateway",
        actorId: "edge-1",
      })
    ).not.toThrow();
  });
});
