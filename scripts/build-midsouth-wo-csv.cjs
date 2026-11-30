/**
 * Build data/midsouth-wo.csv (or --out=) from a Google Sheets values dump.
 *
 * Input JSON shapes:
 *   { values: string[][] }
 *   or a bare string[][]
 *
 * Usage:
 *   node scripts/build-midsouth-wo-csv.cjs tmp/service-log-sync/raw-midsouth.json
 *   node scripts/build-midsouth-wo-csv.cjs raw.json --out=data/midsouth-wo.csv
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DEFAULT_OUT = path.join(ROOT, "data", "midsouth-wo.csv");

const HEADERS = [
  "date",
  "customer",
  "site",
  "work",
  "order_number",
  "google_location",
  "tech",
  "est",
  "comments",
  "invoice_number",
  "invoice_amount",
  "closed_green",
];

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function formatMoneyCell(raw) {
  const text = String(raw || "").trim();
  if (!text || text === "-") return "";
  const cleaned = text.replace(/[$,\s]/g, "");
  if (!cleaned) return "";
  if (!Number.isFinite(Number(cleaned))) return "";
  return text;
}

function loadValues(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.values)) return raw.values;
  if (Array.isArray(raw?.data?.values)) return raw.data.values;
  throw new Error(`No values[] in ${filePath}`);
}

function buildRows(values) {
  if (!values?.length) return [];
  const rows = [];
  for (const cellsIn of values.slice(1)) {
    const cells = [...(cellsIn || [])];
    while (cells.length < 11) cells.push("");
    const [
      date,
      order,
      customerRaw,
      site,
      work,
      loc,
      tech,
      est,
      comments,
      inv,
      amt,
    ] = cells;
    const customer = String(customerRaw || "").trim();
    if (!customer) continue;
    if (/^\d{1,2}[\/\-]\d{1,2}/.test(customer)) continue;
    rows.push({
      date: String(date || "").trim(),
      customer,
      site: String(site || "").trim(),
      work: String(work || "").trim(),
      order_number: String(order || "").trim(),
      google_location: String(loc || "").trim(),
      tech: String(tech || "").trim(),
      est: String(est || "").trim(),
      comments: String(comments || "").trim(),
      invoice_number: String(inv || "").trim(),
      invoice_amount: formatMoneyCell(amt),
      closed_green: "0",
    });
  }
  return rows;
}

function writeCsv(filePath, rows) {
  const lines = [HEADERS.join(",")];
  for (const row of rows) {
    lines.push(HEADERS.map((key) => csvEscape(row[key])).join(","));
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
}

function main() {
  const args = process.argv.slice(2);
  const inPath = args.find((arg) => !arg.startsWith("--"));
  const outArg = args.find((arg) => arg.startsWith("--out="));
  const outPath = outArg ? path.resolve(outArg.slice("--out=".length)) : DEFAULT_OUT;
  if (!inPath) {
    console.error(
      "Usage: node scripts/build-midsouth-wo-csv.cjs <raw-midsouth.json> [--out=data/midsouth-wo.csv]",
    );
    process.exit(1);
  }
  const values = loadValues(path.resolve(inPath));
  const rows = buildRows(values);
  writeCsv(outPath, rows);
  const withAmt = rows.filter((row) => row.invoice_amount).length;
  const withInv = rows.filter((row) => row.invoice_number).length;
  console.log(
    `Wrote ${outPath}: ${rows.length} rows (invoice#=${withInv}, amounts=${withAmt})`,
  );
}

module.exports = { buildRows, writeCsv, HEADERS, formatMoneyCell };

if (require.main === module) {
  main();
}
