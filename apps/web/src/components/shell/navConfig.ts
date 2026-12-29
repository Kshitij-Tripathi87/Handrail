import type React from "react";
import {
  Activity,
  AlertOctagon,
  Bell,
  Bot,
  CreditCard,
  FileCheck2,
  GitBranch,
  History,
  LayoutDashboard,
  Plug,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Users,
} from "lucide-react";

export type NavSectionName = "Operations" | "Infrastructure" | "Governance & Trust" | "Administration";

export interface ConsoleNavItem {
  id: string;
  to: string;
  aliases?: string[];
  label: string;
  section: NavSectionName;
  icon: React.ComponentType<{ className?: string }>;
  keywords: string[];
}

export const NAV_SECTIONS: readonly NavSectionName[] = [
  "Operations",
  "Infrastructure",
  "Governance & Trust",
  "Administration",
];

export const CONSOLE_NAV_ITEMS: readonly ConsoleNavItem[] = [
  // Operations
  {
    id: "overview",
    to: "/",
    label: "Overview",
    section: "Operations",
    icon: LayoutDashboard,
    keywords: ["command center", "kpis", "health", "summary", "home"],
  },
  {
    id: "approvals",
    to: "/approvals",
    label: "Approvals",
    section: "Operations",
    icon: ShieldCheck,
    keywords: ["review", "approve", "reject", "queue", "mfa", "exact action"],
  },
  {
    id: "proposals",
    to: "/actions",
    aliases: ["/proposals"],
    label: "Proposals & Executions",
    section: "Operations",
    icon: Activity,
    keywords: ["actions", "proposals", "executions", "ledger", "timeline", "reconciliation", "undo"],
  },
  {
    id: "alerts",
    to: "/alerts",
    label: "Alerts",
    section: "Operations",
    icon: Bell,
    keywords: ["signals", "attention", "dead letter", "warnings"],
  },
  {
    id: "incidents",
    to: "/incidents",
    label: "Incidents",
    section: "Operations",
    icon: AlertOctagon,
    keywords: ["recovery", "reconciliation", "intervention", "investigation"],
  },
  {
    id: "activity",
    to: "/activity",
    label: "Activity",
    section: "Operations",
    icon: History,
    keywords: ["audit", "events", "log", "timeline", "who did what"],
  },
  // Infrastructure
  {
    id: "agents",
    to: "/agents",
    label: "Agents & Edge",
    section: "Infrastructure",
    icon: Bot,
    keywords: ["agents", "sdk", "mcp", "tokens", "delegations", "edge"],
  },
  {
    id: "systems",
    to: "/systems",
    label: "Systems & Environments",
    section: "Infrastructure",
    icon: Server,
    keywords: ["systems", "environments", "edge", "kill switch", "databases", "heartbeat"],
  },
  {
    id: "integrations",
    to: "/integrations",
    label: "Integrations",
    section: "Infrastructure",
    icon: Plug,
    keywords: ["mcp", "postgresql", "mysql", "kubernetes", "sso", "connectors"],
  },
  // Governance & Trust
  {
    id: "policies",
    to: "/policies",
    label: "Policies",
    section: "Governance & Trust",
    icon: Shield,
    keywords: ["rules", "simulate", "publish", "authorization", "deterministic"],
  },
  {
    id: "evidence",
    to: "/evidence",
    label: "Evidence & Verification",
    section: "Governance & Trust",
    icon: FileCheck2,
    keywords: ["five truths", "bundle", "checkpoint", "witness", "offline verifier", "merkle", "audit"],
  },
  // Administration
  {
    id: "team",
    to: "/organization",
    aliases: ["/invitations/accept", "/team"],
    label: "Team & Access",
    section: "Administration",
    icon: Users,
    keywords: ["organization", "members", "invitations", "roles", "rbac", "sso"],
  },
  {
    id: "billing",
    to: "/billing",
    label: "Usage & Billing",
    section: "Administration",
    icon: CreditCard,
    keywords: ["subscription", "seats", "quota", "invoices", "plan", "razorpay"],
  },
  {
    id: "settings",
    to: "/settings",
    label: "Settings",
    section: "Administration",
    icon: Settings,
    keywords: ["session", "security", "webhooks", "retention", "preferences"],
  },
];

export function matchNavItem(pathname: string): ConsoleNavItem | undefined {
  return CONSOLE_NAV_ITEMS.find((item) => {
    if (item.to === "/") return pathname === "/";
    if (pathname === item.to) return true;
    return Boolean(item.aliases?.includes(pathname));
  });
}

export { GitBranch };
