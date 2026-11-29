import { Suspense } from "react";

import { DatasetSelect } from "@/components/shell/dataset-select";
import { MobileNav } from "@/components/shell/mobile-nav";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDatasetId } from "@/lib/active-dataset";

async function DatasetSwitcher() {
  return <DatasetSelect activeId={await getActiveDatasetId()} />;
}

export function TopBar() {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
      <MobileNav />
      <span className="hidden text-sm font-semibold sm:inline md:hidden">RDV Growth Center</span>
      <div className="ml-auto flex min-w-0 items-center gap-2">
        <span className="hidden text-xs text-muted-foreground sm:inline">Dataset</span>
        <Suspense fallback={<Skeleton className="h-8 w-40 sm:w-52" />}>
          <DatasetSwitcher />
        </Suspense>
      </div>
    </header>
  );
}
