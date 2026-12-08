// TD-016: turns the daily count (scripts/error-summary.sql, run with `supabase db query --output-format json`) into the
// text of a GitHub issue. Counts only, because the repository is public. Prints nothing when there was no error.
// Usage: node scripts/error-summary.mjs <query output file> <date>
import { readFileSync } from "node:fs";

const [file, date] = process.argv.slice(2);
const text = readFileSync(file, "utf8");
const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
const row = (Array.isArray(json) ? json : json.rows)?.[0];
const [kinds, total, fresh] = [row?.kinds, row?.total, row?.new_kinds].map(Number);
if (![kinds, total, fresh].every(Number.isInteger)) {
  console.error("error-summary: unexpected query output");
  process.exit(1);
}
if (total > 0) {
  console.log(`In the 24 hours before ${date}, the app recorded **${total}** error(s) of **${kinds}** kind(s)` +
    (fresh > 0 ? `, of which **${fresh}** never seen before.` : ", all seen before."));
  console.log("");
  console.log("Details (cleaned, no patient data) are in Supabase only, never here: this repository is public.");
  console.log("How to read them and what to do: `docs/runbooks/error-monitoring.md`.");
}
