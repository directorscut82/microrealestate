import ExcelJS from 'exceljs';

/**
 * The export «Καταβολές» (GET /csv/settlements/:year), read by its HEADERS: the realm's
 * language is Greek or English and a column added before the months must never shift
 * what a spec reads. A column that is not in the file comes back as 0.
 */
const EARLIER = ['owed from earlier years', 'οφειλή προηγούμενων ετών'];
const OWED_MONTH = /\((owed|οφειλή)\)\s*$/i;
const PAID_MONTH = /\((payment|καταβολή)\)\s*$/i;
const TOTAL_OWED = ['total owed', 'σύνολο οφειλών'];
const TOTAL_PAID = ['total payments', 'σύνολο καταβολών'];

export interface SettlementsSheet {
  /** header text by 1-based column number */
  header: string[];
  /** 1-based column numbers; 0 = not in the file */
  col: {
    earlier: number;
    /** January … December */
    owed: number[];
    paid: number[];
    totalOwed: number;
    totalPaid: number;
  };
  /** the row whose first cell is exactly `name`, the last one if the name repeats */
  rowOf(name: string): ExcelJS.Row | undefined;
  /** a cell as a number; an empty cell is 0 */
  num(row: ExcelJS.Row, column: number): number;
}

export async function readSettlements(body: Buffer): Promise<SettlementsSheet> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(body);
  const ws = wb.worksheets[0];
  const header: string[] = [];
  ws.getRow(1).eachCell(
    (cell, n) => (header[n] = String(cell.value ?? '').trim())
  );
  const find = (names: string[]) =>
    Math.max(
      0,
      header.findIndex(
        (h) => h !== undefined && names.includes(h.toLowerCase())
      )
    );
  const all = (pattern: RegExp) =>
    header.flatMap((h, n) => (h !== undefined && pattern.test(h) ? [n] : []));
  return {
    header,
    col: {
      earlier: find(EARLIER),
      owed: all(OWED_MONTH),
      paid: all(PAID_MONTH),
      totalOwed: find(TOTAL_OWED),
      totalPaid: find(TOTAL_PAID)
    },
    rowOf(name) {
      let found: ExcelJS.Row | undefined;
      ws.eachRow((row, n) => {
        if (n > 1 && String(row.getCell(1).value) === name) found = row;
      });
      return found;
    },
    num(row, column) {
      if (!column) return 0;
      const value = row.getCell(column).value;
      if (value === null || value === undefined || value === '') return 0;
      const n = Number(
        typeof value === 'object' && 'result' in value ? value.result : value
      );
      return Math.round(n * 100) / 100 + 0;
    }
  };
}
