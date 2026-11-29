"use server";

import { refresh } from "next/cache";
import { cookies } from "next/headers";

import { DATASET_COOKIE, isDatasetId } from "@/lib/datasets";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Saves the dataset picked in the top bar and re-renders the page with it. */
export async function setActiveDataset(datasetId: string): Promise<void> {
  if (!isDatasetId(datasetId)) {
    throw new Error(`Unknown dataset: ${datasetId}`);
  }

  (await cookies()).set(DATASET_COOKIE, datasetId, {
    path: "/",
    maxAge: ONE_YEAR_SECONDS,
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  });

  refresh();
}
