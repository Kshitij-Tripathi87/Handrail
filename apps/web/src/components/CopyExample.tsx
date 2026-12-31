import React, { useState } from "react";
import { Check, Copy } from "lucide-react";

export function CopyExample({
  label,
  value,
  description,
  compact = false,
}: {
  label: string;
  value: string;
  description?: string;
  compact?: boolean;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "fallback">("idle");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
      window.setTimeout(() => setStatus("idle"), 2500);
    } catch {
      setStatus("fallback");
    }
  };

  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="text-[12.5px] font-medium text-ink">{label}</span>
          {description && <p className="text-[12px] text-ink-muted mt-0.5">{description}</p>}
        </div>
        <div className="flex items-center gap-2">
          <span role="status" className="text-[12px] text-ink-secondary">
            {status === "copied"
              ? "Copied"
              : status === "fallback"
              ? "Select the code below and copy manually."
              : ""}
          </span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="btn-secondary h-7 px-2.5 text-[11.5px]"
          >
            {status === "copied" ? (
              <Check className="w-3.5 h-3.5 text-status-ok" strokeWidth={1.5} />
            ) : (
              <Copy className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
            Copy {label}
          </button>
        </div>
      </div>
      <pre
        aria-label={label}
        className={`code-block ${compact ? "p-2.5 text-[11.5px]" : "p-3.5 text-[12px]"}`}
      >
        {value}
      </pre>
    </div>
  );
}
