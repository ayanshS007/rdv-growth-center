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
    <header className="flex h-16 shrink-0 items-center gap-2 border-b bg-card px-4">
      <MobileNav />
      <span className="hidden text-sm font-semibold sm:inline md:hidden">RDV Growth Center</span>
      <div className="ml-auto flex min-w-0 items-center gap-2 rounded-full border bg-background py-1 pr-1 pl-3">
        <span className="hidden text-[11px] font-semibold tracking-wider text-muted-foreground uppercase sm:inline">Dataset</span>
        <Suspense fallback={<Skeleton className="h-8 w-40 sm:w-52" />}>
          <DatasetSwitcher />
        </Suspense>
      </div>
    </header>
  );
}
