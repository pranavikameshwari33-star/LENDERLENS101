/**
 * Compile RBI's directory of digital lending apps into the runtime index.
 *
 *   npm run build:dla
 *
 * Reads data/Digital Lending App.xlsx, the "DLAs deployed by Regulated
 * Entities" list exported from rbi.org.in (Citizen's Corner), and writes
 * data/index/dla-directory.json beside the entity index. It is a separate
 * file so that the entity records the ML model was trained on stay
 * byte-identical.
 *
 * The directory gives no "as on" date, so the date it was exported (the
 * workbook's creation time, in India) is recorded as the source date. Re-export
 * it every few months: lenders add and drop apps.
 *
 * Only the columns LenderLens uses are kept: the grievance officer's name,
 * telephone and mobile number are not imported.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import ExcelJS from "exceljs";

import { cleanText, parseEmails } from "../src/lib/normalize.ts";
import { DLA_FILE_PATH } from "../src/lib/dla/directory.ts";
import { DLA_FORMAT_VERSION, type DlaDirectoryFile, type DlaListing } from "../src/lib/dla/types.ts";

export const DLA_WORKBOOK = "Digital Lending App.xlsx";
const SHEET = "Digital Lending App";

/** The headers the importer relies on, by column (1-based), as published. */
const HEADERS: Readonly<Record<number, RegExp>> = {
  2: /^sr\.?\s*no/i,
  3: /^entity name$/i,
  4: /^website of re$/i,
  5: /^entity type$/i,
  6: /^name of the dla$/i,
  7: /^name of the owner of dla/i,
  8: /^available on/i,
  9: /^link to dla$/i,
  11: /^email id of grievance redressal officer$/i,
};

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) return value.richText.map((run) => run.text).join("");
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("result" in value && value.result !== undefined) return String(value.result);
    if (value instanceof Date) return value.toISOString();
  }
  return String(value);
}

/** YYYY-MM-DD in India. */
function indiaDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
}

async function main(): Promise<void> {
  console.log("LenderLens :: building the DLA directory");
  const file = path.join(process.cwd(), "data", DLA_WORKBOOK);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  const sheet = workbook.getWorksheet(SHEET);
  if (!sheet) throw new Error(`Sheet "${SHEET}" not found in ${DLA_WORKBOOK}.`);

  // The header row: the first row whose column 3 reads "Entity Name".
  let headerRow = 0;
  for (let r = 1; r <= Math.min(sheet.rowCount, 20) && headerRow === 0; r += 1) {
    if (/^entity name$/i.test(cleanText(cellText(sheet.getRow(r).getCell(3).value)))) headerRow = r;
  }
  if (headerRow === 0) throw new Error(`No header row with "Entity Name" in ${DLA_WORKBOOK}.`);
  for (const [column, pattern] of Object.entries(HEADERS)) {
    const header = cleanText(cellText(sheet.getRow(headerRow).getCell(Number(column)).value));
    if (!pattern.test(header)) {
      throw new Error(`Column ${column} of ${DLA_WORKBOOK} is "${header}", expected ${pattern}. The layout changed.`);
    }
  }

  const listings: DlaListing[] = [];
  const notes: string[] = [];
  let rowsRead = 0;
  let rowsSkipped = 0;
  for (let r = headerRow + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const text = (column: number) => cleanText(cellText(row.getCell(column).value));
    const lender = text(3);
    const link = text(9);
    if (!lender && !link && !text(6)) continue;
    rowsRead += 1;
    if (!lender || !link) {
      rowsSkipped += 1;
      if (notes.length < 25) notes.push(`row ${r}: skipped, no ${lender ? "link" : "entity name"}`);
      continue;
    }
    listings.push({
      row: r,
      lender,
      lenderType: text(5),
      lenderWebsite: text(4) || null,
      app: text(6),
      appOwner: text(7),
      availableOn: text(8),
      link,
      grievanceEmails: parseEmails(text(11)),
    });
  }

  const created = workbook.created instanceof Date && !Number.isNaN(workbook.created.getTime()) ? workbook.created : null;
  if (!created) throw new Error(`${DLA_WORKBOOK} carries no creation date; cannot record when it was exported.`);

  const output: DlaDirectoryFile = {
    formatVersion: DLA_FORMAT_VERSION,
    builtAt: new Date().toISOString(),
    source: {
      label: "RBI directory of digital lending apps (DLAs deployed by regulated entities)",
      sourceFile: DLA_WORKBOOK,
      sourceSheet: SHEET,
      asOf: indiaDate(created),
      asOfIsFetchDate: true,
      rowsRead,
      rowsSkipped,
      notes,
    },
    listings,
  };

  const target = path.join(process.cwd(), DLA_FILE_PATH);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(output)}\n`, "utf8");
  console.log(`  rows read:    ${rowsRead}`);
  console.log(`  rows skipped: ${rowsSkipped}`);
  console.log(`  lenders:      ${new Set(listings.map((listing) => listing.lender)).size}`);
  console.log(`  exported on:  ${output.source.asOf} (recorded as the source date)`);
  console.log(`  wrote ${target}`);
}

main().catch((error: unknown) => {
  console.error("\nDLA DIRECTORY BUILD FAILED");
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
