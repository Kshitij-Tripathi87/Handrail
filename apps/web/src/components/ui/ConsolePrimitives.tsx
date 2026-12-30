import React from "react";
import { Link, useLocation } from "react-router-dom";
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
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1 text-[13.5px] text-ink-secondary max-w-3xl leading-relaxed">
            {subtitle}
          </p>
        )}
        {meta && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-ink-muted">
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

export function DottedDivider({ className = "my-6" }: { className?: string }) {
  return <hr className={`console-divider-dotted ${className}`} />;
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
  columns = 4,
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
      className={`console-card grid ${gridCols} divide-y sm:divide-y-0 sm:divide-x divide-hairline overflow-hidden`}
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
  iconBg = "bg-surface-subtle text-ink-secondary border border-hairline",
  valueTone = "text-ink",
  to,
  onClick,
  active = false,
  testId,
}: StatCellProps) {
  const inner = (
    <div className="flex items-center gap-3.5">
      {icon && (
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${iconBg}`}
          aria-hidden="true"
        >
          {icon}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-medium text-ink-muted truncate">{label}</div>
        <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span
            data-testid={testId}
            className={`text-[24px] leading-7 font-semibold tracking-[-0.02em] tabular-nums ${valueTone}`}
          >
            {value}
          </span>
          {sublabel && <span className="text-[12px] text-ink-muted truncate">{sublabel}</span>}
        </div>
      </div>
    </div>
  );

  const baseClass = `relative block w-full text-left px-5 py-4 transition-colors ${
    active
      ? "bg-surface-hover after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-accent"
      : "hover:bg-surface-hover"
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
  return <div className="px-5 py-4">{inner}</div>;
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
      className="inline-flex flex-wrap items-center rounded-lg border border-hairline bg-surface-subtle p-0.5 text-[12px]"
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
                ? "bg-surface text-ink shadow-surface ring-1 ring-inset ring-border-strong"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span
                className={`tabular-nums text-[11px] ${
                  selected ? "text-accent-ink" : "text-ink-muted"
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

export function RouteSubTabs({
  tabs,
  ariaLabel,
}: {
  tabs: ReadonlyArray<{ to: string; label: string; aliases?: readonly string[] }>;
  ariaLabel: string;
}) {
  const location = useLocation();
  return (
    <nav
      aria-label={ariaLabel}
      className="mb-5 flex items-center gap-1 border-b border-hairline"
    >
      {tabs.map((tab) => {
        const active =
          location.pathname === tab.to || Boolean(tab.aliases?.includes(location.pathname));
        return (
          <Link
            key={tab.to}
            to={tab.to}
            aria-current={active ? "page" : undefined}
            className={`relative -mb-px px-3.5 py-2.5 text-[13px] font-medium transition-colors ${
              active
                ? "text-ink border-b-2 border-accent"
                : "text-ink-secondary hover:text-ink border-b-2 border-transparent"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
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
    <div className="rounded-xl border border-hairline bg-surface-subtle px-6 py-10 text-center space-y-2">
      <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-surface border border-hairline text-ink-muted">
        <Info className="w-4 h-4" aria-hidden="true" />
      </div>
      <div className="text-[13.5px] font-medium text-ink">{title}</div>
      <p className="text-[12.5px] text-ink-secondary max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-1.5">{action}</div>}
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
      className="rounded-xl border border-status-danger-border bg-status-danger-bg px-4 py-3 text-[12.5px] text-status-danger flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-status-danger" aria-hidden="true" />
        <div className="min-w-0">
          <strong className="font-medium">{title}</strong>{" "}
          <span className="break-words opacity-90">{message}</span>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-lg border border-status-danger-border bg-surface px-2.5 py-1 text-[12px] font-medium text-status-danger hover:bg-surface-hover shrink-0 transition-colors"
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
      className="rounded-xl border border-status-warn-border bg-status-warn-bg px-4 py-2.5 text-[12.5px] text-status-warn flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex items-start gap-2 min-w-0">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-status-warn" aria-hidden="true" />
        <span className="break-words">{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1 rounded-lg border border-status-warn-border bg-surface px-2.5 py-1 text-[12px] font-medium text-status-warn hover:bg-surface-hover shrink-0 transition-colors"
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
      className="rounded-xl border border-hairline bg-surface-subtle px-4 py-2.5 text-[12px] text-ink-secondary flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex items-center gap-2">
        <Clock className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
        <span>
          Showing snapshot last updated at <code className="text-ink">{lastUpdatedAt}</code>
        </span>
      </div>
      {onRefresh && (
        <button
          type="button"
          disabled={refreshing}
          onClick={onRefresh}
          className="inline-flex items-center gap-1 text-[12px] font-medium text-accent-ink hover:underline disabled:opacity-50"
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
        <div className="px-5 py-4 border-b border-hairline flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-[14px] font-medium text-ink">{title}</h2>}
            {subtitle && <p className="text-[12px] text-ink-muted mt-0.5">{subtitle}</p>}
          </div>
          {toolbar && <div className="flex flex-wrap items-center gap-2">{toolbar}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
