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
    return { text: "Status unavailable", cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]" };
  }
  const cp = summary.five_truths.external_checkpoint;
  const wit = summary.five_truths.witness_freshness;
  if (summary.five_truths.event_chain.state === "INVALID" || cp.state === "INVALID") {
    return { text: "INVALID CHAIN / FORK", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" };
  }
  if (cp.state === "ANCHORED" && cp.unanchored_tail_events === 0 && wit.state === "CONSISTENT_CURRENT") {
    return {
      text: `ANCHORED (${wit.trust_domain ?? "witnessed"})`,
      cls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]",
    };
  }
  if (cp.state === "ANCHORED") {
    return {
      text:
        cp.unanchored_tail_events > 0
          ? `ANCHORED + ${cp.unanchored_tail_events} tail`
          : `ANCHORED (${wit.state})`,
      cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]",
    };
  }
  if (cp.state === "ARCHIVED") {
    return { text: "ARCHIVED (UNWITNESSED)", cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" };
  }
  if (cp.state === "ANCHOR_PENDING") {
    return { text: `ANCHOR PENDING (${cp.unanchored_tail_events})`, cls: "border-[#b2ddff] bg-[#eff8ff] text-[#175cd3]" };
  }
  if (cp.state === "SIGN_FAILED" || cp.state === "ARCHIVE_FAILED") {
    return { text: cp.state, cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" };
  }
  return {
    text: `${cp.state} (${cp.unanchored_tail_events} unanchored)`,
    cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#475467]",
  };
}

function compactChainChip(summary: ProposalEvidenceStatusSummary | undefined): {
  text: string;
  cls: string;
} {
  if (!summary) {
    return { text: "—", cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]" };
  }
  const st = summary.five_truths.event_chain.state;
  if (st === "V2_VALID") {
    return {
      text: `v2 valid (${summary.five_truths.event_chain.event_count})`,
      cls: "border-[#abefc6] bg-[#ecfdf3] text-[#067647]",
    };
  }
  if (st === "INVALID") {
    return { text: "Invalid chain", cls: "border-[#fecdca] bg-[#fef3f2] text-[#b42318]" };
  }
  if (st === "V1_VALID_LEGACY" || st === "V1_TO_V2_VALID") {
    return { text: st.toLowerCase(), cls: "border-[#fedf89] bg-[#fffaeb] text-[#b54708]" };
  }
  return { text: st.toLowerCase(), cls: "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]" };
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
          subtitle="Cryptographically verifiable execution evidence, Five Truths assurance, and public-key offline verification."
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
      <PageHeader
        title="Evidence & Verification"
        subtitle="Download server-built EvidenceBundleV2 archives containing five independent assurance dimensions and verify proofs offline using public keys only."
        actions={
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadProposals()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
          >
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
          iconBg="bg-[#eff4ff] text-[#1d4ed8]"
          active={filterTab === "all"}
          onClick={() => setFilterTab("all")}
        />
        <StatCell
          label="V2 event chains valid"
          value={loading ? "—" : chainVerifiedCount}
          sublabel="local hash chain"
          icon={<ShieldCheck className="w-4 h-4" />}
          iconBg={chainVerifiedCount > 0 ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#f2f4f7] text-[#475467]"}
        />
        <StatCell
          label="Externally anchored"
          value={loading ? "—" : anchoredCount}
          sublabel="0 unanchored tail events"
          icon={<CheckCircle2 className="w-4 h-4" />}
          iconBg={anchoredCount > 0 ? "bg-[#ecfdf3] text-[#067647]" : "bg-[#f2f4f7] text-[#475467]"}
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
              ? "bg-[#fef3f2] text-[#b42318]"
              : unanchoredCount > 0
                ? "bg-[#fffaeb] text-[#b54708]"
                : "bg-[#f2f4f7] text-[#475467]"
          }
          valueTone={
            issueCount > 0 ? "text-[#b42318]" : unanchoredCount > 0 ? "text-[#b54708]" : "text-[#101828]"
          }
          active={filterTab === (issueCount > 0 ? "issue" : "unanchored")}
          onClick={() => setFilterTab(issueCount > 0 ? "issue" : "unanchored")}
        />
      </StatStrip>

      {/* Explicit Verification Boundary Disclosure */}
      <section className="rounded-xl border border-[#b2ddff] bg-[#eff8ff] p-4 space-y-1.5 text-[12px] text-[#175cd3]">
        <div className="font-semibold flex items-center gap-1.5 text-[#101828]">
          <ShieldAlert className="w-4 h-4 text-[#175cd3] shrink-0" aria-hidden="true" />
          Verification Boundary &amp; Public-Key Trust Bootstrap
        </div>
        <p className="leading-relaxed text-[#344054]">
          Per-proposal <strong className="text-[#101828]">EvidenceBundleV2</strong> downloads are built deterministically
          by the server from persisted D1/D2 records (event chain, privacy leaf commitment opening, Ed25519 Signed Tree
          Head, RFC 9162 Merkle inclusion proof, version-pinned S3 Object Lock archive reference, and Witness receipt).
          Embedded key histories are informational only — offline verification requires an{" "}
          <strong className="text-[#101828]">independently trusted Trust Store</strong> and pinned root fingerprint (no
          shared HMAC secrets). Target credentials, bearer tokens, and suppressed PII columns are never included.
        </p>
      </section>

      <div aria-live="polite" className="space-y-2">
        {msg && (
          <div role="status" className="rounded-xl border border-[#abefc6] bg-[#ecfdf3] px-3.5 py-2.5 text-[12px] text-[#067647]">
            {msg}
          </div>
        )}
        {err && (
          <ErrorState
            title="Evidence request failed."
            message={err}
            onRetry={() => {
              setErr(null);
              void loadProposals();
            }}
          />
        )}
        {statusBatchError && (
          <div role="alert" className="rounded-xl border border-[#fedf89] bg-[#fffaeb] px-3.5 py-2.5 text-[12px] text-[#b54708]">
            Batch five-truths status could not be loaded: {statusBatchError}
          </div>
        )}
      </div>

      {/* Per-Proposal Server-Built EvidenceBundleV2 Exports */}
      <DataTableCard
        title={`Per-Proposal Server-Built Evidence Bundles (${filteredProposals.length})`}
        subtitle="EvidenceBundleV2 (server-generated, public-key verifiable; local chain and external anchor shown separately)"
        toolbar={
          <>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#667085] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Filter evidence proposals"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter proposals…"
                className="rounded-lg border border-[#d0d5dd] bg-white pl-8 pr-3 py-1 text-[12px] text-[#101828] w-52 focus:border-[#1d4ed8] focus:outline-none"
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
          <p role="status" className="p-4 text-[12px] text-[#667085]">
            Loading proposals and batched five-truths status...
          </p>
        ) : filteredProposals.length === 0 ? (
          <div className="p-4">
            <EmptyState
              title={proposals.length === 0 ? "No proposals recorded yet" : "No proposals match this assurance filter"}
              description={
                proposals.length === 0
                  ? "Once an agent submits a proposal, you can download and independently verify its server-built EvidenceBundleV2 here."
                  : "Reset the search query or switch back to All to inspect every recorded proposal."
              }
              action={
                proposals.length === 0 ? (
                  <Link
                    to="/actions"
                    className="inline-flex items-center rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                  >
                    Open Proposals &amp; Executions
                  </Link>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterTab("all");
                      setSearchQuery("");
                    }}
                    className="rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                  >
                    Show all proposals
                  </button>
                )
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Proposal</th>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Outcome</th>
                  <th className="px-4 py-2.5 font-medium">Event Chain</th>
                  <th className="px-4 py-2.5 font-medium">External Checkpoint</th>
                  <th className="px-4 py-2.5 font-medium">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecf0]">
                {filteredProposals.slice(0, 20).map((p) => {
                  const summary = statusesById[p.id];
                  const chainChip = compactChainChip(summary);
                  const anchorChip = compactAnchorChip(summary);
                  const isSelected = selectedProposalId === p.id;
                  return (
                    <tr
                      key={p.id}
                      className={isSelected ? "bg-[#eff4ff]/70" : "hover:bg-[#f9fafb]"}
                    >
                      <td className="px-4 py-2.5 font-mono text-[#101828] whitespace-nowrap">
                        {p.id.slice(0, 14)}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[#101828]">{p.action_name}</div>
                        <div className="text-[11px] font-mono text-[#667085] uppercase">{p.mode}</div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <StatusBadge status={p.status} mode={p.mode} terminalReason={p.terminal_reason} />
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${chainChip.cls}`}
                        >
                          {chainChip.text}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${anchorChip.cls}`}
                        >
                          {anchorChip.text}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={downloadingId === p.id || !canExportAudit}
                            title={
                              canExportAudit
                                ? "Download server-built EvidenceBundleV2"
                                : "Requires auditor, security_admin, or org_owner role"
                            }
                            onClick={() => void handleDownloadProposalBundle(p.id)}
                            className="inline-flex items-center gap-1 rounded-md bg-[#101828] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#1d2939] disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" aria-hidden="true" />
                            {downloadingId === p.id ? "Downloading..." : "Download bundle"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedProposalId(isSelected ? null : p.id)}
                            className="rounded-md border border-[#d0d5dd] bg-white px-2 py-1 text-[11px] font-medium text-[#344054] hover:bg-[#f9fafb]"
                          >
                            {isSelected ? "Hide 5 truths" : "5 truths"}
                          </button>
                          <Link
                            to={`/actions?proposal=${encodeURIComponent(p.id)}`}
                            className="text-[11px] font-medium text-[#1d4ed8] hover:underline"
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
        <section className="console-card p-4 space-y-3">
          <h2 className="text-[14px] font-semibold text-[#101828] flex items-center gap-1.5">
            <FileCheck2 className="w-4 h-4 text-[#1d4ed8]" aria-hidden="true" />
            Verify Offline with Handrail Verify CLI
          </h2>
          <p className="text-[12px] text-[#475467] leading-relaxed">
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
            label="Freshness check (with latest tree head)"
            value={`node packages/verify/dist/cli.js --bundle handrail-evidence-${sampleProposalId}.json --trust-store handrail-evidence-trust.json --latest-tree-head latest-witnessed-tree-head.json`}
            compact
          />
        </section>

        <section className="console-card p-4 space-y-3">
          <h2 className="text-[14px] font-semibold text-[#101828] flex items-center gap-1.5">
            <Upload className="w-4 h-4 text-[#1d4ed8]" aria-hidden="true" />
            Verify a Downloaded Bundle Locally in Browser
          </h2>
          <p className="text-[12px] text-[#475467]">
            Select a local <code>handrail-evidence-*.json</code> file (and your separately trusted{" "}
            <code>handrail-evidence-trust.json</code> for anchored v2 bundles) to verify via Web Crypto. Files are{" "}
            <strong>never uploaded</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div>
              <label
                htmlFor="verify-bundle-file"
                className="inline-flex items-center gap-1.5 cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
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
                className="inline-flex items-center gap-1.5 cursor-pointer rounded-lg border border-[#d0d5dd] bg-white px-3 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb]"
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
            <div className="text-[11px] font-mono text-[#475467] space-y-0.5 break-all">
              {bundleFileName && <div>Bundle: {bundleFileName}</div>}
              {trustStoreFileName && <div>Trust store: {trustStoreFileName}</div>}
            </div>
          )}

          {verifyReport && (
            <div
              role="status"
              className={`rounded-xl border p-3 text-[12px] space-y-2 ${
                verifyReport.overallStatus === "VERIFIED_ANCHORED"
                  ? "border-[#abefc6] bg-[#ecfdf3] text-[#054f31]"
                  : verifyReport.overallStatus === "VALID_UNANCHORED" ||
                      verifyReport.overallStatus === "VALID_WITH_UNANCHORED_TAIL" ||
                      verifyReport.overallStatus === "ARCHIVED_UNWITNESSED" ||
                      verifyReport.overallStatus === "UNTRUSTED_KEY_BOOTSTRAP"
                    ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                    : "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                {verifyReport.overallStatus === "VERIFIED_ANCHORED" ? (
                  <CheckCircle2 className="w-4 h-4 text-[#067647] shrink-0" aria-hidden="true" />
                ) : verifyReport.overallStatus === "VALID_UNANCHORED" ||
                  verifyReport.overallStatus === "VALID_WITH_UNANCHORED_TAIL" ||
                  verifyReport.overallStatus === "ARCHIVED_UNWITNESSED" ? (
                  <Clock className="w-4 h-4 text-[#b54708] shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-[#b42318] shrink-0" aria-hidden="true" />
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
                  <dt className="text-[#475467]">Manifest SHA-256</dt>
                  <dd className="font-mono font-medium uppercase">{verifyReport.manifestStatus}</dd>
                </div>
                <div>
                  <dt className="text-[#475467]">Audit hash chain</dt>
                  <dd className="font-mono font-medium">
                    {verifyReport.chainValid
                      ? `Valid (${verifyReport.eventCount} events; v2=${verifyReport.v2Events}, v1=${verifyReport.legacyV1Events})`
                      : `Broken at seq #${verifyReport.brokenAtSequence ?? "?"}`}
                  </dd>
                </div>
                <div>
                  <dt className="text-[#475467]">External checkpoint</dt>
                  <dd className="font-mono font-medium">
                    {verifyReport.checkpointStatus} ({verifyReport.anchoredEvents} anchored /{" "}
                    {verifyReport.unanchoredEvents} unanchored)
                  </dd>
                </div>
                <div>
                  <dt className="text-[#475467]">Trust store &amp; Witness</dt>
                  <dd className="font-mono font-medium break-all">
                    {verifyReport.trustStoreVerified
                      ? `Trusted (${verifyReport.trustStoreRootFingerprint?.slice(0, 12)}...)`
                      : "Not verified"}{" "}
                    · {verifyReport.witnessVerified ? `Witness OK (${verifyReport.witnessTrustDomain})` : "No witness"}
                  </dd>
                </div>
                {verifyReport.archiveVersionId && (
                  <div className="sm:col-span-2">
                    <dt className="text-[#475467]">Archive Object Lock version</dt>
                    <dd className="font-mono break-all">
                      {verifyReport.archiveVersionId} · retain until {verifyReport.archiveRetainUntil ?? "unknown"}
                    </dd>
                  </div>
                )}
              </dl>

              {verifyReport.errors.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[#b42318]">
                  {verifyReport.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              )}
              {verifyReport.warnings.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[#b54708]">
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

      {/* Signing Key History (Informational Control Plane View) */}
      {signingKeys.length > 0 && (
        <DataTableCard
          title={`Public Signing Key History (${signingKeys.length})`}
          subtitle="Informational Control Plane inventory. Offline audits must verify against an independently pinned Trust Store."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#eaecf0] bg-[#f9fafb] text-[#667085]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Key ID (kid)</th>
                  <th className="px-4 py-2.5 font-medium">Purpose</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Created</th>
                  <th className="px-4 py-2.5 font-medium">Grace / Revocation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecf0]">
                {signingKeys.map((k) => (
                  <tr key={k.kid} className="hover:bg-[#f9fafb]">
                    <td className="px-4 py-2.5 font-mono font-medium text-[#101828]">{k.kid}</td>
                    <td className="px-4 py-2.5 font-mono text-[#475467]">{k.purpose}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                          k.status === "active"
                            ? "border-[#abefc6] bg-[#ecfdf3] text-[#067647]"
                            : k.status === "grace"
                              ? "border-[#fedf89] bg-[#fffaeb] text-[#b54708]"
                              : k.status === "revoked"
                                ? "border-[#fecdca] bg-[#fef3f2] text-[#b42318]"
                                : "border-[#e4e7ec] bg-[#f9fafb] text-[#667085]"
                        }`}
                      >
                        {k.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[#667085] tabular-nums whitespace-nowrap">
                      {k.created_at}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[#667085] tabular-nums">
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
            <div className="px-4 py-2.5 border-t border-[#eaecf0] bg-[#f9fafb] text-[11px] text-[#475467]">
              {keyLimitations[0]}
            </div>
          )}
        </DataTableCard>
      )}

      {/* Tenant-Wide Audit Exports */}
      <section className="console-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-[#101828]">Tenant-Wide Redacted Audit Export</h2>
            <p className="text-[12px] text-[#667085]">
              Downloads all tenant-scoped hash-chained audit events for your current organization.
            </p>
          </div>
          {canExportAudit ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("jsonl")}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#101828] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[#1d2939] disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportBusy === "jsonl" ? "Exporting..." : "Export Redacted JSONL"}
              </button>
              <button
                type="button"
                disabled={exportBusy !== null}
                onClick={() => void runExport("csv")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d0d5dd] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#344054] hover:bg-[#f9fafb] disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                {exportBusy === "csv" ? "Exporting..." : "Export Redacted CSV"}
              </button>
            </div>
          ) : (
            <span className="text-[12px] text-[#667085]">
              Requires <code>auditor</code>, <code>security_admin</code>, or <code>org_owner</code>.
            </span>
          )}
        </div>

        {previewText && (
          <div className="pt-2 border-t border-[#eaecf0] space-y-2">
            <button
              type="button"
              onClick={() => setShowPreview((v) => !v)}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[#1d4ed8] hover:underline"
            >
              {showPreview ? "Hide raw export preview" : "Show raw export preview"}
              {showPreview ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showPreview && (
              <pre className="max-h-80 overflow-auto rounded-lg border border-[#eaecf0] bg-[#f9fafb] p-3 font-mono text-[11px] text-[#101828]">
                {previewText}
              </pre>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
