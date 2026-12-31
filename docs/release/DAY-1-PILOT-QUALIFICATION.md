# Day 1 pilot qualification — candidate-only

Baseline: `ea42b394cf38dcb514307df3a27656ba18d32e3c24a22d8a6001371ae901e825`. Do not merge `main`, close the existing PRs, or connect customer data. Gate G7 remains disabled. A local synthetic pass does not qualify D5 or G6.

## CI acceptance

- Trigger the 14 jobs on the exact final candidate SHA; do not accept an older green run.
- Validate fail-closed split Compose config for Control Plane, Edge, and Evidence. Build and scan five unique runtime images (API, Web, Edge, Workers, Checkpoint). Witness uses the same Checkpoint image with its separate entrypoint; syntax-check both executable entrypoints and record image IDs. Live service health is still a separate assertion.
- Produce five CycloneDX SBOMs and five Trivy image reports. HIGH/CRITICAL findings, including unpatched ones, fail the gate. Remediate rather than relaxing exclusions. Retain Gitleaks and Terraform/source misconfiguration checks. Archive evidence.
- Verify PG16 RLS under NOBYPASSRLS, MySQL, 20-table restore, browser OIDC and smoke rehearsal remotely.

## Synthetic demo acceptance

Run `pnpm -r build`, then `pnpm demo:live --smoke-exit` three times, and `pnpm demo:live` for the manual walkthrough. Use the local loopback URL printed by the runner. Synthetic OIDC is not a real partner IdP. In shadow mode, proposals stay PROPOSED after preview; the no-op is an audit event, not a synthetic status. The legacy `policy_deny` trigger exercises ZERO_MATCH (invalid target); it is honestly marked FAILED, not policy REJECTED. The selected action has no write authority in shadow mode. In the disposable synthetic execution environment only, demonstrate approval, stale rejection (0 receipts), and lost acknowledgement (1 receipt). Verify the unanchored evidence bundle (exit 2) and tampered bundle (exit 1). Do not imply AWS anchoring.

## D5 open blockers — before any live qualification

The former D5 script checked KMS RAW verification, archive write/readback, HTTP 403, and witness fork rejection; it omitted two documented proofs. It now explicitly reports partial/not qualified and returns non-zero after incomplete live checks. No real AWS qualification was run for this change.

- D5-3 control: use a tightly scoped test principal with authenticated, permitted delete of an unlocked disposable synthetic version in a controlled test environment; check the locked version deletion rejection and pin/check version metadata after the attempt. Do not weaken production permissions, alter retention, or use customer objects.
- D5-5: write a second synthetic version at the same test key; retrieve the original by the recorded VersionId, verify digest, retention mode and retain-until date; prove neither overwrite nor latest-version substitution changes the pinned evidence. Use isolated test keys and approved retention/cost.
- D5-6: verify trail event selectors AND actual S3 object-level data events for the qualification object/version, principal and operations. Archive redacted proof with a bounded polling timeout; missing events fail the gate.
- Independently verify genuine KMS signatures, witness receipts and actual trust domain; do not label a co-located witness externally independent. Complete PITR/RTO/RPO and cloud alert tests separately.
- Only change the report's verdict after the remaining checks have automated positive/negative tests and pass against authorized two-account staging. G6 still requires partner OIDC, least-privilege read-only PostgreSQL, outbound-only Edge, out-of-band trust pin, and written pre-ingestion sign-off.
