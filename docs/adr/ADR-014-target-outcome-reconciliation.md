# ADR-014 — Target Outcome Reconciliation After Uncertain Execution

**Status:** Reconstructed draft for review and ratification  
**Date:** 2026-12-28  
**Decision owners:** Handrail architecture owner, Control Plane owner, Edge/runtime owner, and pilot security owner  
**Applies to:** The controlled execution lifecycle for `APPLY` and `UNDO` operations  
**Safety boundary:** Partner environments remain shadow-only. Gate G7 remains disabled.

> This document reconstructs the reconciliation decision from the current PR-B code, tests, and product safety rules. It was not recovered as an existing accepted ADR. It must be reviewed and ratified by the decision owners before it is treated as an approved architecture decision.

## 1. Context

A customer-target operation can commit even when the Edge process does not receive, persist, or return the acknowledgement. A network break, process termination, timeout, or lost response can therefore leave the Control Plane unable to distinguish “not applied” from “applied but acknowledgement lost”.

Treating every timeout as failure and retrying a mutation can duplicate a business effect. Treating a timeout as success can falsely report completion. The system needs an explicit uncertain state and a recovery path based on target-side evidence.

Handrail also has to distinguish two different kinds of reconciliation:

1. **Automated Edge receipt reconciliation.** The Edge reads the target's durable receipt ledger to establish whether an operation or compensation committed.
2. **Operator attestation reconciliation.** An authorized human records a resolution after inspecting target evidence. This records an accountable human decision; it is not an automated query of the customer's database by the Control Plane.

These paths must not be conflated in product language, evidence, or release qualification.

## 2. Decision

### 2.1 Treat post-dispatch uncertainty as a first-class outcome

Once APPLY has been dispatched, an exception or lost acknowledgement is not automatically a definite failure. The Edge returns `RECONCILIATION_REQUIRED` when it cannot safely establish a definite result after dispatch.

The system must not blindly issue a second target mutation just because the first acknowledgement was lost.

### 2.2 Bind execution to the exact approved operation

Before an APPLY can reach the target, the Edge verifies the signed approval artifact and its expiry. It verifies that the artifact is bound to the assigned proposal, tenant, environment, action/version, request digest, policy version, target-set digest, and approved preview digest.

A mismatch, expired artifact, changed target set, or changed row-value preview is rejected or marked stale before a new target write is issued.

### 2.3 Read the target receipt before attempting a repeated mutation

For an APPLY, the Edge first asks the target adapter for a receipt matching the proposal identifier, operation (apply), and request digest.

- When a matching receipt exists, the Edge returns the existing result rather than issuing the mutation again.
- When no receipt exists, the Edge obtains a fresh preview and compares the target-set and preview digests to the approved values.
- Any material drift is treated as stale; the approved operation is not silently reinterpreted against new target state.
- Only after those checks does the Edge prepare the encrypted undo preimage and invoke the adapter's APPLY operation.

The equivalent UNDO path checks for an existing undo receipt before attempting another compensation.

### 2.4 Preserve compensation material before dispatch

The Edge stores the encrypted preimage before the target transaction is dispatched. If the target commits but the Edge loses the response, the preimage remains available for a later conditional compensation, subject to the configured undo window and target-state checks.

The preimage is not permission to overwrite later customer changes. Conditional UNDO must compare the current target values with the values Handrail applied and block when those values have subsequently changed.

### 2.5 Automated reconciliation checks UNDO receipt before APPLY receipt

For a RECONCILE assignment, the Edge checks for an UNDO receipt first. This matters when the proposal was in an undo-pending state: a committed compensation must not be mistaken for the original APPLY.

If no UNDO receipt exists, the Edge checks for the APPLY receipt. A found receipt determines the corresponding outcome. If neither receipt exists, the Edge reports that no target execution receipt was found; it does not infer success from the absence of an HTTP error.

### 2.6 Operator resolution is an explicitly attributed attestation

The Control Plane operator reconciliation endpoint is restricted to security_admin or org_owner and uses an atomic proposal transition with the expected revision. It records:

- the selected resolution,
- the operator's attestation,
- the optional supplied receipt identifier,
- the actor identity and role,
- the event timestamp.

This endpoint currently records the human attestation; it does **not** itself open a customer database connection or independently fetch/verify a target receipt. The UI must therefore ask the operator to confirm that target receipt evidence was checked, and exported evidence must retain the attestation as a human-originated event rather than representing it as a machine-verified receipt.

### 2.7 Keep the customer target boundary at the Edge

The Control Plane does not receive customer database credentials. Target receipt lookup, preimage persistence, fresh preview, APPLY, UNDO, and target readback are performed by the customer-side Edge and its configured target adapter.

A plan, billing entitlement, role, SDK token, or model response cannot enable customer writes. Gate G7 remains a separate signed launch decision.

## 3. Execution and recovery sequence

