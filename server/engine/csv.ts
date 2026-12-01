/**
 * Minimal RFC 4180 CSV reader for operator-supplied invoice and contract files.
 * Supports quoted fields, escaped quotes, CRLF/LF line endings and a header row.
 */
export class CsvFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvFormatError';
  }
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldWasQuoted = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      if (field.length > 0) throw new CsvFormatError(`Unexpected quote inside an unquoted field on row ${rows.length + 1}.`);
      inQuotes = true;
      fieldWasQuoted = true;
    } else if (char === delimiter) {
      row.push(fieldWasQuoted ? field : field.trim());
      field = '';
      fieldWasQuoted = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1;
      row.push(fieldWasQuoted ? field : field.trim());
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      field = '';
      fieldWasQuoted = false;
    } else {
      field += char;
    }
  }

  if (inQuotes) throw new CsvFormatError('File ends inside a quoted field.');
  row.push(fieldWasQuoted ? field : field.trim());
  if (row.some((value) => value !== '')) rows.push(row);
  return rows;
}

export interface CsvRecord {
  rowNumber: number;
  values: Record<string, string>;
}

/** Parses a CSV with a header row; header names are normalized to lower_snake_case. */
export function parseCsvRecords(text: string, requiredColumns: readonly string[]): CsvRecord[] {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new CsvFormatError('File is empty.');
  const header = rows[0].map((name) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  const missing = requiredColumns.filter((column) => !header.includes(column));
  if (missing.length > 0) throw new CsvFormatError(`Missing required column(s): ${missing.join(', ')}.`);
  if (new Set(header).size !== header.length) throw new CsvFormatError('Duplicate column names in header.');

  return rows.slice(1).map((cells, offset) => {
    if (cells.length > header.length) {
      throw new CsvFormatError(`Row ${offset + 2} has ${cells.length} values but the header has ${header.length} columns.`);
    }
    const values: Record<string, string> = {};
    header.forEach((name, column) => {
      values[name] = cells[column] ?? '';
    });
    return { rowNumber: offset + 2, values };
  });
}
