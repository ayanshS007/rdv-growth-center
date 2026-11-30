import type { Metadata } from "next";
import { Suspense } from "react";

import { createTask, updateTask } from "@/app/actions/manage";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getActiveDatasetId } from "@/lib/active-dataset";
import { TASK_PRIORITIES, TASK_STATUSES, type Task, listOwnersAndCampaigns, listTasks } from "@/lib/manage/tasks";

export const metadata: Metadata = { title: "Manage" };

const input = "h-8 rounded-md border bg-background px-2 text-xs";
const STATUS_LABEL: Record<string, string> = { todo: "To do", doing: "Doing", blocked: "Blocked", done: "Done" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function ManagePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6 p-4 sm:p-6">
      <PageHeader href="/manage" />
      <Suspense fallback={<Skeleton className="h-96 w-full" />}>
        <ManageContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

type Lists = Awaited<ReturnType<typeof listOwnersAndCampaigns>>;

function TaskFields({ task, lists, campaignId }: { task?: Task; lists: Lists; campaignId?: string }) {
  return (
    <>
      <select name="campaign_id" defaultValue={task?.campaign_id ?? campaignId ?? ""} className={input} aria-label="Campaign">
        <option value="">No campaign</option>
        {lists.campaigns.map((c) => (
          <option key={c.campaign_id} value={c.campaign_id}>{c.campaign_id} {c.campaign_name}</option>
        ))}
      </select>
      <select name="owner_id" defaultValue={task?.owner_id ?? ""} className={input} aria-label="Owner">
        <option value="">No owner</option>
        {lists.owners.map((o) => (
          <option key={o.owner_id} value={o.owner_id}>{o.owner_name}</option>
        ))}
      </select>
      <select name="priority" defaultValue={task?.priority ?? "medium"} className={input} aria-label="Priority">
        {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      <select name="status" defaultValue={task?.status ?? "todo"} className={input} aria-label="Status">
        {TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
      </select>
      <input type="date" name="due_date" defaultValue={task?.due_date ?? ""} className={input} aria-label="Due date" />
    </>
  );
}

async function ManageContent({ searchParams }: { searchParams: SearchParams }) {
  const datasetId = await getActiveDatasetId();
  const sp = await searchParams;
  const prefillTitle = typeof sp.title === "string" ? sp.title.slice(0, 200) : "";
  const prefillCampaign = typeof sp.campaign === "string" ? sp.campaign : undefined;
  const [tasks, lists] = await Promise.all([listTasks(datasetId), listOwnersAndCampaigns(datasetId)]);
  const owner = (id: string | null) => lists.owners.find((o) => o.owner_id === id)?.owner_name ?? "–";

  return (
    <>
      <Card id="new-task" className={prefillTitle ? "ring-2 ring-lime" : undefined}>
        <CardHeader>
          <CardTitle>New task</CardTitle>
          <CardDescription>Saved to the database; every field is logged in edit_log.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={createTask} className="flex flex-wrap items-center gap-2">
            <input name="title" required placeholder="Title" defaultValue={prefillTitle} className={`${input} min-w-64 flex-1`} aria-label="Title" />
            <input name="description" placeholder="Description (optional)" className={`${input} min-w-48 flex-1`} aria-label="Description" />
            <TaskFields lists={lists} campaignId={prefillCampaign} />
            <button type="submit" className="h-8 rounded-md bg-primary px-3 text-xs text-primary-foreground">Create</button>
          </form>
        </CardContent>
      </Card>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {TASK_STATUSES.map((status) => {
          const column = tasks.filter((t) => t.status === status);
          return (
            <Card key={status} className="bg-muted/30">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{STATUS_LABEL[status]} ({column.length})</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                {column.map((t) => (
                  <form key={t.id} action={updateTask} className="flex flex-col gap-1.5 rounded-md border bg-background p-2">
                    <input type="hidden" name="id" value={t.id} />
                    <input name="title" defaultValue={t.title} required className={`${input} font-medium`} aria-label="Title" />
                    <input name="description" defaultValue={t.description ?? ""} placeholder="Description" className={input} aria-label="Description" />
                    <div className="grid grid-cols-2 gap-1.5">
                      <TaskFields task={t} lists={lists} />
                      <button type="submit" className="h-8 rounded-md border text-xs">Save</button>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      #{t.id} · {owner(t.owner_id)} · due {t.due_date ?? "–"} · by {t.created_by}
                      {t.source_insight ? ` · from: ${t.source_insight}` : ""}
                    </p>
                  </form>
                ))}
                {column.length === 0 && <p className="text-xs text-muted-foreground">Nothing here.</p>}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>All tasks</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>{["#", "Title", "Campaign", "Owner", "Due", "Priority", "Status", "Created by"].map((h) => <th key={h} className="py-2 pr-3">{h}</th>)}</tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <tr key={t.id} className="border-t">
                  <td className="py-2 pr-3 tabular-nums">{t.id}</td>
                  <td className="py-2 pr-3">{t.title}</td>
                  <td className="py-2 pr-3">{t.campaign_id ?? "–"}</td>
                  <td className="py-2 pr-3">{owner(t.owner_id)}</td>
                  <td className="py-2 pr-3">{t.due_date ?? "–"}</td>
                  <td className="py-2 pr-3">{t.priority}</td>
                  <td className="py-2 pr-3">{STATUS_LABEL[t.status]}</td>
                  <td className="py-2 pr-3">{t.created_by}</td>
                </tr>
              ))}
              {tasks.length === 0 && (
                <tr><td colSpan={8} className="py-3 text-muted-foreground">No tasks yet for this dataset.</td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </>
  );
}
