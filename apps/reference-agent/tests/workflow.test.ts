import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { HandrailClient } from "@handrail/sdk";
import { ProposalWorkflowEngine, SqliteWorkflowCheckpointer } from "../src/index.js";

describe("@handrail/reference-agent checkpointed workflow", () => {
  const tmpDir = resolve(import.meta.dirname, "../.tmp");
  const dbPath = resolve(tmpDir, `${randomUUID()}.sqlite`);

  afterEach(() => {
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(`${dbPath}${suffix}`, { force: true });
      } catch {
        // ignore
      }
    }
  });

  it("pauses at human review, resumes across checkpointer restart with same idempotency_key, and halts cleanly on terminal states", async () => {
    mkdirSync(tmpDir, { recursive: true });
    let proposalCount = 0;
    let currentStatus = "PENDING_REVIEW";
    const proposalId = "22222222-2222-4222-8222-222222222222";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/change-proposals") && init?.method === "POST") {
        proposalCount += 1;
        return new Response(
          JSON.stringify({ proposal_id: proposalId, status: "PROPOSED", request_digest: "d1", duplicate: false }),
          { status: 202, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith(`/v1/change-proposals/${proposalId}`) && init?.method === "GET") {
        return new Response(
          JSON.stringify({
            proposal: {
              id: proposalId,
              tenant_id: "t1",
              environment_id: "e1",
              action_name: "customer.set_support_tier",
              action_version: 1,
              policy_version: 1,
              mode: "live",
              status: currentStatus,
              terminal_reason: currentStatus === "REJECTED" ? "human_rejected" : null,
              decision_source: null,
              reconciliation_required: false,
              request_digest: "d1",
              preview_digest: "p1",
              target_set_digest: "ts1",
              revision: 1,
              expires_at: "2026-12-26T10:00:00Z",
              undo_expires_at: null,
              created_at: "2026-12-25T10:00:00Z",
              updated_at: "2026-12-25T10:00:00Z",
            },
            snapshot: null,
            approval: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith(`/v1/change-proposals/${proposalId}/apply`) && init?.method === "POST") {
        currentStatus = "APPLIED";
        return new Response(JSON.stringify({ proposal_id: proposalId, status: "APPLYING" }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    };

    const client = new HandrailClient({ baseUrl: "http://mock.handrail.local", token: "hr_ag_k_1", fetchImpl: mockFetch });
    const cp1 = new SqliteWorkflowCheckpointer(dbPath);
    const engine1 = new ProposalWorkflowEngine(client, cp1);

    const step1 = await engine1.startFromIntent({
      threadId: "thread-t16",
      idempotencyKey: "wf-t16-key",
      intent: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        rationale: "Upgrade customer",
        mode: "live",
      },
    });
    expect(step1.outcome).toBe("INTERRUPTED_AWAITING_REVIEW");
    expect(step1.proposalId).toBe(proposalId);
    expect(proposalCount).toBe(1);
    cp1.close();

    // Reviewer rejects externally or approves externally -> test approve + apply after process restart!
    currentStatus = "APPROVED";
    const cp2 = new SqliteWorkflowCheckpointer(dbPath);
    const engine2 = new ProposalWorkflowEngine(client, cp2);
    const step2 = await engine2.resume("thread-t16");
    expect(step2.outcome).toBe("APPLY_DISPATCHED");
    expect(step2.proposalId).toBe(proposalId);
    expect(step2.idempotencyKey).toBe("wf-t16-key");
    expect(proposalCount).toBe(1); // NEVER created a duplicate proposal on resume

    // Edge marks APPLIED -> resume halts cleanly
    const step3 = await engine2.resume("thread-t16");
    expect(step3.outcome).toBe("APPLIED");
    expect(step3.proposalStatus).toBe("APPLIED");

    // Repeated resume remains halted cleanly
    const step4 = await engine2.resume("thread-t16");
    expect(step4.outcome).toBe("HALTED_TERMINAL");
    cp2.close();
  });

  it("halts immediately when reviewer rejects proposal without retrying", async () => {
    const proposalId = "33333333-3333-4333-8333-333333333333";
    let status = "PENDING_REVIEW";
    let applyCalled = false;

    const client = new HandrailClient({
      baseUrl: "http://mock.handrail.local",
      token: "hr_ag_k_1",
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/v1/change-proposals") && init?.method === "POST") {
          return new Response(
            JSON.stringify({ proposal_id: proposalId, status: "PROPOSED", request_digest: "d", duplicate: false }),
            { status: 202 }
          );
        }
        if (url.endsWith(`/v1/change-proposals/${proposalId}/apply`)) {
          applyCalled = true;
        }
        return new Response(
          JSON.stringify({
            proposal: {
              id: proposalId,
              tenant_id: "t1",
              environment_id: "e1",
              action_name: "customer.set_support_tier",
              action_version: 1,
              policy_version: 1,
              mode: "live",
              status,
              terminal_reason: status === "REJECTED" ? "human_rejected" : null,
              decision_source: null,
              reconciliation_required: false,
              request_digest: "d",
              preview_digest: "p",
              target_set_digest: "ts",
              revision: 1,
              expires_at: "2026-12-26T10:00:00Z",
              undo_expires_at: null,
              created_at: "2026-12-25T10:00:00Z",
              updated_at: "2026-12-25T10:00:00Z",
            },
            snapshot: null,
            approval: null,
          }),
          { status: 200 }
        );
      },
    });

    const cp = new SqliteWorkflowCheckpointer(":memory:");
    const engine = new ProposalWorkflowEngine(client, cp);
    const s1 = await engine.startFromIntent({
      threadId: "thread-reject",
      intent: {
        action_name: "customer.set_support_tier",
        environment: "staging",
        parameters: { customer_id: "cus_101", support_tier: "priority" },
        rationale: "test",
        mode: "live",
      },
    });
    expect(s1.outcome).toBe("INTERRUPTED_AWAITING_REVIEW");

    status = "REJECTED";
    const s2 = await engine.resume("thread-reject");
    expect(s2.outcome).toBe("HALTED_TERMINAL");
    expect(s2.proposalStatus).toBe("REJECTED");
    expect(applyCalled).toBe(false);
    cp.close();
  });
});
