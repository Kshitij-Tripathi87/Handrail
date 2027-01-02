import {
  Activity,
  Bot,
  GitBranch,
  LayoutDashboard,
  Shield,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";

export type NavSectionName = "Console";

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

export const NAV_SECTIONS: readonly NavSectionName[] = ["Console"];

export const CONSOLE_NAV_ITEMS: readonly ConsoleNavItem[] = [
  {
    id: "overview",
    to: "/",
    label: "Overview",
    section: "Console",
    icon: LayoutDashboard,
    keywords: ["kpis", "health", "summary", "home", "dashboard"],
  },
  {
    id: "approvals",
    to: "/approvals",
    label: "Approvals",
    section: "Console",
    icon: ShieldCheck,
    keywords: ["review", "approve", "reject", "queue", "mfa"],
  },
  {
    id: "proposals",
    to: "/proposals",
    aliases: ["/actions"],
    label: "Proposals",
    section: "Console",
    icon: Activity,
    keywords: ["actions", "proposals", "executions", "diff", "ledger", "evidence"],
  },
  {
    id: "agents",
    to: "/agents",
    aliases: ["/systems"],
    label: "Agents & Edge",
    section: "Console",
    icon: Bot,
    keywords: ["agents", "mcp", "sdk", "tokens", "edge", "environments"],
  },
  {
    id: "policies",
    to: "/policies",
    label: "Policies",
    section: "Console",
    icon: Shield,
    keywords: ["rules", "simulate", "publish", "authorization", "versions", "diff"],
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
