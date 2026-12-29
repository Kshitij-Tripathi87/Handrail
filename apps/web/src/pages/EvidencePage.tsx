import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileCheck2,
  FileText,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Upload,
} from "lucide-react";
import type { ProposalEvidenceStatusSummary } from "@handrail/contracts";
import { consoleApi, ConsoleApiError, type ProposalSummary, type SessionInfo } from "../api";
import { CopyExample } from "../components/CopyExample";
import { EvidenceAssurancePanel } from "../components/evidence/EvidenceAssurancePanel";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  triggerJsonDownload,
  verifyEvidenceBundleInBrowser,
  type BrowserVerificationReport,
} from "../lib/evidenceBundle";
import { hasAnyRole } from "../lib/rbac";

function compactAnchorChip(summary: ProposalEvidenceStatusSummary | undefined): {
  text: string;
  cls: string;
} {
  if (!summary) {
    return { text: "Status unavailable", cls: "bg-slate-100 text-slate-600 border-slate-200" };
  }
  const cp = summary.five_truths.external_checkpoint;
  const wit = summary.five_truths.witness_freshness;
  if (summary.five_truths.event_chain.state === "INVALID" || cp.state === "INVALID") {
    return { text: "INVALID CHAIN / FORK", cls: "bg-rose-100 text-rose-900 border-rose-300" };
  }
  if (cp.state === "ANCHORED" && cp.unanchored_tail_events === 0 && wit.state === "CONSISTENT_CURRENT") {
    return { text: `ANCHORED (${wit.trust_domain ?? "witnessed"})`, cls: "bg-emerald-100 text-emerald-950 border-emerald-200" };
  }
  if (cp.state === "ANCHORED") {
    return {
      text:
        cp.unanchored_tail_events > 0
          ? `ANCHORED + ${cp.unanchored_tail_events} tail`
          : `ANCHORED (${wit.state})`,
      cls: "bg-amber-100 text-amber-950 border-amber-300",
    };
  }
  if (cp.state === "ARCHIVED") {
    return { text: "ARCHIVED (UNWITNESSED)", cls: "bg-amber-100 text-amber-950 border-amber-300" };
  }
  if (cp.state === "ANCHOR_PENDING") {
    return { text: `ANCHOR PENDING (${cp.unanchored_tail_events})`, cls: "bg-sky-100 text-sky-950 border-sky-200" };
  }
  if (cp.state === "SIGN_FAILED" || cp.state === "ARCHIVE_FAILED") {
    return { text: cp.state, cls: "bg-rose-100 text-rose-900 border-rose-300" };
  }
  return { text: `${cp.state} (${cp.unanchored_tail_events} unanchored)`, cls: "bg-slate-100 text-slate-700 border-slate-300" };
}