```mermaid
flowchart TD
    A[Approved proposal and signed artifact] --> B[Edge validates artifact, expiry and exact bindings]
    B --> C[Read target receipt for proposal + APPLY + request digest]
    C -->|Receipt exists| R[Return existing receipt / result]
    C -->|No receipt| D[Fresh target preview]
    D --> E{Target set and preview still match?}
    E -->|No| S[STALE — no new target write]
    E -->|Yes| F[Persist encrypted undo preimage]
    F --> G[Dispatch target APPLY]
    G --> H{Edge receives definite outcome?}
    H -->|Applied + receipt| I[Return APPLIED with receipt]
    H -->|Definite stale/failure| J[Return the definite outcome]
    H -->|Lost response / uncertain exception| U[RECONCILIATION_REQUIRED]
    U --> K[Retry/reconcile by reading durable target receipts]
    K --> C
```

For UNDO and reconciliation, the Edge checks the undo receipt before the apply receipt so a committed compensation is resolved as UNDONE rather than APPLIED.

## 4. Required invariants

| Invariant | Required behaviour |
| --- | --- |
| Exact approval binding | A signed approval must match the proposal, tenant, environment, action/version, request digest, policy version, target set, preview, and expiry. |
| Freshness | The Edge previews the target again immediately before APPLY and rejects drift as stale. |
| Receipt-first recovery | The Edge looks for the durable operation receipt before retrying the same operation. |
| No blind retries | An uncertain acknowledgement cannot by itself authorize another target mutation. |
| Preimage durability | Encrypted preimage is persisted before the target APPLY is dispatched. |
| Conditional compensation | UNDO never overwrites target values that changed after Handrail's APPLY. |
| Lease fencing | Late or superseded worker completions must not be allowed to override the current lease epoch/state. |
| Attribution | Operator resolution is recorded with actor, role, attestation, optional receipt reference, and atomic state transition. |
| Tenant isolation | Receipt lookup and all proposal/evidence operations remain tenant-scoped. |
| Authority separation | Billing and model output never grant execution authority; Gate G7 is independent. |

## 5. Guarantees and non-guarantees

### Guarantees supported by the current implementation and tests

- The Edge checks for an existing target receipt before repeating APPLY or UNDO.
- The Edge verifies the exact signed approval bindings and re-previews the target before APPLY.
- The encrypted preimage is stored before APPLY is dispatched.
- The Edge can report RECONCILIATION_REQUIRED after a target commit whose response was lost.
- The T19 regression test simulates loss of the Edge response after target commit, confirms the preimage remains, retries the same assignment, and checks that the durable receipt recovers the result without changing the target value a second time.
- The current Control Plane operator reconciliation path records an atomic, role-checked, human-attributed resolution event.

### Explicit non-guarantees

- Do not describe the system as providing universal exactly-once execution across arbitrary customer databases or external side effects. The tested behaviour depends on a target adapter with durable receipt semantics for the supported operation.
- A matching HTTP response alone is not proof of a business effect; target-side receipt and readback are the relevant evidence.
- A manual operator attestation is not equivalent to an independently machine-verified target receipt.
- The existence of a target receipt does not make arbitrary later target edits safe to overwrite.
- The current portable browser evidence bundle does not include an independently supplied checkpoint anchor. A local hash chain and manifest do not prevent privileged rewriting or truncation of an unanchored tail.

## 6. Evidence and implementation references

| Evidence | What it demonstrates |
| --- | --- |
| `packages/edge-gateway/src/gateway.ts` | Signed artifact checks, receipt-first APPLY/UNDO, fresh preview comparison, preimage persistence, and receipt-based RECONCILE path. |
| `packages/edge-gateway/tests/edge-gateway.test.ts` — T19 | A target commit followed by lost Edge response returns RECONCILIATION_REQUIRED; the preimage remains; repeating the assignment recovers from the durable receipt. |
| `packages/proposal-domain/src/service.ts` — `reconcileProposal` | Human reconciliation requires security_admin/org_owner and records an atomic operator-attestation event. |
| `apps/control-plane-api/src/routes/proposals.ts` | Human-session route boundary for operator proposal reconciliation. |
| `packages/evidence/src/index.ts` | Hash-chain and checkpoint primitives, with explicit disclosure of unanchored-tail limitations. |
| `apps/web/src/lib/evidenceBundle.ts` | Portable manifest verification; browser report currently labels checkpoint status `not_provided`. |

## 7. Consequences and follow-up work

1. Keep receipt semantics as part of every supported target adapter's contract and test commit-plus-lost-response recovery for each adapter/operation pair.
2. Keep proposal state, receipt identity, request digest, and lease epoch linked in operational traces so recovery is diagnosable.
3. Preserve distinct machine receipt evidence and human attestation evidence in the audit timeline and exports.
4. Before production evidence claims are upgraded, implement and qualify externally controlled checkpoint anchoring (for example, independently controlled WORM/object-lock storage with a protected signing key), checkpoint verification in the offline verifier, and server-side signed exports. These remain deferred work, not a property of the current browser bundle.
5. Do not enable customer target writes through this ADR. G7 remains disabled and requires its own signed approval and qualification.

## 8. Ratification checklist

- [ ] Control Plane owner reviews the operator-attestation boundary in `2.6.
- [ ] Edge/runtime owner confirms receipt semantics for every production-supported target adapter.
- [ ] Security owner reviews receipt retention, preimage retention, tenant isolation, and independent checkpoint controls.
- [ ] Pilot owner confirms that partner environments remain read-only and G7 disabled.
- [ ] Decision owners approve this reconstructed draft and update the status from draft to accepted with a dated record.
