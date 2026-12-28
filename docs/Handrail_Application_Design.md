# Handrail Application and Experience Design

> This is the original UX specification. The [093372c release record](releases/093372c/release.md) records which operator screens and journeys were exercised in the current console.

**Design specification | 21 December 2026 | Proposed design; no screens implemented**

## 1. Product surfaces
Handrail has three connected surfaces: the customer-hosted execution service that enforces policy, a browser-based operator console for administrators and reviewers, and an SDK/API for developers integrating agents. A Windows/macOS desktop operator client is a later optional surface, not the agent execution service. It uses the same API and privileges as the browser. Headless deployment remains possible; no desktop app is needed to enforce controls. Future CLI and MCP transports are integrations, not alternate authority models.

The first-screen message should answer: which environment am I looking at, is execution stopped, what needs review, and what is unresolved? Use a restrained neutral interface, clear typography, visible status text and compact data density. Design references such as Claude Code illustrate a desktop application form factor, not a mandate to copy another product or create a chat interface. The application is an operational control room rather than a generic AI chat box.

## 2. Personas and tasks
| Persona | Primary job | Entry point | Authority |
| --- | --- | --- | --- |
| Platform admin | Install service, configure system and agent, enable shadow | Setup and environments | Configure and stop, subject to role |
| Developer | Integrate agent and understand rejected actions | Developer page and SDK | Submit and inspect permitted actions |
| Operations approver | Review exactly what will change | Approval inbox | Approve or reject only authorized scope |
| Incident operator | Stop dispatch and resolve ambiguity | Overview and reconciliation | Stop, investigate, propose recovery |
| Security auditor | Inspect identity, policy and evidence | Action record and export | Read-only within assigned scope |

## 3. Information architecture
Primary navigation: Overview; Approvals; Actions; Policies; Systems; Agents; Evaluations; Evidence; Settings. Top bar always shows organization, environment, LIVE/SHADOW label, connection status, current user and authorized stop control. Navigation items remain discoverable but show explicit permission messages when access is restricted. Environment names and mode are repeated in confirmation dialogs. A badge alone cannot carry a safety-critical state.

## 4. User journey: from installation to first review
1. Admin installs customer-hosted service and sets up authenticated access; an environment health page lists dependencies without exposing secrets.
2. Admin registers a target and a reviewed operation; a permissions checklist asks the customer to confirm agent write bypass has been removed. Connectivity does not prove that claim.
3. Admin registers an agent, scopes identity and copies an SDK example. Credentials are displayed once via a secure workflow, not put into screenshots or action logs.
4. Admin selects shadow mode. Developer submits a typed proposal. Console shows a hypothetical diff and policy decision, and explicitly shows no write was attempted.
5. Customer reviews the 30-day shadow report. A separately authorized live extension requires customer approval and the readiness checklist; the pilot need not transition to live.
6. In an approved live environment, an action requiring review appears in Approvals. Human examines the exact request, confirms the authenticated identity, and approves or rejects. Server revalidates before dispatch.
7. Action detail shows actual progress, target readback and verified, failed or reconciliation-required result. Operator exports permitted evidence and follows a recovery runbook if needed.

## 5. Journey map

```mermaid
flowchart TD
    A[Set up target and agent] --> B[Run shadow proposals]
    B --> C[Review 30-day report]
    C --> D{Authorize separate live phase}
    D -->|No| E[Stop or extend shadow]
    D -->|Yes| F[Review and execute action]
    F --> G[Verified]
    F --> H[Reconciliation required]
```

## 6. Screen specifications
### Overview
Header contains environment and stop state. The first row lists pending approvals, unresolved actions and connector health with textual labels and last observed time. Below are recent actions and a clear explanation of their state. Stop control opens a confirmation showing scope and the fact that already-dispatched actions may finish. An offline banner displays the last successful refresh; stale data must not look current. Empty view links to the setup checklist.

### Approval inbox
A dense filterable table shows requested time, operation, resource, agent, environment, policy result and expiry. Sort by expiry but never auto-approve. Filters for pending, expired and decided do not hide unresolved actions elsewhere. The detail panel contains current value, proposed value, source of snapshot, version, policy reason, requester, approved role, expiration and effect on the target. Approve, reject and cancel are clearly differentiated; disabled actions explain why. A second confirmation summarizes the exact action. Keyboard focus returns to the triggering row after completion.

### Action detail
The top status band uses both text and icon: received, shadow, awaiting approval, ready, dispatching, verified, failed, reconciliation required or cancelled. A readback card separates target acknowledgement from independently observed state and includes timestamps and version. Timeline records policy, reviewer, dispatch and recovery in chronological order. A diff panel presents text labels and before/after, with a redaction indicator. The receipt panel identifies checkpoint coverage, omissions and export permissions. An unresolved action displays a next-step runbook and never uses a green success indicator.

