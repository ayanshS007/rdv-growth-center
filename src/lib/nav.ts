import { Database, Gauge, LayoutDashboard, ListChecks, type LucideIcon, Scale, Stethoscope } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

/** The app's sections, in nav order. Descriptions come from CLAUDE.md. */
export const NAV_ITEMS: NavItem[] = [
  {
    href: "/",
    label: "Control Center",
    description: "Everything at a glance: the north star, KPIs, funnel, trend, the bet board, open tasks and insights.",
    icon: LayoutDashboard,
  },
  {
    href: "/measure",
    label: "Measure",
    description:
      "The full funnel, campaign KPIs, targets vs actuals, conversion rates, budgets and projected outcomes.",
    icon: Gauge,
  },
  {
    href: "/diagnose",
    label: "Diagnose",
    description:
      "Which campaigns over- or under-perform, where the bottlenecks are, and what drives changes week on week.",
    icon: Stethoscope,
  },
  {
    href: "/decide",
    label: "Decide",
    description:
      "Prioritise, reallocate budget, and decide scale / change / stop against thresholds.",
    icon: Scale,
  },
  {
    href: "/manage",
    label: "Manage",
    description:
      "Campaigns, tasks, owners, deadlines and action items. Every edit persists, and the analytics recompute.",
    icon: ListChecks,
  },
  {
    href: "/data",
    label: "Data",
    description:
      "The datasets, the untouched original import, the edit log, and resetting a dataset.",
    icon: Database,
  },
];

export function getNavItem(href: string): NavItem {
  const item = NAV_ITEMS.find((nav) => nav.href === href);
  if (!item) throw new Error(`No nav item for ${href}`);
  return item;
}
