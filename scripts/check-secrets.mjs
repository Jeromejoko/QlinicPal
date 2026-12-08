// 10.09: no secret reaches the browser. Fails if
// - the app code reads any setting other than the public Supabase address and public (anon) key: anything named VITE_
//   is copied into the files every visitor downloads;
// - the app code or the built files contain a Supabase service-role key, a secret key, a private key, or a token
//   that is not the public anon key.
// Run after `npm run size`, which leaves a full build in .size-build (or pass another folder).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ALLOWED_SETTINGS = new Set(["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY"]);
const built = process.argv[2] ?? ".size-build";

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
});

const problems = [];
const jwtRole = (token) => {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).role ?? null;
  } catch {
    return null;
  }
};

function scan(path, text) {
  if (/service[_-]?role[_-]?key|SUPABASE_SERVICE_ROLE/i.test(text)) problems.push(`${path}: mentions the service-role key`);
  if (/\bsb_secret_[A-Za-z0-9_-]{10,}/.test(text)) problems.push(`${path}: contains a Supabase secret key`);
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) problems.push(`${path}: contains a private key`);
  for (const [token] of text.matchAll(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g)) {
    if (jwtRole(token) !== "anon") problems.push(`${path}: contains a token with role "${jwtRole(token)}"`);
  }
}

for (const path of files("src")) {
  const text = readFileSync(path, "utf8");
  for (const [, name] of text.matchAll(/import\.meta\.env\.([A-Z0-9_]+)/g)) {
    if (!ALLOWED_SETTINGS.has(name)) problems.push(`${path}: reads ${name}; only ${[...ALLOWED_SETTINGS].join(" and ")} may reach the browser`);
  }
  scan(path, text);
}
for (const path of files(built)) if (/\.(js|html|css|json|map)$/.test(path)) scan(path, readFileSync(path, "utf8"));

if (problems.length) {
  console.error(`Secrets check failed (docs/security/review-2026-12.md):\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Secrets check: no secret in src/ or ${built}/.`);
