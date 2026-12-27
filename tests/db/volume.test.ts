import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, pool } from "./helpers";

/*
 * 10.07: speed with a busy clinic's records. One clinic gets a year's worth of synthetic data, made through the real
 * commands (past visits: one round checked in, then copied to other days): 5 000 patients, 15 000 past visits spread over the last year, and today's 100 patients in the queue.
 * Then the screens used all day are timed, best of three. On a laptop each takes under 150 ms; the budget leaves
 * room for a slow CI machine. A real network adds its own delay on top (see tests/e2e/performance.spec.ts).
 */
afterAll(async () => {
  await pool.end();
});

const PATIENTS = 5000;
const PAST_ROUNDS = 3;
const TODAY = 100;
// Before the fix in 20270110000001 the year's volume report took 1.3 s; now about 0.15 s on a laptop.
const BUDGET_MS = 500;
const timings: string[] = [];

let c: Awaited<ReturnType<typeof createClinic>>;
let reception: string;
let doctor: string;
let somePatient: string;

beforeAll(async () => {
  c = await createClinic("Volume");
  reception = (await addStaff(c.owner, c.org, ["receptionist"], "Accueil Volume")).user;
  doctor = (await addStaff(c.owner, c.org, ["doctor"], "Médecin Volume")).user;
  const run = String(Date.now());
  await asUser(reception, `select count(public.register_patient($1, $2,
      (array['Ngono','Mbarga','Fotso','Tchami','Essomba','Nkeng','Abena','Ndjock'])[1 + g % 8], 'Test ' || g,
      case when g % 2 = 0 then 'female' else 'male' end, null, 1 + g % 80, '+2376' || lpad(g::text, 8, '0'),
      null, null, null, null, null, '[]', 'vol-p-' || g || $3))
    from generate_series(1, ${PATIENTS}) g`, [c.org, c.facility, run]);
  const ids = (await asSuperuser<{ id: string }>("select id from patients where organization_id = $1 order by id", [c.org])).rows.map((r) => r.id);
  const checkIn = (limit: number, round: number) => asUser(reception, `select count(public.check_in_patient($1, $2, p.id, 'consultation',
      case when p.n % 15 = 0 then 'urgent' else 'normal' end, 'triage', null, null, 'vol-v-' || $3 || '-' || p.n))
    from unnest($4::uuid[]) with ordinality p(id, n)`, [c.org, c.facility, `${run}-${round}`, ids.slice(0, limit)]);
  // One round through the real check-in command, moved to past days and ended…
  await checkIn(PATIENTS, 1);
  await asSuperuser(`update visits v set status = 'clinically_closed', outcome = 'home', ticket_date = x.day,
      checked_in_at = x.day + time '08:00' + (x.n % 600) * interval '1 minute', ticket_number = 100000 + x.n,
      service_number = 100000 + x.n
    from (select id, row_number() over (order by id) as n, current_date - 1 - (abs(hashtext(id::text)) % 364) as day
          from visits where organization_id = $1 and status = 'checked_in') x
    where v.id = x.id`, [c.org]);
  // …then copied to other days for the other rounds (much faster than checking in again; same shape of rows).
  const columns = (await asSuperuser<{ c: string }>(
    "select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'visits' order by ordinal_position"))
    .rows.map((r) => r.c);
  for (let round = 2; round <= PAST_ROUNDS; round++) {
    const shift = round * 97;
    const value = (col: string) => ({
      id: "gen_random_uuid()", appointment_id: "null", ticket_number: `ticket_number + ${round - 1} * 100000`,
      ticket_date: `current_date - 1 - ((current_date - 1 - ticket_date) + ${shift}) % 364`,
      // The payment gate is written only through a decision (03.08d); past copies have none.
      gate_outcome: "null", gate_at: "null",
    } as Record<string, string>)[col] ?? col;
    await asSuperuser(`insert into visits (${columns.join(", ")}) select ${columns.map(value).join(", ")}
      from visits where organization_id = $1 and ticket_number between 100001 and 199999`, [c.org]);
    await asSuperuser(`update visits set checked_in_at = ticket_date + (checked_in_at - date_trunc('day', checked_in_at))
      where organization_id = $1 and ticket_number between ${round - 1} * 100000 + 100001 and ${round - 1} * 100000 + 199999`, [c.org]);
  }
  await checkIn(TODAY, PAST_ROUNDS + 1);
  somePatient = (await asSuperuser<{ id: string }>("select id from patients where organization_id = $1 limit 1", [c.org])).rows[0]!.id;
  await asSuperuser("analyze");
}, 300000);

afterAll(() => {
  console.log(`Volume: ${PATIENTS} patients, ${PATIENTS * PAST_ROUNDS + TODAY} visits\n${timings.join("\n")}`);
});

/** Best of three runs, so one slow moment of a shared machine does not decide. */
async function timed(label: string, user: string, sql: string, args: unknown[]) {
  let best = Infinity;
  let rows = 0;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    const r = await asUser(user, sql, args);
    best = Math.min(best, performance.now() - start);
    rows = r.rowCount ?? 0;
  }
  timings.push(`${label.padEnd(46)} ${best.toFixed(0).padStart(5)} ms`);
  expect(best, label).toBeLessThan(BUDGET_MS);
  return rows;
}

describe("a year of records stays quick (10.07)", () => {
  it("has the volume it claims", async () => {
    const n = await asSuperuser<{ p: string; v: string; open: string }>(
      `select (select count(*) from patients where organization_id = $1) as p, (select count(*) from visits where organization_id = $1) as v,
              (select count(*) from visits where organization_id = $1 and status = 'checked_in') as open`, [c.org]);
    expect(n.rows[0]).toEqual({ p: String(PATIENTS), v: String(PATIENTS * PAST_ROUNDS + TODAY), open: String(TODAY) });
  });

  it("finding a patient: by name, by phone, by number, and the duplicate check while registering", async () => {
    const search = "select * from public.search_patients($1, $2, null, null, null, null, 'name', 25, 0)";
    expect(await timed("search by name", reception, search, [c.org, "ngono test 12"])).toBeGreaterThan(0);
    expect(await timed("search by phone", reception, search, [c.org, "+237600004321"])).toBeGreaterThan(0);
    expect(await timed("search by part of a name", reception, search, [c.org, "mbarg"])).toBeGreaterThan(0);
    await timed("duplicate check (similar patients)", reception,
      "select public.find_similar_patients($1, 'Fotso', 'Test 42', null, '+237600000042', '[]') as r", [c.org]);
  });

  it("the waiting room, the billing desk and the patient's history", async () => {
    expect(await timed("waiting room (100 waiting)", reception, "select * from public.list_queue($1, $2)", [c.org, c.facility]))
      .toBe(TODAY);
    await timed("patient's visit history", reception, "select public.list_patient_visits($1, $2) as r", [c.org, somePatient]);
    await timed("dashboard (reception)", reception, "select public.dashboard_summary($1, null) as r", [c.org]);
    await timed("dashboard (owner)", c.owner, "select public.dashboard_summary($1, null) as r", [c.org]);
    await timed("dashboard (doctor)", doctor, "select public.dashboard_summary($1, null) as r", [c.org]);
  });

  it("reports over a whole year", async () => {
    const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    await timed("patient volume report, one year", c.owner, "select public.report_patient_volume($1, null, $2, $3) as r",
      [c.org, yearAgo, today]);
    await timed("consultations report, one year", c.owner, "select public.report_consultations($1, null, $2, $3) as r",
      [c.org, yearAgo, today]);
  });
});
