import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileCheck2,
  FileText,
  RefreshCw,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { consoleApi, ConsoleApiError, type ProposalSummary, type SessionInfo } from "../api";
import { CopyExample } from "../components/CopyExample";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  buildPortableEvidenceBundle,
  triggerJsonDownload,
  verifyEvidenceBundleInBrowser,
  type BrowserVerificationReport,
} from "../lib/evidenceBundle";
import { hasAnyRole } from "../lib/rbac";

export function EvidencePage({ session }: { session: SessionInfo | null }) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<"jsonl" | "csv" | null>(null);
  const [previewText, setPreviewText] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [verifyReport, setVerifyReport] = useState<BrowserVerificationReport | null>(null);
  const [verifyFileName, setVerifyFileName] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadProposals = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const res = await consoleApi.listProposals();
      setProposals(Array.isArray(res?.proposals) ? res.proposals : []);
      setErr(null);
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

  const handleDownloadProposalBundle = async (proposalId: string) => {
    setDownloadingId(proposalId);
    setErr(null);
    setMsg(null);
    try {
      const [detail, events] = await Promise.all([
        consoleApi.getProposal(proposalId),
        consoleApi.getProposalEvents(proposalId),
      ]);
      const bundle = await buildPortableEvidenceBundle(detail, events);
      const filename = `handrail-evidence-${proposalId}.json`;
      triggerJsonDownload(filename, bundle);
      setMsg(`Downloaded portable evidence bundle ${filename} (${bundle.events.length} hash-chained events).`);
    } catch (e: unknown) {
      setErr(
        e instanceof ConsoleApiError
          ? `[${e.code}] ${e.message}`
          : e instanceof Error
          ? e.message
          : "Failed to build evidence bundle"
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
      setMsg(`Downloaded tenant-scoped redacted audit export (${filename}).`);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Export failed");
    } finally {
      setExportBusy(null);
    }
  };

  const handleVerifyFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setVerifyFileName(file.name);
    const text = await file.text();
    const report = await verifyEvidenceBundleInBrowser(text);
    setVerifyReport(report);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
            <FileText className="w-5 h-5 text-[#0b5cad]" />
            Evidence &amp; Audit Exports
          </h1>
          <p className="text-xs text-slate-600 mt-0.5 max-w-prose">
            Export redacted, tenant-scoped evidence bundles and verify bundle manifests and event hash chains offline.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadProposals()}
          className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {/* Explicit Verification Boundary Disclosure */}
      <section className="rounded-lg border border-sky-200 bg-sky-50/70 p-4 space-y-1.5 text-xs text-sky-950">
        <div className="font-semibold flex items-center gap-1.5">
          <ShieldAlert className="w-4 h-4 text-sky-800 shrink-0" />
          Verification Boundary Disclosure
        </div>
        <p className="leading-relaxed">
          Portable bundles contain the proposal, request and preview digests, policy version, approval binding, target
          receipt references, verification attempts, audit events, and a canonical SHA-256 manifest. The manifest and
          hash chain detect edits to the exported file, but <strong>do not independently prove</strong> the source
          database was never rewritten without an external WORM or HMAC checkpoint anchor. Target credentials, bearer
          tokens, and suppressed PII columns are never included in exports.
        </p>
      </section>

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

      {/* Per-Proposal Portable Evidence Bundles */}
      <section className="rounded-lg border border-[#dce3ec] bg-white overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Per-Proposal Portable Evidence Bundles ({proposals.length})
          </h2>
          <span className="text-xs text-slate-500">JSON bundle with canonical SHA-256 manifest</span>
        </div>

        {loading ? (
          <p role="status" className="p-4 text-xs text-slate-500">
            Loading proposals...
          </p>
        ) : proposals.length === 0 ? (
          <div className="p-5 text-xs text-slate-600">
            No proposals recorded yet. Once an agent submits a proposal, you can download and independently verify its
            portable evidence bundle here or from{" "}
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
                  <th className="p-3">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {proposals.slice(0, 15).map((p) => (
                  <tr key={p.id}>
                    <td className="p-3 font-mono text-slate-800">{p.id.slice(0, 14)}</td>
                    <td className="p-3 font-mono text-slate-900">{p.action_name}</td>
                    <td className="p-3 uppercase font-mono text-slate-600">{p.mode}</td>
                    <td className="p-3">
                      <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                    </td>
                    <td className="p-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={downloadingId === p.id}
                        onClick={() => void handleDownloadProposalBundle(p.id)}
                        className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        <Download className="w-3 h-3" />
                        {downloadingId === p.id ? "Building..." : "Download bundle"}
                      </button>
                      <Link
                        to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                        className="text-xs font-medium text-[#0b5cad] hover:underline"
                      >
                        Inspect
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Offline Verification CLI & In-Browser Bundle Integrity Check */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <FileCheck2 className="w-4 h-4 text-[#0b5cad]" />
            Verify Offline with Handrail Verify CLI
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            Run the zero-network, zero-database verifier against any downloaded bundle. Replace the filename with your
            downloaded bundle path; add <code>--checkpoint</code> and <code>--hmac-secret-file</code> when verifying
            against an independent external anchor.
          </p>
          <CopyExample
            label="Offline verifier command"
            value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${sampleProposalId}.json`}
            compact
          />
        </section>

        <section className="rounded-lg border border-[#dce3ec] bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <Upload className="w-4 h-4 text-[#0b5cad]" />
            Inspect a Downloaded Evidence Bundle
          </h2>
          <p className="text-xs text-slate-600">
            Select a local <code>handrail-evidence-*.json</code> file to check its SHA-256 manifest and audit event
            chain locally in your browser (the file is never uploaded).
          </p>
          <div>
            <label
              htmlFor="verify-bundle-file"
              className="inline-flex items-center gap-1.5 cursor-pointer rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Upload className="w-3.5 h-3.5" />
              Choose evidence bundle (.json)
            </label>
            <input
              id="verify-bundle-file"
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleVerifyFile(e)}
              className="sr-only"
            />
            {verifyFileName && <span className="ml-2 text-xs font-mono text-slate-600">{verifyFileName}</span>}
          </div>

          {verifyReport && (
            <div
              role="status"
              className={`rounded-md border p-3 text-xs space-y-1.5 ${
                verifyReport.ok
                  ? "border-emerald-200 bg-emerald-50/70 text-emerald-950"
                  : "border-rose-300 bg-rose-50 text-rose-950"
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                {verifyReport.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-700" />
                )}
                {verifyReport.ok
                  ? "Supplied bundle integrity verified (no external checkpoint)"
                  : "Bundle integrity check FAILED"}
              </div>
              {verifyReport.error ? (
                <p>{verifyReport.error}</p>
              ) : (
                <dl className="grid grid-cols-2 gap-y-1 text-[11px]">
                  <dt className="text-slate-600">Manifest SHA-256</dt>
                  <dd className="font-mono font-medium uppercase">{verifyReport.manifestStatus}</dd>
                  <dt className="text-slate-600">Audit hash chain</dt>
                  <dd className="font-mono font-medium">
                    {verifyReport.chainValid
                      ? `Valid (${verifyReport.eventCount} events)`
                      : `Broken at seq #${verifyReport.brokenAtSequence ?? "?"}`}
                  </dd>
                  <dt className="text-slate-600">External checkpoint</dt>
                  <dd className="font-medium text-amber-900">
                    Not provided ({verifyReport.unanchoredEvents} unanchored tail event(s))
                  </dd>
                </dl>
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
                <Download className="w-3.5 h-3.5" />
                {exportBusy === "jsonl" ? "Exporting..." : "Export Redacted JSONL"}
              </button>
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("csv")}
                className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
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
