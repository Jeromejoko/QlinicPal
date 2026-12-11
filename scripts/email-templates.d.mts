// Types for scripts/email-templates.mjs (used by tests/unit/email-templates.test.ts).
export function authConfig(dir?: URL): Record<string, string>;
export function differences(wanted: Record<string, string>, current: Record<string, unknown>): string[];
export function hasCustomSmtp(current: Record<string, unknown>): boolean;
export function run(command: "push" | "check", options: { ref: string; token: string; fetchImpl?: typeof fetch; dir?: URL }):
  Promise<{ differ?: string[]; updated?: string[]; skipped?: true }>;