### Policy and simulation
List policy versions, status, author, publication time, digest and expiry. Editor is limited to validated typed fields for the pilot; reject unknown syntax with precise errors. Offer fixture simulation before publication with no side effects; show whether pending approvals become invalid. Publishing is an authenticated admin action, with reason and audit event. A read-only sample YAML is not proof that the evaluator exists.

### Systems and agents
Systems page lists owner, environment, operation allowlist, connection state, credential reference and last assessed permissions. Health check details differentiate connected from permission-verified. Agent page lists identity, scope, creation/revocation times and known direct-access exceptions. Secret material is shown only at issuance if technically necessary and is never retrievable as plaintext from the UI. Revocation warns that in-flight effects may still complete.

### Evaluation and evidence
Evaluation page lets an engineer run a versioned fixture suite, displays fixture version, target type, expected versus observed decision, confusion counts and test environment. Clearly label shadow, simulated and live execution. Evidence page provides authorized search, receipt previews and export; it explains chain anchoring, unanchored tail and integrity status without claiming immutability from a local hash chain.

### Settings and incident controls
Users and role mappings, environment mode, retention configuration, secret references, stop controls and operational contacts are grouped by task. All changes show actor, reason and effects. Resume requires privileged authority and an explicit reason. Display whether the worker has acknowledged the stopped state and which actions were already in flight.

## 7. Desktop experience
A future desktop app offers the same approvals, unresolved-action notifications, action details and stop control, with organization and environment always visible. It connects to the customer Handrail service over authenticated TLS. On Windows/macOS it should install with signed binaries and managed update settings; use OS credential storage for short-lived session material. The app never stores target DB credentials. Native notifications contain minimal non-sensitive information and open the authenticated review screen; clicking a notification is not approval. Lock-screen privacy settings, deep-link validation, session expiry, offline stale-state banners and device logout must be designed and tested. A local background service or OS control is not required. Package formats, platform signing accounts, enterprise deployment and update channel remain decisions.

## 8. Interaction states and UX contracts
| State | Required wording | Allowed action |
| --- | --- | --- |
| Shadow | Simulation; no write attempted | Inspect hypothetical diff |
| Awaiting approval | Waiting for authorized reviewer; expiry shown | Approve or reject only if authorized |
| Dispatching | Sent or in progress; effect not yet verified | View timeline; cancellation may no longer be possible |
| Verified | Target ledger and postcondition checked at timestamp | Export evidence, submit separate recovery if supported |
| Reconciliation required | Outcome cannot yet be determined | Investigate, stop and follow runbook |
| Stopped | New dispatch paused; in-flight operations may complete | Authorized resume after explicit confirmation |
| Disconnected | Last update timestamp and no implied current state | Retry or consult operational runbook |

Use textual labels and icons in addition to color, proper contrast, keyboard navigation, visible focus, semantic landmarks and screen-reader labels. Tables must remain usable at 200% zoom and narrow window sizes; long IDs must have accessible copy controls. Do not disable scrolling during a critical confirmation. Announce asynchronous status changes without disrupting a reviewer.

## 9. Design system and layouts
Use a neutral light-first UI with a dark text palette, one restrained accent for navigation, and distinct status colors supported by explicit labels. Typography uses a system sans-serif for interface text and a monospaced face for IDs, versions and code. Define spacing on a 4/8 px scale, clear focus rings and consistent 44 px touch targets where practical. Default desktop canvas uses left navigation, top environment bar and responsive main content; smaller screens collapse navigation and use stacked panels. The app is primarily desktop-oriented, but read-only review should remain functional on mobile browsers. Avoid unsupported density requirements: validate with at least five real operators when available.

## 10. Security-sensitive interaction details
Approval review loads authoritative details from the server, displays resource version and digest identifier, and submits only the decision and action reference; the server recomputes and checks binding. A changed version displays an explicit conflict and removes the approval affordance. Session expiry closes privileged actions and requires reauthentication. Keyboard shortcuts cannot approve or stop without accessible confirmation. External links are validated, export permission is rechecked, and no sensitive data enters notification text by default. Avoid storing sensitive full diffs in browser local storage.

## 11. Design validation and delivery
P0: responsive browser wireframes, documented component states, accessible review flow, production-like API integration and demo. P1: desktop prototype and signing/update evaluation. Before release, perform five representative task tests if feasible: identify environment, distinguish shadow from live, reject a proposal, handle a stale approval, and locate reconciliation instructions. Record task completion and error rates; do not invent results. The product is ready for a visual design phase after brand and operating-system deployment constraints are decided.
