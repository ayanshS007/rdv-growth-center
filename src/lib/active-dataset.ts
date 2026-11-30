import "server-only";

import { cookies } from "next/headers";

import {
  DATASET_COOKIE,
  DEFAULT_DATASET_ID,
  type Dataset,
  type DatasetId,
  getDataset,
  isDatasetId,
} from "@/lib/datasets";

/**
 * The dataset picked in the top bar, read from its cookie. An unknown or
 * missing cookie falls back to DEFAULT_DATASET_ID (rdv_2026_plan, so a first visit shows the demo stories).
 *
 * This reads request data, so with Cache Components every caller must render
 * inside a <Suspense> boundary.
 */
export async function getActiveDatasetId(): Promise<DatasetId> {
  const value = (await cookies()).get(DATASET_COOKIE)?.value;
  return isDatasetId(value) ? value : DEFAULT_DATASET_ID;
}

export async function getActiveDataset(): Promise<Dataset> {
  return getDataset(await getActiveDatasetId());
}
