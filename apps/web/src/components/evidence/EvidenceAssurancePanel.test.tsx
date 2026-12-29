// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsoleEvidenceFiveTruths, EvidenceBundleV2, ProposalEvidenceStatusSummary } from "@handrail/contracts";
import { EvidenceAssurancePanel } from "./EvidenceAssurancePanel";
import { EvidencePage } from "../../pages/EvidencePage";
import type { SessionInfo } from "../../api";

function makeFiveTruths(overrides: Partial<ConsoleEvidenceFiveTruths> = {}): ConsoleEvidenceFiveTruths {
  return {
    execution_outcome: {
      state: "NOT_ATTEMPTED",
      label: "Not attempted (shadow-only — zero writes)",
      proves: "Proposal ran strictly in shadow observation mode; zero customer-target writes were requested.",
      does_not_prove: "Does not prove target state was unchanged by external non-Handrail actors.",
      updated_at: "2026-12-29T08:00:00.000Z",
      reference_id: null,
      effect_digest: null,
      affected_row_count: 0,
      warning: null,
    },
    target_readback: {
      state: "NOT_REQUIRED",
      label: "No target writes; read-only preview only",
      proves: "Read-only shadow preview inspected target state without mutating rows.",
      does_not_prove: "A shadow preview is not an execution receipt.",
      updated_at: "2026-12-29T08:00:00.000Z",
      reference_id: null,
      verification_status: null,
      warning: null,
    },
    event_chain: {
      state: "V2_VALID",
      label: "Valid v2 chain (2 events)",
      proves: "Every event binds tenant, aggregate, actor, payload, sequence, and previous digest.",
      does_not_prove: "A local hash chain alone cannot detect privileged DB tail rewrites.",
      updated_at: "2026-12-29T08:00:01.000Z",
      reference_id: "seq:2",
      event_count: 2,
      v2_events: 2,
      legacy_v1_events: 0,
      broken_at_sequence: null,
      warning: null,
    },
    external_checkpoint: {
      state: "ANCHORED",
      label: "Anchored through seq #2",
      proves: "Event prefix has Ed25519 STH, Merkle inclusion proof, COMPLIANCE archive, and witness receipt.",
      does_not_prove: "Offline verification requires an independently bootstrapped trust store.",
      updated_at: "2026-12-29T08:00:05.000Z",
      reference_id: "cp-1",
      anchored_through_sequence: 2,
      unanchored_tail_events: 0,
      archive_version_id: "v-worm-001",
      retain_until_date: "2027-03-29T08:00:05.000Z",
      warning: null,
    },
    witness_freshness: {
      state: "CONSISTENT_BUT_OLDER",
      label: "Consistent at tree size 2 (older than latest 5)",
      proves: "Witness verified append-only consistency at tree size 2.",
      does_not_prove: "This checkpoint is older than the latest known tree head.",
      updated_at: "2026-12-29T08:00:06.000Z",
      reference_id: "witness-ext-1",
      trust_domain: "independent_external",
      witnessed_tree_size: 2,
      latest_known_tree_size: 5,
      warning: "Checkpoint tree size (2) is older than latest observed tree size (5).",
    },
    ...overrides,
  };
}

