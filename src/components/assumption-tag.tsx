import { Badge } from "@/components/ui/badge";

/** Marks a number or rule that is an assumption, not a sourced fact. `title` says what is assumed. */
export function AssumptionTag({ title }: { title: string }) {
  return (
    <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" title={title}>
      Assumption
    </Badge>
  );
}
