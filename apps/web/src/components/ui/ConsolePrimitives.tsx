import React from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, Clock, Info, RefreshCw, ShieldAlert } from "lucide-react";

export function PageHeader({
  title,
  subtitle,
  meta,
  actions,
}: {
  title: string;
  subtitle?: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[20px] leading-7 font-semibold tracking-[-0.02em] text-[#101828]">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-0.5 text-[13px] text-[#475467] max-w-3xl leading-relaxed">
            {subtitle}
          </p>
        )}
        {meta && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#667085]">
            {meta}
          </div>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions}
        </div>
      )}
    </div>
  );
}

export interface StatCellProps {
  label: string;
  value: React.ReactNode;
  sublabel?: React.ReactNode;
  icon?: React.ReactNode;
  iconBg?: string;
  valueTone?: string;
  to?: string;
  onClick?: () => void;
  active?: boolean;
  testId?: string;
}

export function StatStrip({
  children,
  columns = 5,
}: {
  children: React.ReactNode;
  columns?: 4 | 5;
}) {
  const gridCols =
    columns === 4
      ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
      : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-5";
  return (
    <section
      aria-label="Key operational metrics"
      className={`console-card grid ${gridCols} divide-y sm:divide-y-0 sm:divide-x divide-[#eaecf0] overflow-hidden`}
    >
      {children}
    </section>
  );
}

export function StatCell({
  label,
  value,
  sublabel,
  icon,
  iconBg = "bg-[#f2f4f7] text-[#475467]",
  valueTone = "text-[#101828]",
  to,
  onClick,
  active = false,
  testId,
}: StatCellProps) {
  const inner = (
    <div className="flex items-start gap-3">
      {icon && (
        <div
          className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${iconBg}`}
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-medium text-[#667085] truncate">{label}</div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span
            data-testid={testId}
            className={`text-[22px] leading-7 font-semibold tracking-[-0.02em] tabular-nums ${valueTone}`}
          >
            {value}
          </span>
          {sublabel && <span className="text-[12px] text-[#667085] truncate">{sublabel}</span>}
        </div>
      </div>
    </div>
  );

  const baseClass = `block w-full text-left px-4 py-3.5 transition-colors ${
    active ? "bg-[#eff4ff]/70" : "hover:bg-[#f9fafb]"
  }`;

  if (to) {
    return (
      <Link to={to} className={baseClass}>
        {inner}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={baseClass}>
        {inner}
      </button>
    );
  }
  return <div className="px-4 py-3.5">{inner}</div>;
}

export function SegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: Array<{ value: T; label: string; count?: number }>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex flex-wrap items-center rounded-lg border border-[#e4e7ec] bg-[#f9fafb] p-0.5 text-[12px]"
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(opt.value)}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
              selected
                ? "bg-white text-[#101828] shadow-[0_1px_2px_rgba(16,24,40,0.06)] ring-1 ring-inset ring-[#e4e7ec]"
                : "text-[#475467] hover:text-[#101828]"
            }`}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span
                className={`tabular-nums text-[11px] ${
                  selected ? "text-[#1d4ed8]" : "text-[#667085]"
                }`}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-[#e4e7ec] bg-[#f9fafb] px-6 py-8 text-center space-y-2">
      <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-white border border-[#e4e7ec] text-[#667085]">
        <Info className="w-4 h-4" aria-hidden="true" />
      </div>
      <div className="text-[13px] font-semibold text-[#101828]">{title}</div>
      <p className="text-[12px] text-[#475467] max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="rounded-xl border border-[#fecdca] bg-[#fef3f2] px-4 py-3 text-[12px] text-[#b42318] flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#d92d20]" aria-hidden="true" />
        <div className="min-w-0">
          <strong className="font-semibold">{title}</strong>{" "}
          <span className="break-words">{message}</span>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1 rounded-md border border-[#fecdca] bg-white px-2.5 py-1 text-[12px] font-medium text-[#b42318] hover:bg-[#fef3f2] shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      )}
    </div>
  );
}

export function PartialFailureNotice({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="status"
      className="rounded-lg border border-[#fedf89] bg-[#fffaeb] px-3.5 py-2.5 text-[12px] text-[#b54708] flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex items-start gap-2 min-w-0">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#dc6803]" aria-hidden="true" />
        <span className="break-words">{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1 rounded-md border border-[#fedf89] bg-white px-2.5 py-1 text-[12px] font-medium text-[#b54708] hover:bg-[#fffaeb] shrink-0"
        >
          <RefreshCw className="w-3 h-3" />
          Retry
        </button>
      )}
    </div>
  );
}

export function StaleDataNotice({
  lastUpdatedAt,
  onRefresh,
  refreshing = false,
}: {
  lastUpdatedAt: string;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  return (
    <div
      role="status"
      className="rounded-lg border border-[#e4e7ec] bg-[#f9fafb] px-3.5 py-2 text-[12px] text-[#475467] flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex items-center gap-2">
        <Clock className="w-3.5 h-3.5 text-[#667085] shrink-0" aria-hidden="true" />
        <span>
          Showing snapshot last updated at <code className="text-[#101828]">{lastUpdatedAt}</code>.
        </span>
      </div>
      {onRefresh && (
        <button
          type="button"
          disabled={refreshing}
          onClick={onRefresh}
          className="inline-flex items-center gap-1 text-[12px] font-medium text-[#1d4ed8] hover:underline disabled:opacity-50"
        >
          <RefreshCw className="w-3 h-3" />
          Refresh now
        </button>
      )}
    </div>
  );
}

export function DataTableCard({
  title,
  subtitle,
  toolbar,
  children,
}: {
  title?: string;
  subtitle?: string;
  toolbar?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="console-card overflow-hidden">
      {(title || toolbar) && (
        <div className="px-4 py-3.5 border-b border-[#eaecf0] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-semibold text-[#101828]">{title}</h2>}
            {subtitle && <p className="text-[12px] text-[#667085] mt-0.5">{subtitle}</p>}
          </div>
          {toolbar && <div className="flex flex-wrap items-center gap-2">{toolbar}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
