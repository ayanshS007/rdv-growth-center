import path from "node:path";

import readXlsxFile from "read-excel-file/node";

import type { WorkbookSheet } from "@/lib/import/attendee-workbook";

export const WORKBOOK_PATH = path.resolve(import.meta.dirname, "../../data/raw/Attendee Dataset.xlsx");

/** Every sheet of the RISA workbook, with typed cells (dates as Date). */
export async function readAttendeeWorkbook(file = WORKBOOK_PATH): Promise<WorkbookSheet[]> {
  return (await readXlsxFile(file)) as WorkbookSheet[];
}
