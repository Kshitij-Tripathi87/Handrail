import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileCheck2,
  KeyRound,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from "lucide-react";
import type { ProposalEvidenceStatusSummary } from "@handrail/contracts";
import {
  consoleApi,
  ConsoleApiError,
  type EvidenceSigningKeyInfo,
  type ProposalSummary,
  type SessionInfo,
} from "../api";
import { CopyExample } from "../components/CopyExample";
import { EvidenceAssurancePanel } from "../components/evidence/EvidenceAssurancePanel";
import { StatusBadge } from "../components/StatusBadge";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";
import {
  DataTableCard,
  EmptyState,
  ErrorState,
  PageHeader,
  SegmentedTabs,
  StatCell,
  StatStrip,
} from "../components/ui/ConsolePrimitives";
import {
  triggerJsonDownload,
  verifyEvidenceBundleInBrowser,
  type BrowserVerificationReport,
} from "../lib/evidenceBundle";
import { hasAnyRole } from "../lib/rbac";

type EvidenceFilter = "all" | "anchored" | "unanchored" | "issue";

function isIntegrityIssue(summary: ProposalEvidenceStatusSummary | undefined): boolean {
  if (!summary) return false;
  const chain = summary.five_truths.event_chain.state;
  const cp = summary.five_truths.external_checkpoint.state;
  const wit = summary.five_truths.witness_freshness.state;
  return (
    chain === "INVALID" ||
    cp === "INVALID" ||
    cp === "SIGN_FAILED" ||
    cp === "ARCHIVE_FAILED" ||
    wit === "FORK_DETECTED" ||
    wit === "ROLLBACK_DETECTED"
  );
}

function isFullyAnchored(summary: ProposalEvidenceStatusSummary | undefined): boolean {
  if (!summary) return false;
  return (
    summary.five_truths.external_checkpoint.state === "ANCHORED" &&
    summary.five_truths.external_checkpoint.unanchored_tail_events === 0 &&
    !isIntegrityIssue(summary)
  );
}

function compactAnchorChip(summary: ProposalEvidenceStatusSummary | undefined): {
  text: string;
  cls: string;
} {
  if (!summary) {
    return { text: "Status unavailable", cls: "border-hairline bg-surface-subtle text-ink-muted" };
  }
  const cp = summary.five_truths.external_checkpoint;
  const wit = summary.five_truths.witness_freshness;
  if (summary.five_truths.event_chain.state === "INVALID" || cp.state === "INVALID") {
    return { text: "INVALID CHAIN / FORK", cls: "border-status-danger-border bg-status-danger-bg text-status-danger" };
  }
  if (cp.state === "ANCHORED" && cp.unanchored_tail_events === 0 && wit.state === "CONSISTENT_CURRENT") {
    return {
      text: `ANCHORED (${wit.trust_domain ?? "witnessed"})`,
      cls: "border-status-ok-border bg-status-ok-bg text-status-ok",
    };
  }
  if (cp.state === "ANCHORED") {
    return {
      text:
        cp.unanchored_tail_events > 0
          ? `ANCHORED + ${cp.unanchored_tail_events} tail`
          : `ANCHORED (${wit.state})`,
      cls: "border-status-warn-border bg-status-warn-bg text-status-warn",
    };
  }
  if (cp.state === "ARCHIVED") {
    return { text: "ARCHIVED (UNWITNESSED)", cls: "border-status-warn-border bg-status-warn-bg text-status-warn" };
  }
  if (cp.state === "ANCHOR_PENDING") {
    return { text: `ANCHOR PENDING (${cp.unanchored_tail_events})`, cls: "border-status-info-border bg-status-info-bg text-status-info" };
  }
  if (cp.state === "SIGN_FAILED" || cp.state === "ARCHIVE_FAILED") {
    return { text: cp.state, cls: "border-status-danger-border bg-status-danger-bg text-status-danger" };
  }
  return {
    text: `${cp.state} (${cp.unanchored_tail_events} unanchored)`,
    cls: "border-hairline bg-surface-subtle text-ink-secondary",
  };
}

