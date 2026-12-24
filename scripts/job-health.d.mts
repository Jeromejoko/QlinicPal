// Types for scripts/job-health.mjs (used by tests/unit/job-health.test.ts).
export interface JobHealth {
  cron_available: boolean;
  jobs: { name: string; scheduled: boolean; active: boolean; runs: number; failed: number; last_success_at: string | null; late: boolean }[];
  secrets_missing: string[];
  reminder_calls: { total: number; failed: number } | null;
}
export function jobProblems(health: JobHealth): string[];
export function jobHealthIssue(health: JobHealth, date: string, project?: string): string;
