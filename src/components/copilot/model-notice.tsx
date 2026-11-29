import { RefreshCw } from "lucide-react";

/**
 * The short note under a Copilot answer that needed retries or the fallback
 * model. Pass `result.notice` from `getLlmProvider().generate()`; renders
 * nothing when it is null.
 */
export function ModelNotice({ notice }: { notice: string | null | undefined }) {
  if (!notice) return null;
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
      <RefreshCw className="size-3" aria-hidden />
      {notice}
    </p>
  );
}
