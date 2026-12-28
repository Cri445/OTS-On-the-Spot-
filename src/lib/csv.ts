/*
 * A table as a file that a spreadsheet opens: the door list a host downloads.
 * Names on it are typed by guests, and a spreadsheet runs a cell that begins
 * like a formula. So such a cell gets an apostrophe in front, which makes a
 * spreadsheet show it as the text it is.
 */

/** What a spreadsheet passes over before it looks at how a cell begins: blanks, control characters and marks nobody sees. */
const PASSED_OVER = /^[\s\u0000-\u001f\u007f\u200b-\u200f\u2060]+/;
/** How a formula begins, also as an East Asian keyboard types it in full width. */
const FORMULA = /^[=+\-@\uff1d\uff0b\uff0d\uff20]/;

/**
 * One cell, quoted. A cell that begins like a formula, also behind blanks, and one that begins with a tab or a
 * line break (which can push what follows into a cell of its own) is kept from being run.
 */
export function csvCell(cell: string): string {
  const risky = /^[\t\r\n]/.test(cell) || FORMULA.test(cell.replace(PASSED_OVER, ''));
  return `"${(risky ? `'${cell}` : cell).replace(/"/g, '""')}"`;
}

/** Rows of cells as the text of a .csv file. */
export const toCsv = (rows: string[][]): string => rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
