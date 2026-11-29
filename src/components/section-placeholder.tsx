import { Suspense } from "react";

import { SimulatedBadge } from "@/components/simulated-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

/** Temporary body for a section until its stage is built. */
export function SectionPlaceholder({ href }: { href: string }) {
  const item = getNavItem(href);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <header className="flex flex-col gap-2">
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <item.icon className="size-6" aria-hidden />
          {item.label}
        </h1>
        <p className="max-w-2xl text-muted-foreground">{item.description}</p>
        <Suspense fallback={<Skeleton className="h-5 w-64" />}>
          <ActiveDatasetLine />
        </Suspense>
      </header>

      <Card className="border-dashed">
        <CardHeader>
          <CardTitle>Placeholder</CardTitle>
          <CardDescription>This section is built in a later stage.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Every number shown here will come from SQL views or tested functions over the selected
          dataset.
        </CardContent>
      </Card>
    </div>
  );
}
