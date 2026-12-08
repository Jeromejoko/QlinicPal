// 10.07: size budget for slow connections; fails if a budget is exceeded.
// Sizes are gzip-compressed bytes, what actually travels over the network.
// It makes its own build with placeholder Supabase settings: without them the app is dropped as unused and the
// files look far smaller than what a clinic really downloads.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const KB = 1024;
const BUDGET = {
  entry: 165 * KB, // the app code needed before the first screen (React and the Supabase client are most of it)
  language: 40 * KB, // one language file
  css: 12 * KB,
  screen: 45 * KB, // any single screen, fetched when first opened
  firstLoad: 210 * KB, // entry + styles + one language: everything a first visit needs for the sign-in screen
};

const out = ".size-build";
execFileSync("npx", ["vite", "build", "--outDir", out, "--emptyOutDir"], {
  stdio: "ignore",
  env: { ...process.env, VITE_SUPABASE_URL: "https://placeholder.supabase.co", VITE_SUPABASE_ANON_KEY: "placeholder-anon-key" },
});
const dir = `${out}/assets`;
const size = (file) => gzipSync(readFileSync(join(dir, file)), { level: 9 }).length;
const html = readFileSync(`${out}/index.html`, "utf8");
const entry = html.match(/src="\/assets\/([^"]+\.js)"/)?.[1];
const css = html.match(/href="\/assets\/([^"]+\.css)"/)?.[1];
if (!entry || !css) throw new Error(`${out}/index.html: entry script or stylesheet not found`);

const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
const languages = files.filter((f) => /^(en|fr)-[\w-]+\.js$/.test(f));
const screens = files.filter((f) => f !== entry && !languages.includes(f));

const rows = [];
const problems = [];
const check = (label, bytes, budget) => {
  rows.push(`${label.padEnd(40)} ${(bytes / KB).toFixed(1).padStart(7)} kB  (budget ${(budget / KB).toFixed(0)} kB)`);
  if (bytes > budget) problems.push(`${label}: ${(bytes / KB).toFixed(1)} kB is over ${(budget / KB).toFixed(0)} kB`);
};

check(`entry ${entry}`, size(entry), BUDGET.entry);
check(`styles ${css}`, size(css), BUDGET.css);
for (const f of languages) check(`language ${f}`, size(f), BUDGET.language);
const biggest = screens.map((f) => [f, size(f)]).sort((a, b) => b[1] - a[1]);
for (const [f, bytes] of biggest.slice(0, 3)) check(`screen ${f}`, bytes, BUDGET.screen);
for (const [f, bytes] of biggest.slice(3)) if (bytes > BUDGET.screen) check(`screen ${f}`, bytes, BUDGET.screen);
const heaviestLanguage = Math.max(...languages.map(size));
check("first visit (entry + styles + language)", size(entry) + size(css) + heaviestLanguage, BUDGET.firstLoad);

console.log(rows.join("\n"));
console.log(`${screens.length} screen files, fetched when first opened.`);
if (problems.length) {
  console.error(`\nSize budget exceeded (docs/feature-specs/10.07-10.08-performance-mobile.md):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
