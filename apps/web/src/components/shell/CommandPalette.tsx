import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Search, Server, X } from "lucide-react";
import type { EnvironmentInfo } from "../../api";
import { CONSOLE_NAV_ITEMS } from "./navConfig";

export function CommandPalette({
  open,
  onClose,
  environments,
  onSelectEnvironment,
}: {
  open: boolean;
  onClose: () => void;
  environments: EnvironmentInfo[];
  onSelectEnvironment: (envId: string) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const q = query.trim().toLowerCase();

  const matchedRoutes = useMemo(() => {
    if (!q) return CONSOLE_NAV_ITEMS;
    return CONSOLE_NAV_ITEMS.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.section.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.includes(q))
    );
  }, [q]);

  const matchedEnvs = useMemo(() => {
    if (!q) return environments.slice(0, 4);
    return environments.filter((env) => env.name.toLowerCase().includes(q) || env.id.toLowerCase().includes(q));
  }, [environments, q]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search Handrail console"
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/35 px-4 pt-[12vh] backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[#e4e7ec] bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[#eaecf0] px-3.5 py-2.5">
          <Search className="h-4 w-4 text-[#667085] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page, workflow, or accessible environment…"
            aria-label="Command search input"
            className="w-full bg-transparent text-[13px] text-[#101828] placeholder:text-[#98a2b3] focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close search"
            onClick={onClose}
            className="rounded p-1 text-[#667085] hover:bg-[#f2f4f7] hover:text-[#101828]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-2 space-y-3">
          {matchedRoutes.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-[#667085]">Navigation</div>
              <div className="space-y-0.5">
                {matchedRoutes.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        navigate(item.to);
                        onClose();
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] text-[#101828] hover:bg-[#f2f4f7]"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className="h-4 w-4 text-[#667085] shrink-0" />
                        <span className="font-medium truncate">{item.label}</span>
                        <span className="text-[11px] text-[#667085]">{item.section}</span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-[#98a2b3] shrink-0" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {matchedEnvs.length > 0 && (
            <div>
              <div className="px-2.5 py-1 text-[11px] font-medium text-[#667085]">
                Accessible environments (active tenant only)
              </div>
              <div className="space-y-0.5">
                {matchedEnvs.map((env) => (
                  <button
                    key={env.id}
                    type="button"
                    onClick={() => {
                      onSelectEnvironment(env.id);
                      navigate(`/systems?environment=${encodeURIComponent(env.id)}`);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] text-[#101828] hover:bg-[#f2f4f7]"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Server className="h-4 w-4 text-[#667085] shrink-0" />
                      <span className="font-mono text-[12px] font-medium truncate">{env.name}</span>
                      <span className="rounded bg-[#f2f4f7] px-1.5 py-0.5 text-[11px] text-[#475467]">
                        {env.write_enabled ? "Write-enabled" : "Shadow-only"}
                      </span>
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-[#98a2b3] shrink-0" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {matchedRoutes.length === 0 && matchedEnvs.length === 0 && (
            <div className="px-4 py-6 text-center text-[12px] text-[#667085]">
              No matching console routes or accessible environments for “{query}”.
            </div>
          )}
        </div>

        <div className="border-t border-[#eaecf0] bg-[#f9fafb] px-3.5 py-2 text-[11px] text-[#667085] flex items-center justify-between">
          <span>Scoped strictly to your active organization session</span>
          <span className="font-mono">Esc to close</span>
        </div>
      </div>
    </div>
  );
}
