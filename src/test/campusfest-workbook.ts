import path from "node:path";

import readXlsxFile from "read-excel-file/node";

import { type ParsedTable, type WorkbookSheet, parseAttendeeWorkbook } from "@/lib/import/attendee-workbook";
import { type Vocabulary, vocabularyFromTables } from "@/lib/seed/vocabulary";

/** The RISA workbook as campusfest_2025 tables, parsed once per test file. */
const WORKBOOK = path.resolve(import.meta.dirname, "../../data/raw/Attendee Dataset.xlsx");

let cached: Promise<{ tables: ParsedTable[]; vocabulary: Vocabulary }> | undefined;

export function loadCampusfestWorkbook() {
  cached ??= (async () => {
    const sheets = (await readXlsxFile(WORKBOOK)) as WorkbookSheet[];
    const tables = parseAttendeeWorkbook(sheets);
    return { tables, vocabulary: vocabularyFromTables(tables) };
  })();
  return cached;
}
