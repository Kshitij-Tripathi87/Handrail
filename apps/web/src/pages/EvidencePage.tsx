import React, { useState } from "react";
import { consoleApi, ConsoleApiError, type SessionInfo } from "../api";
import { UnauthenticatedBanner } from "../components/UnauthenticatedBanner";

export function EvidencePage({ session }: { session: SessionInfo | null }) {
  const [previewText, setPreviewText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  if (!session) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">Evidence &amp; Audit Exports</h1>
        <UnauthenticatedBanner />
      </div>
    );
  }

  const runExport = async (fmt: "jsonl" | "csv") => {
    setErr(null);
    try {
      const body = await consoleApi.exportAudit(fmt);
      setPreviewText(body);
    } catch (e: unknown) {
      setErr(e instanceof ConsoleApiError ? `[${e.code}] ${e.message}` : "Export failed");
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Evidence &amp; Audit Exports</h1>
      <div className="rounded border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900">
        <strong>Verification Boundary Disclosure:</strong> Audit hash chains detect retroactive modification within
        archived entries. External WORM checkpoint anchoring is required to detect privileged database tail rewrites.
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => void runExport("jsonl")}
          className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          Export Redacted JSONL
        </button>
        <button
          type="button"
          onClick={() => void runExport("csv")}
          className="rounded border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Export Redacted CSV
        </button>
      </div>
      {err && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}
      {previewText && (
        <pre className="max-h-96 overflow-auto rounded-lg border border-slate-200 bg-white p-4 font-mono text-xs">
          {previewText}
        </pre>
      )}
    </div>
  );
}