describe("D4: EvidenceAssurancePanel (Five Separate Truths) & EvidencePage integration", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders all five truths separately with keyboard-accessible details and never conflates older/pending/shadow states", () => {
    const truths = makeFiveTruths();
    render(<EvidenceAssurancePanel truths={truths} />);

    // All 5 distinct sections visible without scrolling JSON
    expect(screen.getByText("1. Execution outcome")).toBeTruthy();
    expect(screen.getByText("2. Independent target readback")).toBeTruthy();
    expect(screen.getByText("3. Event-chain integrity")).toBeTruthy();
    expect(screen.getByText("4. External checkpoint anchor")).toBeTruthy();
    expect(screen.getByText("5. Witness freshness & consistency")).toBeTruthy();

    // Shadow-only wording explicit
    expect(screen.getByText("No target writes; read-only preview only")).toBeTruthy();

    // Older checkpoint is explicitly NOT called current
    expect(screen.getByText(/older than latest 5/i)).toBeTruthy();
    expect(screen.getByText(/Checkpoint tree size \(2\) is older than latest observed tree size \(5\)/i)).toBeTruthy();

    // Keyboard-accessible expander reveals pinned archive VersionId & RetainUntilDate
    const detailButtons = screen.getAllByRole("button", { name: /Details/i });
    expect(detailButtons).toHaveLength(5);
    expect(detailButtons[3].getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(detailButtons[3]);
    expect(detailButtons[3].getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("v-worm-001")).toBeTruthy();
    expect(screen.getByText("2027-03-29T08:00:05.000Z")).toBeTruthy();
  });

  it("renders loading, unavailable, error, corrupt chain, fork, and forensic warning states honestly", () => {
    const { rerender } = render(<EvidenceAssurancePanel truths={null} loading={true} />);
    expect(screen.getByText(/Loading authoritative five-truths/i)).toBeTruthy();

    rerender(<EvidenceAssurancePanel truths={null} loading={false} />);
    expect(screen.getByText(/Do not assume readback, checkpointing, or witness verification succeeded/i)).toBeTruthy();

    rerender(
      <EvidenceAssurancePanel
        truths={makeFiveTruths({
          event_chain: {
            state: "INVALID",
            label: "Audit chain corrupted at sequence #2",
            proves: "Stored digests failed verification.",
            does_not_prove: "Not valid evidence.",
            updated_at: null,
            reference_id: "seq:2",
            event_count: 2,
            v2_events: 2,
            legacy_v1_events: 0,
            broken_at_sequence: 2,
            warning: "Digest mismatch at sequence #2",
          },
          witness_freshness: {
            state: "FORK_DETECTED",
            label: "Witness detected equivocation / fork",
            proves: "Witness rejected conflicting root.",
            does_not_prove: "Log consistency is broken.",
            updated_at: null,
            reference_id: "cp-fork",
            trust_domain: "independent_external",
            witnessed_tree_size: 2,
            latest_known_tree_size: 2,
            warning: "Equivocation fork detected",
          },
        })}
        forensicWarning="FORENSIC EXPORT ONLY — DO NOT TREAT AS VERIFIED"
        error="Partial refresh failure"
      />
    );
    expect(screen.getByText(/FORENSIC EXPORT ONLY/i)).toBeTruthy();
    expect(screen.getByText(/Audit chain corrupted at sequence #2/i)).toBeTruthy();
    expect(screen.getByText(/Witness detected equivocation \/ fork/i)).toBeTruthy();
  });

  it("EvidencePage loads batched five-truths status without N+1 calls, downloads server EvidenceBundleV2, and never uploads local files", async () => {
    const session: SessionInfo = {
      authenticated: true,
      id: "aud-1",
      tenant_id: "t-1",
      role: "auditor",
      mfa_verified: false,
      subject: "auditor@acme.test",
    };

    const statusSummary: ProposalEvidenceStatusSummary = {
      proposal_id: "prop-batch-1",
      anchor_status: "ANCHOR_PENDING",
      anchored_through_sequence: 0,
      unanchored_tail_events: 2,
      five_truths: makeFiveTruths({
        external_checkpoint: {
          state: "ANCHOR_PENDING",
          label: "Anchor pending (2 unanchored events)",
          proves: "Queued in transactional outbox.",
          does_not_prove: "Not yet externally anchored.",
          updated_at: "2026-12-29T08:00:01.000Z",
          reference_id: "outbox-1",
          anchored_through_sequence: 0,
          unanchored_tail_events: 2,
          archive_version_id: null,
          retain_until_date: null,
          warning: "External checkpoint anchoring is pending.",
        },
      }),
    };

    const fakeServerBundle: Partial<EvidenceBundleV2> = {
      schema_version: 2,
      export: {
        export_id: "11111111-1111-4111-8111-111111111111",
        exported_at: "2026-12-29T08:00:02.000Z",
        protocol_version: "handrail.evidence-bundle.v2",
        producer: "Handrail",
        integrity_mode: "STANDARD",
      },
      anchor_status: "ANCHOR_PENDING",
      anchored_through_sequence: 0,
      unanchored_tail_events: 2,
      events: [
        {
          id: "e1",
          tenant_id: "t-1",
          aggregate_id: "prop-batch-1",
          sequence: 1,
          hash_version: "v2",
          event_type: "proposal.created",
          actor_id: "ag1",
          actor_role: "agent",
          payload: {},
          prev_hash: null,
          digest: "a".repeat(64),
          occurred_at: "2026-12-29T08:00:00.000Z",
        },
      ],
    };

    const fetchedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === "/v1/change-proposals") {
        return new Response(
          JSON.stringify({
            proposals: [
              {
                id: "prop-batch-1",
                tenant_id: "t-1",
                environment_id: "env-1",
                agent_id: "ag-1",
                action_name: "customer.set_support_tier",
                action_version: 1,
                policy_version: 1,
                mode: "shadow",
                status: "PROPOSED",
                terminal_reason: null,
                decision_source: "policy",
                reconciliation_required: false,
                parameters: { customer_id: "cus_101", support_tier: "priority" },
                request_digest: "req1",
                preview_digest: "prev1",
                target_set_digest: "ts1",
                reason: "test",
                revision: 1,
                expires_at: "2026-12-30T00:00:00.000Z",
                undo_expires_at: null,
                created_at: "2026-12-29T08:00:00.000Z",
                updated_at: "2026-12-29T08:00:00.000Z",
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/v1/evidence/status?proposal_ids=")) {
        return new Response(JSON.stringify({ statuses: { "prop-batch-1": statusSummary } }), { status: 200 });
      }
      if (url === "/v1/change-proposals/prop-batch-1/evidence-bundle") {
        return new Response(JSON.stringify(fakeServerBundle), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    // Stub URL.createObjectURL & link click in jsdom
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:test"),
      revokeObjectURL: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    render(
      <MemoryRouter>
        <EvidencePage session={session} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/ANCHOR PENDING \(2\)/i)).toBeTruthy();
    });

    // Verify batched status call (zero per-proposal N+1 calls!)
    expect(fetchedUrls.filter((u) => u.startsWith("/v1/evidence/status"))).toHaveLength(1);
    expect(fetchedUrls.filter((u) => u === "/v1/change-proposals/prop-batch-1")).toHaveLength(0);

    // Offline CLI commands use public-key --trust-store (NEVER --hmac-secret-file)
    expect(screen.getAllByText(/--trust-store handrail-evidence-trust\.json/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText(/--hmac-secret-file/i)).toBeNull();

    // Download calls server-side /v1/change-proposals/:id/evidence-bundle and discloses ANCHOR_PENDING
    fireEvent.click(screen.getByRole("button", { name: /Download bundle/i }));
    await waitFor(() => {
      expect(screen.getByText(/VALID_UNANCHORED \/ ANCHOR_PENDING/i)).toBeTruthy();
    });
    expect(fetchedUrls).toContain("/v1/change-proposals/prop-batch-1/evidence-bundle");

    // Expand 5 truths panel directly on EvidencePage
    fireEvent.click(screen.getByRole("button", { name: "5 truths" }));
    expect(screen.getByText("Evidence Assurance — Five Separate Truths")).toBeTruthy();
  });
});
