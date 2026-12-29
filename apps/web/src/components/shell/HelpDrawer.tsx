import React, { useEffect } from "react";
import { Link } from "react-router-dom";
import { BookOpen, Lock, ShieldCheck, Terminal, X } from "lucide-react";

export function HelpDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Handrail Help and Support"
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/30 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-white h-full border-l border-[#e4e7ec] shadow-xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#eaecf0] px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-[#101828]">Help &amp; Support</h2>
            <p className="text-[12px] text-[#667085]">Handrail Agent Execution Control Plane (Shadow-only beta)</p>
          </div>
          <button
            type="button"
            aria-label="Close help panel"
            onClick={onClose}
            className="rounded-md p-1.5 text-[#667085] hover:bg-[#f2f4f7] hover:text-[#101828]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-[13px] text-[#475467]">
          <div className="rounded-lg border border-[#b2ddff] bg-[#eff8ff] p-3.5 space-y-1 text-[12px] text-[#175cd3]">
            <div className="font-semibold flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              Shadow-only execution boundary (Gate G7 disabled)
            </div>
            <p className="leading-relaxed">
              Customer environments evaluate policy and preview redacted diffs with zero target database writes. Target
              credentials remain inside your outbound-only Edge Gateway.
            </p>
          </div>

          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-[#101828] flex items-center gap-1.5">
              <BookOpen className="w-4 h-4 text-[#1d4ed8]" />
              Quick navigation
            </h3>
            <ul className="space-y-1.5 text-[12px]">
              <li>
                <Link to="/systems" onClick={onClose} className="font-medium text-[#1d4ed8] hover:underline">
                  Enroll outbound-only Edge Gateway
                </Link>{" "}
                — Docker Compose and Kubernetes Helm deployment manifests.
              </li>
              <li>
                <Link to="/agents" onClick={onClose} className="font-medium text-[#1d4ed8] hover:underline">
                  Register scoped AI agent &amp; copy SDK quickstart
                </Link>{" "}
                — TypeScript, Python, and MCP client examples.
              </li>
              <li>
                <Link to="/evidence" onClick={onClose} className="font-medium text-[#1d4ed8] hover:underline">
                  Verify portable EvidenceBundleV2 offline
                </Link>{" "}
                — Five independent truths and public-key trust store bootstrap.
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-[#101828] flex items-center gap-1.5">
              <Terminal className="w-4 h-4 text-[#1d4ed8]" />
              Offline Evidence CLI
            </h3>
            <pre className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-3 text-[11px] overflow-x-auto text-[#101828]">
{`node packages/verify/dist/cli.js \\
  --bundle handrail-evidence-<proposal-id>.json \\
  --trust-store handrail-evidence-trust.json`}
            </pre>
            <p className="text-[12px] text-[#667085]">
              Verifies canonical v2 event hashes, Ed25519 Signed Tree Heads, RFC 9162 Merkle inclusion proofs, and
              Witness receipts offline with zero shared HMAC secrets.
            </p>
          </section>

          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-[#101828] flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#1d4ed8]" />
              Keyboard shortcuts
            </h3>
            <div className="rounded-lg border border-[#e4e7ec] divide-y divide-[#eaecf0] text-[12px]">
              <div className="px-3 py-2 flex items-center justify-between">
                <span>Open global search</span>
                <kbd className="rounded border border-[#d0d5dd] bg-[#f9fafb] px-1.5 py-0.5 font-mono text-[11px]">
                  Ctrl / ⌘ K
                </kbd>
              </div>
              <div className="px-3 py-2 flex items-center justify-between">
                <span>Close active drawer or dialog</span>
                <kbd className="rounded border border-[#d0d5dd] bg-[#f9fafb] px-1.5 py-0.5 font-mono text-[11px]">
                  Esc
                </kbd>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
