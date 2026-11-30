import { Badge } from "@/components/ui/badge";
import type { ThresholdStatus } from "@/lib/metrics/engine";
import { cn } from "@/lib/utils";

const STYLES: Record<ThresholdStatus, string> = {
  scale: "border-transparent bg-status-scale text-white",
  change: "border-transparent bg-status-change text-white",
  stop: "border-transparent bg-status-stop text-white",
  watch: "border-transparent bg-status-watch text-white",
};

export function StatusBadge({ status }: { status: ThresholdStatus | null }) {
  if (!status) return <Badge variant="outline">No status</Badge>;
  return (
    <Badge variant="outline" className={cn("uppercase tracking-wide", STYLES[status])}>
      {status}
    </Badge>
  );
}
