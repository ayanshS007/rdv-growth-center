import type { Metadata } from "next";
import { Suspense } from "react";

import { resetCampusfest, undoEdit, updateSpend } from "@/app/actions/manage";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDatasetId } from "@/lib/active-dataset";
import { formatInr } from "@/lib/format";
import { getMetrics } from "@/lib/metrics/server";
import { getSupabaseAdmin } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Data" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function DataPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader href="/data" />
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <DataContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

interface SpendRow {
  activity_id: string;
  campaign_id: string;
  campaign_name: string | null;
  activity_date: string;
  platform: string | null;
  marketing_spend_inr: number | null;
}

async function DataContent({ searchParams }: { searchParams: SearchParams }) {
  const datasetId = await getActiveDatasetId();
  const sp = await searchParams;
  const db = getSupabaseAdmin();
  const { data: campaignRows } = await db.from("campaigns").select("campaign_id, campaign_name").eq("dataset_id", datasetId).order("campaign_id");
  const campaignList = (campaignRows ?? []) as { campaign_id: string; campaign_name: string }[];
  const campaignId = typeof sp.campaign === "string" && campaignList.some((c) => c.campaign_id === sp.campaign) ? sp.campaign : campaignList[0]?.campaign_id;

  const [rowsRes, logRes, campaignMetrics] = await Promise.all([
    db
      .from("daily_marketing")
      .select("activity_id, campaign_id, campaign_name, activity_date, platform, marketing_spend_inr")
      .eq("dataset_id", datasetId)
      .eq("campaign_id", campaignId ?? "")
      .order("activity_date")
      .order("activity_id"),
    db
      .from("edit_log")
      .select("id, table_name, row_id, action, field, old_value, new_value, edited_at, edited_by, reverts_edit_id")
      .eq("dataset_id", datasetId)
      .order("edited_at", { ascending: false })
      .limit(10),
    campaignId ? getMetrics().campaigns({ datasetId, campaignId }) : null,
  ]);
  if (rowsRes.error) throw new Error(rowsRes.error.message);
  const rows = (rowsRes.data ?? []) as SpendRow[];
  const c = campaignMetrics?.values.campaigns[0];
  const input = "h-8 w-28 rounded-md border bg-background px-2 text-right text-xs tabular-nums";

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Daily marketing spend</CardTitle>
          <CardDescription>
            Edit one day&apos;s net spend (whole ₹; negative = vendor credit). The edit is saved, logged in edit_log with
            the old and new value, and every metric recomputes on the next read.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <form method="get" action="/data" className="flex items-center gap-2 text-sm">
            <label htmlFor="campaign">Campaign</label>
            <select id="campaign" name="campaign" defaultValue={campaignId} className="h-8 rounded-md border bg-background px-2 text-xs">
              {campaignList.map((x) => <option key={x.campaign_id} value={x.campaign_id}>{x.campaign_id} {x.campaign_name}</option>)}
            </select>
            <button type="submit" className="h-8 rounded-md border px-3 text-xs">Show</button>
          </form>
          {c && (
            <p className="text-sm text-muted-foreground">
              {c.campaign_name}: total spend {c.spend_modelled ? formatInr(c.spend_inr) : "not modelled"} · cost per attendee{" "}
              {c.cost_per_attendee.value === null ? c.cost_per_attendee.reason : formatInr(c.cost_per_attendee.value, 2)} (live from the metrics layer).
            </p>
          )}
          <div className="max-h-[28rem] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-background text-left text-xs text-muted-foreground">
                <tr>{["Date", "Activity", "Platform", "Spend (₹)", ""].map((h) => <th key={h} className="py-2 pr-3">{h}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.activity_id} className="border-t">
                    <td className="py-1 pr-3 tabular-nums">{r.activity_date}</td>
                    <td className="py-1 pr-3"><code className="text-xs">{r.activity_id}</code></td>
                    <td className="py-1 pr-3 text-xs text-muted-foreground">{r.platform}</td>
                    <td className="py-1 pr-3" colSpan={2}>
                      <form action={updateSpend} className="flex items-center gap-2">
                        <input type="hidden" name="activity_id" value={r.activity_id} />
                        <input name="marketing_spend_inr" type="number" step={1} defaultValue={r.marketing_spend_inr ?? 0} className={input} aria-label={`Spend on ${r.activity_date}`} />
                        <button type="submit" className="h-8 rounded-md border px-2 text-xs">Save</button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent edits</CardTitle>
          <CardDescription>From edit_log (written by a trigger; each edit keeps its old value so it can be undone).</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left text-muted-foreground">
              <tr>{["When", "Who", "Table", "Row", "Field", "Old", "New", ""].map((h) => <th key={h} className="py-1 pr-3">{h}</th>)}</tr>
            </thead>
            <tbody>
              {((logRes.data ?? []) as Record<string, unknown>[]).map((e) => (
                <tr key={String(e.id)} className="border-t">
                  <td className="py-1 pr-3">{String(e.edited_at).slice(0, 19).replace("T", " ")}</td>
                  <td className="py-1 pr-3">{String(e.edited_by)}</td>
                  <td className="py-1 pr-3">{String(e.table_name)}</td>
                  <td className="py-1 pr-3">{String(e.row_id ?? "")}</td>
                  <td className="py-1 pr-3">{String(e.field ?? "(row)")}</td>
                  <td className="max-w-40 truncate py-1 pr-3">{JSON.stringify(e.old_value)}</td>
                  <td className="max-w-40 truncate py-1 pr-3">{JSON.stringify(e.new_value)}</td>
                  <td className="py-1">
                    {e.action === "update" && ["daily_marketing", "tasks", "thresholds"].includes(String(e.table_name)) && !e.reverts_edit_id ? (
                      <form action={undoEdit}>
                        <input type="hidden" name="edit_id" value={String(e.id)} />
                        <button type="submit" className="rounded border px-2 py-0.5">Undo</button>
                      </form>
                    ) : e.reverts_edit_id ? (
                      `reverts #${String(e.reverts_edit_id)}`
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {datasetId === "campusfest_2025" ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>Reset campusfest_2025</CardTitle>
            <CardDescription>
              Restores every source table to the RISA workbook as imported (from original_snapshot). Tasks and thresholds are
              kept; the reset is logged.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form action={resetCampusfest}>
              <button type="submit" className="h-9 rounded-md bg-destructive px-3 text-sm text-white">Reset to the imported data</button>
            </form>
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">
          rdv_2026_plan is simulated and deterministic: it is restored by re-running its seed (npm run db:seed-rdv), not from the app.
        </p>
      )}
    </>
  );
}
