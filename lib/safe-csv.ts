// Quote CSV syntax and neutralize spreadsheet formulas (including leading whitespace,
// control characters and full-width equivalents). The prefix is export-only.
export function csvCell(value: unknown) {
  let text = value == null ? '' : String(value);
  if (/^[\s\u0000-\u001f\u007f\uFEFF]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text)) {
    text = "'" + text;
  }
  return `"${text.replace(/"/g, '""')}"`;
}
