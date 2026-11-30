import { connection } from "next/server";

import { getActiveDatasetId } from "@/lib/active-dataset";
import { getSupabaseAs } from "@/lib/supabase/server";

/** Creates a task the Copilot proposed, only after the user clicked Create on its card. */
export async function POST(request: Request) {
  await connection();
  const p = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const str = (k: string) => (typeof p?.[k] === "string" && (p[k] as string).trim() ? (p[k] as string).trim() : null);
  const title = str("title");
  if (!title) return Response.json({ error: "A task needs a title." }, { status: 400 });
  const datasetId = await getActiveDatasetId();
  const priority = ["low", "medium", "high", "urgent"].includes(String(p?.priority)) ? String(p?.priority) : "medium";
  const due = str("due_date");
  const { data, error } = await getSupabaseAs("copilot (confirmed by user)")
    .from("tasks")
    .insert({
      dataset_id: datasetId,
      is_simulated: datasetId !== "campusfest_2025",
      title,
      description: str("description"),
      campaign_id: str("campaign_id"),
      owner_id: str("owner_id"),
      priority,
      due_date: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
      created_by: "copilot",
      source_insight: str("source_insight"),
    })
    .select("id")
    .single();
  if (error) return Response.json({ error: `Could not create the task: ${error.message}` }, { status: 400 });
  return Response.json({ id: (data as { id: number }).id });
}
