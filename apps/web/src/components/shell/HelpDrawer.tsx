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
      className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-surface-elevated h-full border-l border-border-strong shadow-popover flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-ink">Docs &amp; support</h2>
            <p className="text-[12px] text-ink-muted">Handrail Agent Execution Control Plane</p>
          </div>
          <button
            type="button"
            aria-label="Close help panel"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-[13px] text-ink-secondary">
          <div className="rounded-xl border border-status-info-border bg-status-info-bg p-4 space-y-1.5 text-[12.5px] text-status-info">
            <div className="font-medium flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              <span>Shadow-only execution boundary (Gate G7 disabled)</span>
            </div>
            <p className="leading-relaxed opacity-90">
              Customer environments evaluate deterministic policy and preview redacted diffs with zero target database
              writes. Target credentials remain strictly inside your outbound-only Edge Gateway.
            </p>
          </div>

          <section className="space-y-2.5">
            <h3 className="text-[13px] font-medium text-ink flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
              <span>Quick start</span>
            </h3>
            <ul className="space-y-2 text-[12.5px]">
              <li>
                <Link to="/systems" onClick={onClose} className="font-medium text-accent-ink hover:underline">
                  Enroll outbound-only Edge Gateway
                </Link>{" "}
                — Docker Compose and Kubernetes Helm deployment manifests.
              </li>
              <li>
                <Link to="/agents" onClick={onClose} className="font-medium text-accent-ink hover:underline">
                  Register scoped AI agent &amp; SDK snippets
                </Link>{" "}
                — TypeScript, Python, and MCP client examples.
              </li>
              <li>
                <Link to="/evidence" onClick={onClose} className="font-medium text-accent-ink hover:underline">
                  Verify portable EvidenceBundleV2 offline
                </Link>{" "}
                — Five separate truths and public-key trust store bootstrap.
              </li>
            </ul>
          </section>

          <hr className="console-divider-dotted" />

          <section className="space-y-2.5">
            <h3 className="text-[13px] font-medium text-ink flex items-center gap-2">
              <Terminal className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
              <span>Offline Evidence CLI</span>
            </h3>
            <pre className="rounded-xl border border-hairline bg-surface-subtle p-3.5 text-[11.5px] overflow-x-auto text-ink">
{`node packages/verify/dist/cli.js \\
  --bundle handrail-evidence-<proposal-id>.json \\
  --trust-store handrail-evidence-trust.json`}
            </pre>
            <p className="text-[12px] text-ink-muted leading-relaxed">
              Verifies canonical v2 event hashes, Ed25519 Signed Tree Heads, RFC 9162 Merkle inclusion proofs, and
              Witness receipts offline with zero shared HMAC secrets.
            </p>
          </section>

          <hr className="console-divider-dotted" />

          <section className="space-y-2.5">
            <h3 className="text-[13px] font-medium text-ink flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-ink-muted" strokeWidth={1.5} />
              <span>Keyboard shortcuts</span>
            </h3>
            <div className="rounded-xl border border-hairline divide-y divide-hairline text-[12px]">
              <div className="px-3.5 py-2.5 flex items-center justify-between">
                <span>Open global command search</span>
                <kbd className="rounded border border-border-strong bg-surface-subtle px-1.5 py-0.5 text-[11px] text-ink">
                  Ctrl / ⌘ K
                </kbd>
              </div>
              <div className="px-3.5 py-2.5 flex items-center justify-between">
                <span>Close active drawer or menu</span>
                <kbd className="rounded border border-border-strong bg-surface-subtle px-1.5 py-0.5 text-[11px] text-ink">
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
