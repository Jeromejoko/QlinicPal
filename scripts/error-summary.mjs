// TD-016: turns the daily count into the text of a GitHub issue. Counts only, because the repository is public. Prints
// nothing when there was no error. The count is the answer of `public.error_summary()` (TD-181, the daily check), or of
// scripts/error-summary.sql run with `supabase db query --output-format json` (by hand).
// Usage: node scripts/error-summary.mjs <count file> <date> [project name]
import { readFileSync } from "node:fs";

const [file, date, project] = process.argv.slice(2);
const text = readFileSync(file, "utf8");
const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
const row = Array.isArray(json) ? json[0] : json.rows ? json.rows[0] : json;
const [kinds, total, fresh] = [row?.kinds, row?.total, row?.new_kinds].map(Number);
if (![kinds, total, fresh].every(Number.isInteger)) {
  console.error("error-summary: unexpected query output");
  process.exit(1);
}
if (total > 0) {
  console.log(`In the 24 hours before ${date}, the app${project ? ` (${project})` : ""} recorded **${total}** error(s) of **${kinds}** kind(s)` +
    (fresh > 0 ? `, of which **${fresh}** never seen before.` : ", all seen before."));
  console.log("");
  console.log("Details (cleaned, no patient data) are in Supabase only, never here: this repository is public.");
  console.log("How to read them and what to do: `docs/runbooks/error-monitoring.md`.");
}
