import type { ReactNode } from "react";

import { MetricsError } from "@/lib/metrics/engine";

/** Date range picker as a plain GET form (?from=&to=); empty = the dataset's whole history. */
export function DateRangeForm({ from, to, action }: { from: string; to: string; action: string }) {
  const input = "h-9 rounded-md border bg-background px-2 text-sm";
  return (
    <form action={action} method="get" className="flex flex-wrap items-end gap-2 text-sm">
      <label className="flex flex-col gap-1">
        From
        <input type="date" name="from" defaultValue={from} className={input} />
      </label>
      <label className="flex flex-col gap-1">
        To (end of day)
        <input type="date" name="to" defaultValue={to} className={input} />
      </label>
      <button type="submit" className="h-9 rounded-md border bg-primary px-3 text-primary-foreground">
        Apply
      </button>
      <a href={action} className="h-9 rounded-md border px-3 leading-9">
        Whole history
      </a>
    </form>
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads ?from=&to= (YYYY-MM-DD); anything else is ignored. */
export function parseRange(params: Record<string, string | string[] | undefined>): { from: string | null; to: string | null } {
  const pick = (k: string) => {
    const v = params[k];
    return typeof v === "string" && DATE.test(v) ? v : null;
  };
  return { from: pick("from"), to: pick("to") };
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Renders the page body, or a plain message when the range does not fit the selected dataset. */
export async function RangeGuard({ searchParams, render }: { searchParams: SearchParams; render: (sp: SearchParams) => Promise<ReactNode> | ReactNode }) {
  try {
    return await render(searchParams);
  } catch (err) {
    if (!(err instanceof MetricsError)) throw err;
    return (
      <div className="rounded-lg border border-destructive/40 p-4 text-sm">
        <p className="font-medium">The data cannot answer this range.</p>
        <p className="text-muted-foreground">{err.message.replace(/^metrics_[a-z_]+: /, "")}</p>
        <a href="?" className="underline">Show the whole history</a>
      </div>
    );
  }
}
