import { FlaskConical } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Shown wherever simulated (is_simulated = true) data appears. `compact`
 * hides the label on phone-width screens (screen readers still hear it).
 */
export function SimulatedBadge({ compact = false }: { compact?: boolean }) {
  return (
    <Badge
      variant="outline"
      className="border-navy/20 bg-simulated font-semibold text-simulated-foreground"
      title="Every row in this dataset is simulated (is_simulated = true), not sourced"
    >
      <FlaskConical aria-hidden />
      <span className={cn(compact && "sr-only sm:not-sr-only")}>Simulated</span>
    </Badge>
  );
}
