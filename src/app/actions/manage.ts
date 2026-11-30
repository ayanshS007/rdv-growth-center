"use server";

import { refresh } from "next/cache";

import { getActiveDatasetId } from "@/lib/active-dataset";
import { TASK_PRIORITIES, TASK_STATUSES } from "@/lib/manage/tasks";
import { getSupabaseAs } from "@/lib/supabase/server";

const EDITOR = "app user";
const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const oneOf = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T =>
  v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
const date = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

function taskFields(f: FormData) {
  return {
    title: str(f, "title"),
    description: str(f, "description"),
    campaign_id: str(f, "campaign_id"),
    owner_id: str(f, "owner_id"),
    status: oneOf(str(f, "status"), TASK_STATUSES, "todo"),
    priority: oneOf(str(f, "priority"), TASK_PRIORITIES, "medium"),
    due_date: date(str(f, "due_date")),
  };
}

/** Creates a task in the active dataset (logged in edit_log as the app user). */
export async function createTask(f: FormData): Promise<void> {
  const fields = taskFields(f);
  if (!fields.title) throw new Error("A task needs a title.");
  const datasetId = await getActiveDatasetId();
  const { error } = await getSupabaseAs(EDITOR)
    .from("tasks")
    .insert({ ...fields, dataset_id: datasetId, is_simulated: datasetId !== "campusfest_2025", created_by: "user" });
  if (error) throw new Error(`Could not create the task: ${error.message}`);
  refresh();
}

/** Saves a task's edited fields (each changed field is logged). */
export async function updateTask(f: FormData): Promise<void> {
  const id = Number(str(f, "id"));
  if (!Number.isInteger(id)) throw new Error("Unknown task.");
  const fields = taskFields(f);
  if (!fields.title) throw new Error("A task needs a title.");
  const datasetId = await getActiveDatasetId();
  const { error } = await getSupabaseAs(EDITOR).from("tasks").update(fields).eq("id", id).eq("dataset_id", datasetId);
  if (error) throw new Error(`Could not save the task: ${error.message}`);
  refresh();
}

/** Edits one day's spend for a campaign; the metrics recompute on the next read. */
export async function updateSpend(f: FormData): Promise<void> {
  const activityId = str(f, "activity_id");
  const raw = str(f, "marketing_spend_inr");
  const spend = raw === null ? Number.NaN : Number(raw);
  if (!activityId || !Number.isInteger(spend)) throw new Error("Spend must be a whole number of rupees.");
  const datasetId = await getActiveDatasetId();
  const { error } = await getSupabaseAs(EDITOR)
    .from("daily_marketing")
    .update({ marketing_spend_inr: spend })
    .eq("dataset_id", datasetId)
    .eq("activity_id", activityId);
  if (error) throw new Error(`Could not save the spend: ${error.message}`);
  refresh();
}

/** Restores campusfest_2025 to the imported values (tasks are kept). Never offered for rdv_2026_plan. */
export async function resetCampusfest(): Promise<void> {
  const { error } = await getSupabaseAs(EDITOR).rpc("reset_dataset", { p_dataset_id: "campusfest_2025", p_edited_by: EDITOR });
  if (error) throw new Error(`Reset failed: ${error.message}`);
  refresh();
}
