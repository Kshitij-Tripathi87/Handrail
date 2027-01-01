import {
  Activity,
  Bell,
  Bot,
  CreditCard,
  FileCheck2,
  GitBranch,
  LayoutDashboard,
  Server,
  Settings,
  Shield,
  ShieldCheck,
  Users,
  type LucideIcon,
} from "lucide-react";

export type NavSectionName = "Operations" | "Infrastructure" | "Governance" | "Admin";

export interface NavSubTab {
  to: string;
  label: string;
  aliases?: readonly string[];
}

export interface ConsoleNavItem {
  id: string;
  to: string;
  aliases?: readonly string[];
  label: string;
  section: NavSectionName;
  icon: LucideIcon;
  keywords: readonly string[];
  subTabs?: readonly NavSubTab[];
}

export const NAV_SECTIONS: readonly NavSectionName[] = [
  "Operations",
  "Infrastructure",
  "Governance",
  "Admin",
];

export const CONSOLE_NAV_ITEMS: readonly ConsoleNavItem[] = [
  // Operations (4)
  {
    id: "overview",
    to: "/",
    label: "Overview",
    section: "Operations",
    icon: LayoutDashboard,
    keywords: ["command center", "kpis", "health", "summary", "home", "dashboard"],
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
    to: "/proposals",
    aliases: ["/actions"],
    label: "Proposals",
    section: "Operations",
    icon: Activity,
    keywords: ["actions", "proposals", "executions", "trace", "diff", "ledger", "reconciliation", "undo"],
  },
  {
    id: "alerts",
    to: "/alerts",
    aliases: ["/incidents", "/recovery"],
    label: "Alerts & Incidents",
    section: "Operations",
    icon: Bell,
    keywords: ["alerts", "incidents", "signals", "attention", "dead letter", "recovery", "investigation"],
    subTabs: [
      { to: "/alerts", label: "Alerts" },
      { to: "/incidents", label: "Incidents" },
      { to: "/recovery", label: "Recovery" },
    ],
  },
  // Infrastructure (2)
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
    aliases: ["/integrations"],
    label: "Systems & Integrations",
    section: "Infrastructure",
    icon: Server,
    keywords: ["systems", "environments", "integrations", "edge", "kill switch", "postgresql", "mysql", "mcp", "connectors"],
    subTabs: [
      { to: "/systems", label: "Environments" },
      { to: "/integrations", label: "Integrations" },
    ],
  },
  // Governance (2)
  {
    id: "policies",
    to: "/policies",
    label: "Policies",
    section: "Governance",
    icon: Shield,
    keywords: ["rules", "simulate", "publish", "authorization", "deterministic", "versions", "diff"],
  },
  {
    id: "evidence",
    to: "/evidence",
    aliases: ["/activity"],
    label: "Evidence & Audit",
    section: "Governance",
    icon: FileCheck2,
    keywords: ["five truths", "bundle", "checkpoint", "witness", "offline verifier", "merkle", "audit", "activity", "events", "log"],
    subTabs: [
      { to: "/evidence", label: "Verification" },
      { to: "/activity", label: "Audit log" },
    ],
  },
  // Admin (3)
  {
    id: "team",
    to: "/team",
    aliases: ["/organization", "/invitations/accept"],
    label: "Team & Access",
    section: "Admin",
    icon: Users,
    keywords: ["organization", "members", "invitations", "roles", "rbac", "sso"],
  },
  {
    id: "billing",
    to: "/billing",
    label: "Billing",
    section: "Admin",
    icon: CreditCard,
    keywords: ["usage", "subscription", "seats", "quota", "invoices", "plan", "razorpay"],
  },
  {
    id: "settings",
    to: "/settings",
    label: "Settings",
    section: "Admin",
    icon: Settings,
    keywords: ["session", "security", "webhooks", "retention", "preferences", "theme"],
  },
];

export function matchNavItem(pathname: string): ConsoleNavItem | undefined {
  return CONSOLE_NAV_ITEMS.find((item) => {
    if (item.to === "/") return pathname === "/";
    if (pathname === item.to) return true;
    return Boolean(item.aliases?.includes(pathname));
  });
}

export function matchSubTab(item: ConsoleNavItem | undefined, pathname: string): NavSubTab | undefined {
  if (!item?.subTabs) return undefined;
  return item.subTabs.find((t) => t.to === pathname || Boolean(t.aliases?.includes(pathname)));
}

export { GitBranch };