function compactChainChip(summary: ProposalEvidenceStatusSummary | undefined): {
  text: string;
  cls: string;
} {
  if (!summary) {
    return { text: "—", cls: "border-hairline bg-surface-subtle text-ink-muted" };
  }
  const st = summary.five_truths.event_chain.state;
  if (st === "V2_VALID") {
    return {
      text: `v2 valid (${summary.five_truths.event_chain.event_count})`,
      cls: "border-status-ok-border bg-status-ok-bg text-status-ok",
    };
  }
  if (st === "INVALID") {
    return { text: "Invalid chain", cls: "border-status-danger-border bg-status-danger-bg text-status-danger" };
  }
  if (st === "V1_VALID_LEGACY" || st === "V1_TO_V2_VALID") {
    return { text: st.toLowerCase(), cls: "border-status-warn-border bg-status-warn-bg text-status-warn" };
  }
  return { text: st.toLowerCase(), cls: "border-hairline bg-surface-subtle text-ink-muted" };
}

export function EvidencePage({
  session,
  activeEnvironmentId = "ALL",
}: {
  session: SessionInfo | null;
  activeEnvironmentId?: string;
}) {
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [statusesById, setStatusesById] = useState<Record<string, ProposalEvidenceStatusSummary>>({});
  const [signingKeys, setSigningKeys] = useState<EvidenceSigningKeyInfo[]>([]);
  const [keyLimitations, setKeyLimitations] = useState<string[]>([]);
  const [statusBatchError, setStatusBatchError] = useState<string | null>(null);
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<EvidenceFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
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

  const canExportAudit = Boolean(session && hasAnyRole(session, "auditor", "security_admin", "org_owner"));

  const loadProposals = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setStatusBatchError(null);
    try {
      const envFilter = activeEnvironmentId !== "ALL" ? activeEnvironmentId : undefined;
      const [res, keysRes] = await Promise.all([
        consoleApi.listProposals(undefined, envFilter),
        canExportAudit ? consoleApi.listEvidenceKeys().catch(() => null) : Promise.resolve(null),
      ]);
      const list = Array.isArray(res?.proposals) ? res.proposals : [];
      setProposals(list);
      setSigningKeys(Array.isArray(keysRes?.keys) ? keysRes.keys : []);
      setKeyLimitations(Array.isArray(keysRes?.limitations) ? keysRes.limitations : []);
      setErr(null);

      const batchIds = list.slice(0, 50).map((p) => p.id);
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
  }, [session, activeEnvironmentId, canExportAudit]);

  useEffect(() => {
    void loadProposals();
  }, [loadProposals]);

  const inspectedProposals = useMemo(() => proposals.slice(0, 50), [proposals]);

  const filteredProposals = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return inspectedProposals.filter((p) => {
      const summary = statusesById[p.id];
      if (filterTab === "anchored" && !isFullyAnchored(summary)) return false;
      if (filterTab === "issue" && !isIntegrityIssue(summary)) return false;
      if (filterTab === "unanchored" && (isFullyAnchored(summary) || isIntegrityIssue(summary))) return false;
      if (q) {
        const hay = `${p.id} ${p.action_name} ${p.status} ${p.mode}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [inspectedProposals, statusesById, filterTab, searchQuery]);

  if (!session) {
    return (
      <div className="space-y-4">
        <PageHeader
          title="Evidence & Verification"
          subtitle="Five Truths assurance, signed EvidenceBundleV2 exports, and public-key offline verification"
        />
        <UnauthenticatedBanner />
      </div>
    );
  }

  const sampleProposalId = proposals[0]?.id ?? "<proposal-id>";
  const selectedStatus = selectedProposalId ? statusesById[selectedProposalId] ?? null : null;

  const chainVerifiedCount = inspectedProposals.filter(
    (p) => statusesById[p.id]?.five_truths.event_chain.state === "V2_VALID"
  ).length;
  const anchoredCount = inspectedProposals.filter((p) => isFullyAnchored(statusesById[p.id])).length;
  const issueCount = inspectedProposals.filter((p) => isIntegrityIssue(statusesById[p.id])).length;
  const unanchoredCount = inspectedProposals.length - anchoredCount - issueCount;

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
        `Downloaded tenant-scoped redacted audit export (${filename}). Use per-proposal EvidenceBundleV2 for Merkle-anchored verification.`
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
    <div className="space-y-6">
      <PageHeader
        title="Evidence & Verification"
        subtitle="Server-built EvidenceBundleV2 archives and public-key offline verification"
        actions={
          <button type="button" disabled={loading} onClick={() => void loadProposals()} className="btn-secondary">
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Refresh evidence status
          </button>
        }
      />

      <StatStrip columns={4}>
        <StatCell
          label="Observed proposals"
          value={loading ? "—" : inspectedProposals.length}
          sublabel="batched Five Truths"
          icon={<FileCheck2 className="w-4 h-4" />}
          iconBg="bg-accent-soft text-accent-ink"
          active={filterTab === "all"}
          onClick={() => setFilterTab("all")}
        />
        <StatCell
          label="V2 event chains valid"
          value={loading ? "—" : chainVerifiedCount}
          sublabel="local hash chain"
          icon={<ShieldCheck className="w-4 h-4" />}
          iconBg={chainVerifiedCount > 0 ? "bg-status-ok-bg text-status-ok" : "bg-surface-subtle text-ink-muted"}
        />
        <StatCell
          label="Externally anchored"
          value={loading ? "—" : anchoredCount}
          sublabel="0 unanchored tail events"
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg={anchoredCount > 0 ? "bg-status-ok-bg text-status-ok" : "bg-surface-subtle text-ink-muted"}
          active={filterTab === "anchored"}
          onClick={() => setFilterTab("anchored")}
        />
        <StatCell
          label={issueCount > 0 ? "Integrity issues" : "Pending / unanchored"}
          value={loading ? "—" : issueCount > 0 ? issueCount : unanchoredCount}
          sublabel={issueCount > 0 ? "chain or fork alert" : "awaiting external anchor"}
          icon={issueCount > 0 ? <ShieldAlert className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
          iconBg={
            issueCount > 0
              ? "bg-status-danger-bg text-status-danger"
              : unanchoredCount > 0
                ? "bg-status-warn-bg text-status-warn"
                : "bg-surface-subtle text-ink-muted"
          }
          valueTone={
            issueCount > 0 ? "text-status-danger" : unanchoredCount > 0 ? "text-status-warn" : "text-ink"
          }
          active={filterTab === (issueCount > 0 ? "issue" : "unanchored")}
          onClick={() => setFilterTab(issueCount > 0 ? "issue" : "unanchored")}
        />
      </StatStrip>

      <section className="rounded-xl border border-status-info-border bg-status-info-bg px-4 py-3 text-[12px] text-ink-secondary flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-status-info shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <strong className="text-ink">Verification Boundary &amp; Public-Key Trust Bootstrap:</strong> EvidenceBundleV2
          packages the event chain, privacy leaf opening, Ed25519 Signed Tree Head, Merkle inclusion proof, and Witness
          receipt. Offline checks require an independently trusted Trust Store (public keys only; no shared HMAC secrets).
        </div>
      </section>

      <div aria-live="polite" className="space-y-2">
        {msg && (
          <div role="status" className="rounded-lg border border-status-ok-border bg-status-ok-bg px-3.5 py-2.5 text-[12.5px] text-status-ok">
            {msg}
          </div>
        )}
        {err && (
          <ErrorState
            title="Evidence request failed"
            message={err}
            onRetry={() => {
              setErr(null);
              void loadProposals();
            }}
          />
        )}
        {statusBatchError && (
          <div role="alert" className="rounded-lg border border-status-warn-border bg-status-warn-bg px-3.5 py-2.5 text-[12px] text-status-warn">
            Batch five-truths status could not be loaded: {statusBatchError}
          </div>
        )}
      </div>

      {/* Per-Proposal Server-Built EvidenceBundleV2 Exports */}
      <DataTableCard
        title={`Per-Proposal Server-Built Evidence Bundles (${filteredProposals.length})`}
        subtitle="Local chain integrity and external checkpoint anchoring shown separately"
        toolbar={
          <>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Filter evidence proposals"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter proposals"
                className="field-input h-8 pl-8 pr-3 w-48 text-[12px]"
              />
            </div>
            <SegmentedTabs
              ariaLabel="Filter proposals by assurance status"
              value={filterTab}
              onChange={setFilterTab}
              options={[
                { value: "all", label: "All", count: inspectedProposals.length },
                { value: "anchored", label: "Anchored", count: anchoredCount },
                { value: "unanchored", label: "Pending / Unanchored", count: unanchoredCount },
                { value: "issue", label: "Integrity issue", count: issueCount },
              ]}
            />
          </>
        }
      >
        {loading ? (
          <p role="status" className="p-4 text-[12px] text-ink-muted">
            Loading proposals and batched five-truths status...
          </p>
        ) : filteredProposals.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title={proposals.length === 0 ? "No proposals recorded yet" : "No proposals match this assurance filter"}
              description={
                proposals.length === 0
                  ? "Once an agent submits a proposal, download and verify its server-built EvidenceBundleV2 here."
                  : "Reset the search query or switch back to All to inspect every recorded proposal."
              }
              action={
                proposals.length === 0 ? (
                  <Link to="/actions" className="btn-secondary">
                    Open Proposals &amp; Executions
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterTab("all");
                      setSearchQuery("");
                    }}
                    className="btn-secondary"
                  >
                    Show all proposals
                  </button>
                )
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="table-head">
                <tr>
                  <th className="table-th">Proposal</th>
                  <th className="table-th">Action</th>
                  <th className="table-th">Outcome</th>
                  <th className="table-th">Event Chain</th>
                  <th className="table-th">External Checkpoint</th>
                  <th className="table-th">Evidence</th>
                </tr>
              </thead>
              <tbody>
                {filteredProposals.slice(0, 20).map((p) => {
                  const summary = statusesById[p.id];
                  const chainChip = compactChainChip(summary);
                  const anchorChip = compactAnchorChip(summary);
                  const isSelected = selectedProposalId === p.id;
                  return (
                    <tr key={p.id} className={`table-row ${isSelected ? "bg-accent-soft" : ""}`}>
                      <td className="table-td font-mono text-ink whitespace-nowrap">
                        {p.id.slice(0, 14)}
                      </td>
                      <td className="table-td">
                        <div className="font-mono text-ink">{p.action_name}</div>
                        <div className="text-[11px] font-mono text-ink-muted">{p.mode}</div>
                      </td>
                      <td className="table-td whitespace-nowrap">
                        <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                      </td>
                      <td className="table-td whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${chainChip.cls}`}
                        >
                          {chainChip.text}
                        </span>
                      </td>
                      <td className="table-td whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${anchorChip.cls}`}
                        >
                          {anchorChip.text}
                        </span>
                      </td>
                      <td className="table-td whitespace-nowrap">
                        <div className="flex flex-nowrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={downloadingId === p.id || !canExportAudit}
                            title={
                              canExportAudit
                                ? "Download server-built EvidenceBundleV2"
                                : "Requires auditor, security_admin, or org_owner role"
                            }
                            onClick={() => void handleDownloadProposalBundle(p.id)}
                            className="btn-primary h-7 px-2 text-[11px]"
                          >
                            <Download className="w-3 h-3" aria-hidden="true" />
                            {downloadingId === p.id ? "Downloading..." : "Download bundle"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedProposalId(isSelected ? null : p.id)}
                            className="btn-secondary h-7 px-2 text-[11px]"
                          >
                            {isSelected ? "Hide 5 truths" : "5 truths"}
                          </button>
                          <Link
                            to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                            className="px-1 text-[11px] font-medium text-accent-ink hover:underline"
                          >
                            Inspect
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DataTableCard>

      {selectedProposalId && (
        <EvidenceAssurancePanel
          truths={selectedStatus?.five_truths ?? null}
          loading={loading}
          error={statusBatchError}
        />
      )}

      {/* Offline Verification CLI & Local Web Crypto Bundle Verification */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="console-card p-5 space-y-3">
          <h2 className="text-[14px] font-semibold text-ink flex items-center gap-1.5">
            <FileCheck2 className="w-4 h-4 text-accent-ink" aria-hidden="true" />
            Verify Offline with Handrail Verify CLI
          </h2>
          <p className="text-[12px] text-ink-secondary leading-relaxed">
            Zero-network verifier using only public keys from your out-of-band{" "}
            <code className="text-ink">--trust-store</code>. Pass{" "}
            <code className="text-ink">--latest-tree-head</code> for witness freshness checks.
          </p>
          <CopyExample
            label="Offline v2 verifier command (public keys only)"
            value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${sampleProposalId}.json --trust-store handrail-evidence-trust.json`}
            compact
          />
          <CopyExample
            label="Freshness check (with latest tree head)"
            value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${sampleProposalId}.json --trust-store handrail-evidence-trust.json --latest-tree-head latest-witnessed-tree-head.json`}
            compact
          />
        </section>

        <section className="console-card p-5 space-y-3">
          <h2 className="text-[14px] font-semibold text-ink flex items-center gap-1.5">
            <Upload className="w-4 h-4 text-accent-ink" aria-hidden="true" />
            Verify a Downloaded Bundle Locally in Browser
          </h2>
          <p className="text-[12px] text-ink-secondary">
            Runs strictly via Web Crypto in your browser; files are never uploaded.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div>
              <label htmlFor="verify-bundle-file" className="btn-secondary cursor-pointer">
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
              <label htmlFor="verify-trust-store-file" className="btn-secondary cursor-pointer">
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
            <div className="text-[11px] font-mono text-ink-muted space-y-0.5 break-all">
              {bundleFileName && <div>Bundle: {bundleFileName}</div>}
              {trustStoreFileName && <div>Trust store: {trustStoreFileName}</div>}
            </div>
          )}

          {verifyReport && (
            <div
              role="status"
              className={`rounded-xl border p-3.5 text-[12px] space-y-2.5 ${
                verifyReport.overallStatus === "VERIFIED_ANCHORED"
                  ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                  : verifyReport.overallStatus === "VALID_UNANCHORED" ||
                      verifyReport.overallStatus === "VALID_WITH_UNANCHORED_TAIL" ||
                      verifyReport.overallStatus === "ARCHIVED_UNWITNESSED" ||
                      verifyReport.overallStatus === "UNTRUSTED_KEY_BOOTSTRAP"
                    ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                    : "border-status-danger-border bg-status-danger-bg text-status-danger"
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                {verifyReport.overallStatus === "VERIFIED_ANCHORED" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : verifyReport.overallStatus === "VALID_UNANCHORED" ||
                  verifyReport.overallStatus === "VALID_WITH_UNANCHORED_TAIL" ||
                  verifyReport.overallStatus === "ARCHIVED_UNWITNESSED" ? (
                  <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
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

              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                <div>
                  <dt className="text-ink-muted">Manifest SHA-256</dt>
                  <dd className="font-mono font-medium text-ink">{verifyReport.manifestStatus}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Audit hash chain</dt>
                  <dd className="font-mono font-medium text-ink">
                    {verifyReport.chainValid
                      ? `Valid (${verifyReport.eventCount} events; v2=${verifyReport.v2Events}, v1=${verifyReport.legacyV1Events})`
                      : `Broken at seq #${verifyReport.brokenAtSequence ?? "?"}`}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">External checkpoint</dt>
                  <dd className="font-mono font-medium text-ink">
                    {verifyReport.checkpointStatus} ({verifyReport.anchoredEvents} anchored /{" "}
                    {verifyReport.unanchoredEvents} unanchored)
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Trust store &amp; Witness</dt>
                  <dd className="font-mono font-medium text-ink break-all">
                    {verifyReport.trustStoreVerified
                      ? `Trusted (${verifyReport.trustStoreRootFingerprint?.slice(0, 12)}...)`
                      : "Not verified"}{" "}
                    · {verifyReport.witnessVerified ? `Witness OK (${verifyReport.witnessTrustDomain})` : "No witness"}
                  </dd>
                </div>
                {verifyReport.archiveVersionId && (
                  <div className="sm:col-span-2">
                    <dt className="text-ink-muted">Archive Object Lock version</dt>
                    <dd className="font-mono text-ink break-all">
                      {verifyReport.archiveVersionId} · retain until {verifyReport.archiveRetainUntil ?? "unknown"}
                    </dd>
                  </div>
                )}
              </dl>

              {verifyReport.errors.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-status-danger">
                  {verifyReport.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              )}
              {verifyReport.warnings.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-status-warn">
                  {verifyReport.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
              {verifyReport.limitations.map((lim, idx) => (
                <p key={idx} className="text-[11px] text-ink-secondary">
                  {lim}
                </p>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Signing Key History */}
      {signingKeys.length > 0 && (
        <DataTableCard
          title={`Public Signing Key History (${signingKeys.length})`}
          subtitle="Informational Control Plane inventory; verify offline with a pinned Trust Store"
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead className="table-head">
                <tr>
                  <th className="table-th">Key ID (kid)</th>
                  <th className="table-th">Purpose</th>
                  <th className="table-th">Status</th>
                  <th className="table-th">Created</th>
                  <th className="table-th">Grace / Revocation</th>
                </tr>
              </thead>
              <tbody>
                {signingKeys.map((k) => (
                  <tr key={k.kid} className="table-row">
                    <td className="table-td font-mono font-medium text-ink">{k.kid}</td>
                    <td className="table-td font-mono text-ink-secondary">{k.purpose}</td>
                    <td className="table-td">
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                          k.status === "active"
                            ? "border-status-ok-border bg-status-ok-bg text-status-ok"
                            : k.status === "grace"
                              ? "border-status-warn-border bg-status-warn-bg text-status-warn"
                              : k.status === "revoked"
                                ? "border-status-danger-border bg-status-danger-bg text-status-danger"
                                : "border-hairline bg-surface-subtle text-ink-muted"
                        }`}
                      >
                        {k.status}
                      </span>
                    </td>
                    <td className="table-td font-mono text-ink-muted tabular-nums whitespace-nowrap">
                      {k.created_at}
                    </td>
                    <td className="table-td font-mono text-ink-muted tabular-nums">
                      {k.revoked_at
                        ? `revoked ${k.revoked_at}`
                        : k.not_after
                          ? `valid until ${k.not_after}`
                          : "active"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {keyLimitations.length > 0 && (
            <div className="px-4 py-2.5 border-t border-hairline bg-surface-subtle text-[11.5px] text-ink-muted">
              {keyLimitations[0]}
            </div>
          )}
        </DataTableCard>
      )}

      {/* Tenant-Wide Audit Exports */}
      <section className="console-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">Tenant-Wide Redacted Audit Export</h2>
            <p className="text-[12px] text-ink-muted">
              Downloads tenant-scoped hash-chained audit events for this organization
            </p>
          </div>
          {canExportAudit ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("jsonl")}
                className="btn-primary"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportBusy === "jsonl" ? "Exporting..." : "Export Redacted JSONL"}
              </button>
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("csv")}
                className="btn-secondary"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportBusy === "csv" ? "Exporting..." : "Export Redacted CSV"}
              </button>
            </div>
          ) : (
            <span className="text-[12px] text-ink-muted">
              Requires <code>auditor</code>, <code>security_admin</code>, or <code>org_owner</code>.
            </span>
          )}
        </div>

        {previewText && (
          <div className="pt-2.5 border-t border-hairline space-y-2">
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-ink hover:underline"
            >
              {showPreview ? "Hide raw export preview" : "Show raw export preview"}
              {showPreview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showPreview && <pre className="code-block max-h-80 overflow-auto">{previewText}</pre>}
          </div>
        )}
      </section>
    </div>
  );
}
