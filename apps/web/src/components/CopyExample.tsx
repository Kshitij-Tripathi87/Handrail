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
          <span className="text-xs font-medium text-slate-800">{label}</span>
          {description && <p className="text-xs text-slate-500 mt-0.5">{description}</p>}
        </div>
        <div className="flex items-center gap-2">
          <span role="status" className="text-xs text-slate-600">
            {status === "copied"
              ? "Copied"
              : status === "fallback"
              ? "Select the code below and copy manually."
              : ""}
          </span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {status === "copied" ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            Copy {label}
          </button>
        </div>
      </div>
      <pre
        aria-label={label}
        className={`overflow-x-auto rounded-md bg-slate-900 ${
          compact ? "p-2.5 text-[11px]" : "p-3.5 text-xs"
        } leading-relaxed text-slate-100`}
      >
        {value}
      </pre>
    </div>
  );
}
