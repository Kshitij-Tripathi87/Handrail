import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Moon, Search, Server, Sun, X } from "lucide-react";
import type { EnvironmentInfo } from "../../api";
import { useTheme } from "../../lib/theme";
import { CONSOLE_NAV_ITEMS } from "./navConfig";

interface PaletteEntry {
  id: string;
  group: "Navigation" | "Environments" | "Appearance";
  label: string;
  meta: string;
  icon: React.ReactNode;
  onSelect: () => void;
}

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
  const { theme, toggleTheme } = useTheme();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const q = query.trim().toLowerCase();

  const entries = useMemo<PaletteEntry[]>(() => {
    const navEntries: PaletteEntry[] = CONSOLE_NAV_ITEMS.filter(
      (item) =>
        !q ||
        item.label.toLowerCase().includes(q) ||
        item.section.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.includes(q))
    ).map((item) => {
      const Icon = item.icon;
      return {
        id: `nav-${item.id}`,
        group: "Navigation",
        label: item.label,
        meta: item.section,
        icon: <Icon className="h-4 w-4 text-ink-muted shrink-0" strokeWidth={1.5} />,
        onSelect: () => {
          navigate(item.to);
          onClose();
        },
      };
    });

    const envEntries: PaletteEntry[] = (q ? environments : environments.slice(0, 4))
      .filter((env) => !q || env.name.toLowerCase().includes(q) || env.id.toLowerCase().includes(q))
      .map((env) => ({
        id: `env-${env.id}`,
        group: "Environments",
        label: env.name,
        meta: env.write_enabled ? "Write-enabled" : "Shadow-only",
        icon: <Server className="h-4 w-4 text-ink-muted shrink-0" strokeWidth={1.5} />,
        onSelect: () => {
          onSelectEnvironment(env.id);
          navigate(`/systems?environment=${encodeURIComponent(env.id)}`);
          onClose();
        },
      }));

    const appearanceMatches =
      !q || "theme dark light graphite kestrel appearance".includes(q) || q.includes("theme");
    const themeEntries: PaletteEntry[] = appearanceMatches
      ? [
          {
            id: "action-toggle-theme",
            group: "Appearance",
            label: theme === "dark" ? "Switch to Kestrel Light theme" : "Switch to Graphite Dark theme",
            meta: theme === "dark" ? "Currently Dark" : "Currently Light",
            icon:
              theme === "dark" ? (
                <Sun className="h-4 w-4 text-ink-muted shrink-0" strokeWidth={1.5} />
              ) : (
                <Moon className="h-4 w-4 text-ink-muted shrink-0" strokeWidth={1.5} />
              ),
            onSelect: () => {
              toggleTheme();
              onClose();
            },
          },
        ]
      : [];

    return [...navEntries, ...envEntries, ...themeEntries];
  }, [environments, navigate, onClose, onSelectEnvironment, q, theme, toggleTheme]);

  useEffect(() => {
    setActiveIndex(0);
  }, [q, open]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (entries.length > 0 ? (i + 1) % entries.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => (entries.length > 0 ? (i - 1 + entries.length) % entries.length : 0));
      } else if (e.key === "Enter" && entries[activeIndex]) {
        e.preventDefault();
        entries[activeIndex].onSelect();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [activeIndex, entries, open, onClose]);

  if (!open) return null;

  const groups: Array<PaletteEntry["group"]> = ["Navigation", "Environments", "Appearance"];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Search Handrail console"
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-border-strong bg-surface-elevated shadow-popover"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-hairline px-4 py-3">
          <Search className="h-4 w-4 text-ink-muted shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page, environment, or theme"
            aria-label="Command search input"
            className="w-full bg-transparent text-[13.5px] text-ink placeholder:text-ink-muted focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close search"
            onClick={onClose}
            className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-2 space-y-3">
          {groups.map((group) => {
            const groupItems = entries.filter((e) => e.group === group);
            if (groupItems.length === 0) return null;
            return (
              <div key={group}>
                <div className="px-2.5 py-1 text-[11px] font-medium text-ink-muted">{group}</div>
                <div className="space-y-0.5">
                  {groupItems.map((entry) => {
                    const idx = entries.indexOf(entry);
                    const highlighted = idx === activeIndex;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={entry.onSelect}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors ${
                          highlighted
                            ? "bg-surface-hover text-ink"
                            : "text-ink-secondary hover:bg-surface-hover/70 hover:text-ink"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {entry.icon}
                          <span className="font-medium truncate">{entry.label}</span>
                          <span className="text-[11.5px] text-ink-muted truncate">{entry.meta}</span>
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 text-ink-muted shrink-0" strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {entries.length === 0 && (
            <div className="px-4 py-8 text-center text-[12.5px] text-ink-muted">
              No matching routes or environments for “{query}”.
            </div>
          )}
        </div>

        <div className="border-t border-hairline bg-surface-subtle px-4 py-2 text-[11px] text-ink-muted flex items-center justify-between">
          <span>Scoped strictly to your active organization</span>
          <span className="mono">↑↓ navigate · ↵ open · Esc close</span>
        </div>
      </div>
    </div>
  );
}
