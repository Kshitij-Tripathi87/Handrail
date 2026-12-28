import React, { useState } from "react";

export function CopyExample({ label, value }: {label: string; value: string}) {
  const [message, setMessage] = useState("");
  return <div className="min-w-0 space-y-1">
    <button type="button" className="text-sm text-sky-800 underline" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setMessage("Copied"); }
      catch { setMessage("Select the text below and copy it manually."); }
    }}>Copy {label}</button>
    <span role="status" className="ml-2 text-xs">{message}</span>
    <pre aria-label={label} className="overflow-x-auto rounded bg-slate-900 p-3 text-xs text-slate-100">{value}</pre>
  </div>;
}
