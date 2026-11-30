import { Badge } from "@/components/ui/badge";
import type { ThresholdStatus } from "@/lib/metrics/engine";
import { cn } from "@/lib/utils";

const STYLES: Record<ThresholdStatus, string> = {
  scale: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  change: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  stop: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  watch: "border-slate-500/40 bg-slate-500/10 text-slate-700 dark:text-slate-300",
};

export function StatusBadge({ status }: { status: ThresholdStatus | null }) {
  if (!status) return <Badge variant="outline">No status</Badge>;
  return (
    <Badge variant="outline" className={cn("uppercase tracking-wide", STYLES[status])}>
      {status}
    </Badge>
  );
}
