import { Suspense } from "react";

import { SimulatedBadge } from "@/components/simulated-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDataset } from "@/lib/active-dataset";
import { getNavItem } from "@/lib/nav";

async function ActiveDatasetLine() {
  const dataset = await getActiveDataset();
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      Viewing <span className="font-medium text-foreground">{dataset.label}</span>
      <code className="font-mono text-xs">{dataset.id}</code>
      {dataset.isSimulated && <SimulatedBadge />}
    </p>
  );
}

/** Section title, description and the active dataset (with the Simulated badge). */
export function PageHeader({ href }: { href: string }) {
  const item = getNavItem(href);
  return (
    <header className="flex flex-col gap-2">
      <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-navy">
        <item.icon className="size-6" aria-hidden />
        {item.label}
      </h1>
      <p className="max-w-2xl text-muted-foreground">{item.description}</p>
      <Suspense fallback={<Skeleton className="h-5 w-64" />}>
        <ActiveDatasetLine />
      </Suspense>
    </header>
  );
}
