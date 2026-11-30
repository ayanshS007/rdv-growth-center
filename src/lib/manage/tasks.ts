import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/server";

export const TASK_STATUSES = ["todo", "doing", "blocked", "done"] as const;
export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface Task {
  id: number;
  dataset_id: string;
  title: string;
  description: string | null;
  campaign_id: string | null;
  owner_id: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  created_by: "user" | "copilot";
  source_insight: string | null;
  updated_at: string;
}

export async function listTasks(datasetId: string, filter: { status?: string; campaignId?: string } = {}): Promise<Task[]> {
  let q = getSupabaseAdmin().from("tasks").select("*").eq("dataset_id", datasetId).order("due_date", { ascending: true, nullsFirst: false }).order("id");
  if (filter.status) q = q.eq("status", filter.status);
  if (filter.campaignId) q = q.eq("campaign_id", filter.campaignId);
  const { data, error } = await q;
  if (error) throw new Error(`tasks: ${error.message}`);
  return (data ?? []) as Task[];
}

export async function listOwnersAndCampaigns(datasetId: string) {
  const db = getSupabaseAdmin();
  const [owners, campaigns] = await Promise.all([
    db.from("owners").select("owner_id, owner_name").eq("dataset_id", datasetId).order("owner_id"),
    db.from("campaigns").select("campaign_id, campaign_name").eq("dataset_id", datasetId).order("campaign_id"),
  ]);
  if (owners.error) throw new Error(`owners: ${owners.error.message}`);
  if (campaigns.error) throw new Error(`campaigns: ${campaigns.error.message}`);
  return {
    owners: (owners.data ?? []) as { owner_id: string; owner_name: string }[],
    campaigns: (campaigns.data ?? []) as { campaign_id: string; campaign_name: string }[],
  };
}