export function EvidencePage({ session }: { session: SessionInfo | null }) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [statusesById, setStatusesById] = useState<Record<string, ProposalEvidenceStatusSummary>>({});
  const [statusBatchError, setStatusBatchError] = useState<string | null>(null);
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<"jsonl" | "csv" | null>(null);
  const [previewText, setPreviewText] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const [bundleFileName, setBundleFileName] = useState<string | null>(null);
  const [bundleRawText, setBundleRawText] = useState<string | null>(null);
  const [trustStoreFileName, setTrustStoreFileName] = useState<string | null>(null);
  const [trustStoreRawText, setTrustStoreRawText] = useState<string | null>(null);
  const [verifyReport, setVerifyReport] = useState<BrowserVerificationReport | null>(null);

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadProposals = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setStatusBatchError(null);
    try {
      const res = await consoleApi.listProposals();
      const list = Array.isArray(res?.proposals) ? res.proposals : [];
      setProposals(list);
      setErr(null);

      const batchIds = list.slice(0, 15).map((p) => p.id);
      if (batchIds.length > 0) {
        try {
          const statusRes = await consoleApi.getEvidenceStatusBatch(batchIds);
          setStatusesById(statusRes?.statuses ?? {});
        } catch (se: unknown) {
          setStatusesById({});
          setStatusBatchError(
            se instanceof ConsoleApiError
              ? `[${se.code}] ${se.message}`
              : "Server evidence assurance status endpoint unavailable."
          );
        }
      } else {
        setStatusesById({});
      }
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Failed to load proposals");
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void loadProposals();
  }, [loadProposals]);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Evidence &amp; Audit Exports</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const canExportAudit = hasAnyRole(session, "auditor", "security_admin", "org_owner");
  const sampleProposalId = proposals[0]?.id ?? "<proposal-id>";
  const selectedStatus = selectedProposalId ? statusesById[selectedProposalId] ?? null : null;

  const handleDownloadProposalBundle = async (proposalId: string) => {
    setDownloadingId(proposalId);
    setErr(null);
    setMsg(null);
    try {
      const bundle = await consoleApi.getEvidenceBundle(proposalId);
      const filename = `handrail-evidence-${proposalId}.json`;
      triggerJsonDownload(filename, bundle);
      if (bundle.export.integrity_mode === "INVALID_FORENSIC_ONLY") {
        setMsg(`WARNING: Downloaded INVALID_FORENSIC_ONLY bundle ${filename}. Do not treat as verified evidence.`);
      } else if (bundle.anchor_status === "ANCHORED" && bundle.unanchored_tail_events === 0) {
        setMsg(
          `Downloaded server-built EvidenceBundleV2 ${filename} (${bundle.events.length} events, externally ANCHORED).`
        );
      } else {
        setMsg(
          `Downloaded server-built EvidenceBundleV2 ${filename} (${bundle.events.length} events — VALID_UNANCHORED / ${bundle.anchor_status}; ${bundle.unanchored_tail_events} unanchored tail event(s)).`
        );
      }
    } catch (e: unknown) {
      setErr(
        e instanceof ConsoleApiError
          ? `[${e.code}] ${e.message}`
          : e instanceof Error
            ? e.message
            : "Failed to download server evidence bundle"
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const runExport = async (fmt: "jsonl" | "csv") => {
    setExportBusy(fmt);
    setErr(null);
    setMsg(null);
    try {
      const body = await consoleApi.exportAudit(fmt);
      const dateTag = new Date().toISOString().slice(0, 10);
      const filename = `handrail-audit-${session.tenant_id.slice(0, 8)}-${dateTag}.${fmt}`;
      triggerJsonDownload(filename, body);
      setPreviewText(body);
      setMsg(
        `Downloaded tenant-scoped redacted audit export (${filename}). Tenant-wide raw exports do not attach per-aggregate Merkle proofs; use per-proposal EvidenceBundleV2 for anchored verification.`
      );
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Export failed");
    } finally {
      setExportBusy(null);
    }
  };

  const runLocalBrowserVerify = async (bundleText: string | null, trustText: string | null) => {
    if (!bundleText) return;
    const report = await verifyEvidenceBundleInBrowser(bundleText, {
      trustStoreJson: trustText ?? undefined,
    });
    setVerifyReport(report);
  };

  const handleVerifyBundleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBundleFileName(file.name);
    const text = await file.text();
    setBundleRawText(text);
    await runLocalBrowserVerify(text, trustStoreRawText);
  };

  const handleVerifyTrustStoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setTrustStoreFileName(file.name);
    const text = await file.text();
    setTrustStoreRawText(text);
    await runLocalBrowserVerify(bundleRawText, text);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <FileText className="w-5 h-5 text-[#0b5cad]" aria-hidden="true" />
            Evidence &amp; Audit Exports
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
            Download server-built EvidenceBundleV2 archives containing five independent assurance dimensions and verify
            proofs offline using public keys only.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadProposals()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          Refresh evidence status
        </button>
      </div>

      {/* Explicit Verification Boundary Disclosure */}
      <section className="rounded-lg border border-sky-200 bg-sky-50/70 p-4 space-y-1.5 text-xs text-sky-950">
        <div className="font-semibold flex items-center gap-1.5">
          <ShieldAlert className="w-4 h-4 text-sky-800 shrink-0" aria-hidden="true" />
          Verification Boundary &amp; Public-Key Trust Bootstrap
        </div>
        <p className="leading-relaxed">
          Per-proposal <strong>EvidenceBundleV2</strong> downloads are built deterministically by the server from
          persisted D1/D2 records (event chain, privacy leaf commitment opening, Ed25519 Signed Tree Head, RFC 9162
          Merkle inclusion proof, version-pinned S3 Object Lock archive reference, and Witness receipt). Embedded key
          histories are informational only — offline verification requires an{" "}
          <strong>independently trusted Trust Store</strong> and pinned root fingerprint (no shared HMAC secrets).
          Target credentials, bearer tokens, and suppressed PII columns are never included.
        </p>
      </section>

      <div aria-live="polite" className="space-y-2">
        {msg && (
          <div role="status" className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
            {msg}
          </div>
        )}
        {err && (
          <div role="alert" className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {err}
          </div>
        )}
        {statusBatchError && (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            Batch five-truths status could not be loaded: {statusBatchError}
          </div>
        )}
      </div>

      {/* Per-Proposal Server-Built EvidenceBundleV2 Exports */}
      <section className="rounded-lg border border-[#dce3ec] bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Per-Proposal Server-Built Evidence Bundles ({proposals.length})
          </h2>
          <span className="text-xs text-slate-500">EvidenceBundleV2 (server-generated, public-key verifiable)</span>
        </div>

        {loading ? (
          <p role="status" className="p-4 text-xs text-slate-500">
            Loading proposals and batched five-truths status...
          </p>
        ) : proposals.length === 0 ? (
          <div className="p-5 text-xs text-slate-600">
            No proposals recorded yet. Once an agent submits a proposal, you can download and independently verify its
            server-built EvidenceBundleV2 here or from{" "}
            <Link to="/actions" className="text-[#0b5cad] underline font-medium">
              Actions
            </Link>
            .
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-3">Proposal</th>
                  <th className="p-3">Action</th>
                  <th className="p-3">Mode</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Checkpoint &amp; Assurance</th>
                  <th className="p-3">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {proposals.slice(0, 15).map((p) => {
                  const summary = statusesById[p.id];
                  const chip = compactAnchorChip(summary);
                  const isSelected = selectedProposalId === p.id;
                  return (
                    <tr key={p.id} className={isSelected ? "bg-sky-50/60" : ""}>
                      <td className="p-3 font-mono text-slate-800">{p.id.slice(0, 14)}</td>
                      <td className="p-3 font-mono text-slate-900">{p.action_name}</td>
                      <td className="p-3 uppercase font-mono text-slate-600">{p.mode}</td>
                      <td className="p-3">
                        <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                      </td>
                      <td className="p-3">
                        <span
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${chip.cls}`}
                        >
                          {chip.text}
                        </span>
                      </td>
                      <td className="p-3 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={downloadingId === p.id || !canExportAudit}
                          title={
                            canExportAudit
                              ? "Download server-built EvidenceBundleV2"
                              : "Requires auditor, security_admin, or org_owner role"
                          }
                          onClick={() => void handleDownloadProposalBundle(p.id)}
                          className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          <Download className="w-3 h-3" aria-hidden="true" />
                          {downloadingId === p.id ? "Downloading..." : "Download bundle"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedProposalId(isSelected ? null : p.id)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {isSelected ? "Hide 5 truths" : "5 truths"}
                        </button>
                        <Link
                          to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                          className="text-xs font-medium text-[#0b5cad] hover:underline"
                        >
                          Inspect
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedProposalId && (
        <EvidenceAssurancePanel
          truths={selectedStatus?.five_truths ?? null}
          loading={loading}
          error={statusBatchError}
          onRefresh={() => void loadProposals()}
        />
      )}

      {/* Offline Verification CLI & Local Web Crypto Bundle Verification */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <FileCheck2 className="w-4 h-4 text-[#0b5cad]" aria-hidden="true" />
            Verify Offline with Handrail Verify CLI
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            Run the zero-network, zero-database, zero-dependency verifier against any downloaded{" "}
            <code>EvidenceBundleV2</code> using only public keys from your out-of-band{" "}
            <code>--trust-store</code> (no shared HMAC secret). Pass <code>--latest-tree-head</code> to verify
            freshness against the latest independently witnessed checkpoint.
          </p>
          <CopyExample
            label="Offline v2 verifier command (public keys only)"
            value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${sampleProposalId}.json --trust-store handrail-evidence-trust.json`}
            compact
          />
          <CopyExample
            label="Optional freshness check with separately supplied latest tree head"
            value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${sampleProposalId}.json --trust-store handrail-evidence-trust.json --latest-tree-head latest-witnessed-tree-head.json`}
            compact
          />
        </section>

        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <Upload className="w-4 h-4 text-[#0b5cad]" aria-hidden="true" />
            Verify a Downloaded Bundle Locally in Browser
          </h2>
          <p className="text-xs text-slate-600">
            Select a local <code>handrail-evidence-*.json</code> file (and your separately trusted{" "}
            <code>handrail-evidence-trust.json</code> for anchored v2 bundles) to verify via Web Crypto. Files are{" "}
            <strong>never uploaded</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div>
              <label
                htmlFor="verify-bundle-file"
                className="inline-flex items-center gap-1.5 cursor-pointer rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                Choose evidence bundle (.json)
              </label>
              <input
                id="verify-bundle-file"
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleVerifyBundleFile(e)}
                className="sr-only"
              />
            </div>
            <div>
              <label
                htmlFor="verify-trust-store-file"
                className="inline-flex items-center gap-1.5 cursor-pointer rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                Choose trust store (.json)
              </label>
              <input
                id="verify-trust-store-file"
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleVerifyTrustStoreFile(e)}
                className="sr-only"
              />
            </div>
          </div>

          {(bundleFileName || trustStoreFileName) && (
            <div className="text-[11px] font-mono text-slate-600 space-y-0.5 break-all">
              {bundleFileName && <div>Bundle: {bundleFileName}</div>}
              {trustStoreFileName && <div>Trust store: {trustStoreFileName}</div>}
            </div>
          )}

          {verifyReport && (
            <div
              role="status"
              className={`rounded-md border p-3 text-xs space-y-2 ${
                verifyReport.overallStatus === "VERIFIED_ANCHORED"
                  ? "border-emerald-200 bg-emerald-50/70 text-emerald-950"
                  : verifyReport.overallStatus === "VALID_UNANCHORED" ||
                      verifyReport.overallStatus === "VALID_WITH_UNANCHORED_TAIL" ||
                      verifyReport.overallStatus === "ARCHIVED_UNWITNESSED" ||
                      verifyReport.overallStatus === "UNTRUSTED_KEY_BOOTSTRAP"
                    ? "border-amber-300 bg-amber-50/70 text-amber-950"
                    : "border-rose-300 bg-rose-50 text-rose-950"
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                {verifyReport.overallStatus === "VERIFIED_ANCHORED" ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                ) : verifyReport.overallStatus === "VALID_UNANCHORED" ||
                  verifyReport.overallStatus === "VALID_WITH_UNANCHORED_TAIL" ||
                  verifyReport.overallStatus === "ARCHIVED_UNWITNESSED" ? (
                  <Clock className="w-4 h-4 text-amber-800 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {verifyReport.overallStatus === "VERIFIED_ANCHORED"
                    ? "Anchored EvidenceBundleV2 verified locally (public keys only)"
                    : verifyReport.overallStatus === "VALID_UNANCHORED"
                      ? "Supplied bundle integrity verified (valid-unanchored — no external checkpoint)"
                      : verifyReport.overallStatus === "UNTRUSTED_KEY_BOOTSTRAP"
                        ? "Trust store required — embedded keys are not implicitly trusted"
                        : `Verification status: ${verifyReport.overallStatus}`}
                </span>
              </div>

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                <div>
                  <dt className="text-slate-600">Manifest SHA-256</dt>
                  <dd className="font-mono font-medium uppercase">{verifyReport.manifestStatus}</dd>
                </div>
                <div>
                  <dt className="text-slate-600">Audit hash chain</dt>
                  <dd className="font-mono font-medium">
                    {verifyReport.chainValid
                      ? `Valid (${verifyReport.eventCount} events; v2=${verifyReport.v2Events}, v1=${verifyReport.legacyV1Events})`
                      : `Broken at seq #${verifyReport.brokenAtSequence ?? "?"}`}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-600">External checkpoint</dt>
                  <dd className="font-mono font-medium">
                    {verifyReport.checkpointStatus} ({verifyReport.anchoredEvents} anchored /{" "}
                    {verifyReport.unanchoredEvents} unanchored)
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-600">Trust store &amp; Witness</dt>
                  <dd className="font-mono font-medium break-all">
                    {verifyReport.trustStoreVerified
                      ? `Trusted (${verifyReport.trustStoreRootFingerprint?.slice(0, 12)}...)`
                      : "Not verified"}{" "}
                    · {verifyReport.witnessVerified ? `Witness OK (${verifyReport.witnessTrustDomain})` : "No witness"}
                  </dd>
                </div>
                {verifyReport.archiveVersionId && (
                  <div className="sm:col-span-2">
                    <dt className="text-slate-600">Archive Object Lock version</dt>
                    <dd className="font-mono break-all">
                      {verifyReport.archiveVersionId} · retain until {verifyReport.archiveRetainUntil ?? "unknown"}
                    </dd>
                  </div>
                )}
              </dl>

              {verifyReport.errors.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-rose-900">
                  {verifyReport.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              )}
              {verifyReport.warnings.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-950">
                  {verifyReport.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
              {verifyReport.limitations.map((lim, idx) => (
                <p key={idx} className="text-[11px] opacity-85">
                  {lim}
                </p>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Tenant-Wide Audit Exports */}
      <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Tenant-Wide Redacted Audit Export</h2>
            <p className="text-xs text-slate-600">
              Downloads all tenant-scoped hash-chained audit events for your current organization.
            </p>
          </div>
          {canExportAudit ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("jsonl")}
                className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportBusy === "jsonl" ? "Exporting..." : "Export Redacted JSONL"}
              </button>
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("csv")}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportBusy === "csv" ? "Exporting..." : "Export Redacted CSV"}
              </button>
            </div>
          ) : (
            <span className="text-xs text-slate-500">
              Requires <code>auditor</code>, <code>security_admin</code>, or <code>org_owner</code>.
            </span>
          )}
        </div>

        {previewText && (
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0b5cad] hover:underline"
            >
              {showPreview ? "Hide raw export preview" : "Show raw export preview"}
              {showPreview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showPreview && (
              <pre className="max-h-80 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs">
                {previewText}
              </pre>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
