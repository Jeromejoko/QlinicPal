/**
 * TD-016: report crashes and unexpected errors without any person, clinic or patient information
 * (docs/feature-specs/td-016-error-monitoring.md, ADR 0003). The database cleans everything again before storing it.
 */

export type ErrorKind = "screen" | "unhandled" | "unexpected_answer";

export interface ErrorReport {
  kind: ErrorKind;
  fingerprint: string;
  message: string;
  stack: string | null;
  route: string;
  appVersion: string;
  browser: string;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const QUOTED = /"[^"]*"|'[^']*'|«[^»]*»/g;
const UUID = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;

function scrub(text: string, digits: number): string {
  return text.replace(EMAIL, "[email]").replace(QUOTED, '"…"').replace(UUID, ":id").replace(new RegExp(`[0-9]{${digits},}`, "g"), "#");
}

/** First line only, no email, quoted value, id or number of 3 digits or more. */
export function scrubMessage(message: string): string {
  return scrub(message.split("\n")[0] ?? "", 3).slice(0, 300);
}

/** Up to 15 frames, each reduced to "function file:line:column", without the page's query. */
export function scrubStack(stack: string | undefined): string | null {
  if (!stack) return null;
  const frames = stack.split("\n").slice(1).map((line) => line.trim()).filter((line) => /:\d+:\d+\)?$/.test(line)).slice(0, 15)
    .map((line) => scrub(line.replace(/\?[^:)]*/, ""), 7));
  return frames.length ? frames.join("\n").slice(0, 2000) : null;
}

/** The screen's path, with every id and number replaced; never the query (searches) or the part after "#". */
export function scrubRoute(path: string): string {
  return scrub(path.split(/[?#]/)[0] ?? "", 1).replace(/#/g, ":id").slice(0, 200);
}

/** Short, stable name for "the same error": kind, message and first frame. */
export function fingerprintOf(kind: ErrorKind, message: string, stack: string | null): string {
  const text = `${kind}|${message}|${stack?.split("\n")[0] ?? ""}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** "Chrome 131", "Firefox 133 mobile"…: enough to reproduce, nothing more. */
export function browserOf(userAgent: string): string {
  const mobile = /Mobi|Android/i.test(userAgent) ? " mobile" : "";
  for (const [name, pattern] of [["Samsung", /SamsungBrowser\/(\d+)/], ["Opera", /OPR\/(\d+)/], ["Edge", /Edg\/(\d+)/],
    ["Firefox", /Firefox\/(\d+)/], ["Chrome", /Chrome\/(\d+)/], ["Safari", /Version\/(\d+).*Safari/]] as const) {
    const match = pattern.exec(userAgent);
    if (match) return `${name} ${match[1]}${mobile}`;
  }
  return `Other${mobile}`;
}

/** Not bugs: a lost connection, a screen file missing after a new version, other sites' scripts, a layout warning. */
export function isNoise(message: string): boolean {
  return /failed to fetch|networkerror|load failed|network request failed|dynamically imported module|importing a module script failed|not a valid javascript mime type|^script error\.?$|resizeobserver loop/i
    .test(message);
}

type Sink = (report: ErrorReport) => void;
let sink: Sink | null = null;
const sentThisPage = new Set<string>();
const MAX_PER_PAGE = 20;

/** Where reports go (set once at start-up). Without a sink, nothing is reported (unit tests, sign-in pages). */
export function setErrorSink(next: Sink | null): void {
  sink = next;
  sentThisPage.clear();
}

export function reportError(kind: ErrorKind, error: unknown): void {
  try {
    if (!sink || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    const raw = error instanceof Error ? `${error.name}: ${error.message}`
      : typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message)
        : String(error);
    if (isNoise(raw)) return;
    const message = scrubMessage(raw);
    const stack = scrubStack(error instanceof Error ? error.stack : undefined);
    const fingerprint = fingerprintOf(kind, message, stack);
    if (sentThisPage.has(fingerprint) || sentThisPage.size >= MAX_PER_PAGE) return;
    sentThisPage.add(fingerprint);
    sink({
      kind, fingerprint, message, stack,
      route: typeof location === "undefined" ? "" : scrubRoute(location.pathname),
      appVersion: __APP_VERSION__,
      browser: typeof navigator === "undefined" ? "" : browserOf(navigator.userAgent),
    });
  } catch {
    // Reporting must never break the app.
  }
}
