/**
 * RFC 4180 CSV parser. Handles quoted fields, doubled quotes, commas and
 * line breaks inside quotes, CRLF line endings and a leading BOM.
 * Returns rows with the 1-based line number each row starts on.
 */
export interface CsvRow {
  line: number;
  cells: string[];
}

export function parseCsv(text: string): CsvRow[] {
  // Drop a byte-order mark (Excel adds one).
  const input = text.replace(/^\uFEFF/, '');
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let rowStartLine = 1;

  const endRow = () => {
    cells.push(cell);
    // Skip rows that are completely empty.
    if (!(cells.length === 1 && cells[0].trim() === '')) {
      rows.push({ line: rowStartLine, cells: cells.map((c) => c.trim()) });
    }
    cells = [];
    cell = '';
  };

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\r') {
      // Ignore; the following \n ends the row.
    } else if (ch === '\n') {
      endRow();
      line++;
      rowStartLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || cells.length > 0) endRow();
  return rows;
}

/** The exact header row the asset import expects (case-insensitive). */
export const IMPORT_HEADERS = [
  'brand',
  'model',
  'category',
  'specification',
  'serial number',
  'service id',
  'date of purchase',
] as const;
