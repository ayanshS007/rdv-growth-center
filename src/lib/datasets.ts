/**
 * The datasets the UI can switch between. Every row in the database carries
 * one of these ids in `dataset_id`. Safe to import on client and server.
 */

export const DATASETS = [
  {
    id: "campusfest_2025",
    label: "CampusFest 2025",
    description: "RISA-provided attendee dataset (fictional festival)",
    isSimulated: false,
  },
  {
    id: "rdv_2026_plan",
    label: "RDV 2026 plan",
    description: "Simulated plan for Rendezvous 2026, built from our strategy slides",
    isSimulated: true,
  },
] as const;

export type Dataset = (typeof DATASETS)[number];
export type DatasetId = Dataset["id"];

/** First visit opens the simulated RDV 2026 plan, so the demo stories show straight away. */
export const DEFAULT_DATASET_ID: DatasetId = "rdv_2026_plan";

/** Cookie that remembers the dataset picked in the top bar. */
export const DATASET_COOKIE = "rdv_dataset";

export function isDatasetId(value: unknown): value is DatasetId {
  return DATASETS.some((dataset) => dataset.id === value);
}

export function getDataset(id: DatasetId): Dataset {
  return DATASETS.find((dataset) => dataset.id === id)!;
}
