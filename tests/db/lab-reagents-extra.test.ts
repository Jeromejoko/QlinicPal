import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, makeLabTestFree, passLabGate, pool } from "./helpers";

/**
 * Backlog 14 Dec 2026, task 15: the "Reagents" setup step, and extra use recorded for a rerun or a failed test.
 * Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const onHand = (location: string, item: string) =>
  asSuperuser<{ q: string }>("select coalesce(sum(quantity), 0) as q from stock_movements where location_id = $1 and item_id = $2",
    [location, item]).then((r) => Number(r.rows[0]!.q));
type Progress = { tests_without_reagents: number; tasks: Record<string, boolean> };
interface Item { id: string; row_version: number; status: string }

async function setUp(label: string) {
  const c = await createClinic(label);
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Accueil");
  const setup = await call<{ categories: { id: string; kind: string }[] }>(lab.user, "select public.list_stock_setup($1) as r", [c.org]);
  const labCat = setup.categories.find((x) => x.kind === "lab")!.id;
  const strip = await call<{ id: string }>(lab.user,
    "select public.save_inventory_item($1, null, null, $2, 'Bandelette glycémie', null, 'bandelette', true, 0, false, $3) as r",
    [c.org, labCat, key()]);
  const bench = await call<{ id: string }>(c.owner,
    "select public.save_stock_location($1, $2, null, null, 'Laboratoire', 'laboratory', null, false, $3) as r",
    [c.org, c.facility, key()]);
  await call(lab.user, "select public.receive_stock($1, $2, $3, 10, 'BG-1', current_date + 400, null, null, null, null, $4) as r",
    [c.org, bench.id, strip.id, key()]);
  const test = await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify(
    { name: "Glycémie", section: "biochemistry", sample_type: "blood",
      parameters: [{ key: "glu", name: "Glucose", kind: "number", unit: "g/L", decimals: 2 }] }), key()]);
  await makeLabTestFree(test.id);
  return { ...c, lab, reception, strip, bench, test };
}

describe("lab reagents (backlog tasks 14-15)", () => {
  it("the setup checklist flags lab tests that say nothing about the stock they use", async () => {
    const c = await setUp("Reagents-Step");
    let p = await call<Progress>(c.owner, "select public.setup_progress($1) as r", [c.org]);
    expect([p.tasks.reagents, p.tests_without_reagents]).toEqual([false, 1]);
    await call(c.lab.user, "select public.set_lab_test_reagents($1, $2, $3, $4) as r",
      [c.org, c.test.id, JSON.stringify([{ item_id: c.strip.id, quantity: 1 }]), key()]);
    p = await call<Progress>(c.owner, "select public.setup_progress($1) as r", [c.org]);
    expect([p.tasks.reagents, p.tests_without_reagents]).toEqual([true, 0]);
    // A clinic without lab tests has nothing to set.
    const empty = await createClinic("Reagents-None");
    expect((await call<Progress>(empty.owner, "select public.setup_progress($1) as r", [empty.org])).tasks.reagents).toBe(true);
  });

  it("records extra use for a rerun, on top of the first run, and refuses what it should", async () => {
    const c = await setUp("Reagents-Extra");
    const patient = await call<{ patient_id: string }>(c.reception.user,
      "select public.register_patient($1, $2, 'Bravo', 'Synthia', 'female', null, 30, '+237699000002', null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]);
    const visit = await call<{ id: string }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'lab_only', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, patient.patient_id, key()]);
    const order = await call<{ id: string }>(c.lab.user,
      "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, visit.id, [c.test.id], key()]);
    const detail = () => call<{ items: Item[] }>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order.id]);
    const extra = (user: string, item: string, reason = "rerun", note: string | null = "Hémolysé", idem = key()) =>
      call<{ used: { item_name: string; quantity: number; missing: number }[] }>(user,
        "select public.record_lab_extra_use($1, $2, $3, $4, $5) as r", [c.org, item, reason, note, idem]);

    let d = await detail();
    const item = d.items[0]!;
    // Nothing to record before the test says what it uses, nor before the sample is taken.
    await expect(extra(c.lab.user, item.id)).rejects.toThrow("NO_REAGENTS");
    await call(c.lab.user, "select public.set_lab_test_reagents($1, $2, $3, $4) as r",
      [c.org, c.test.id, JSON.stringify([{ item_id: c.strip.id, quantity: 1 }]), key()]);
    await expect(extra(c.lab.user, item.id)).rejects.toThrow("INVALID_TRANSITION");

    await passLabGate(order.id);
    await call(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, order.id, [item.id], key()]);
    // A rerun recorded before the first result does not stop the first run's use.
    const idem = key();
    const first = await extra(c.lab.user, item.id, "failed", null, idem);
    expect(first.used.map((u) => [u.item_name, Number(u.quantity), Number(u.missing)])).toEqual([["Bandelette glycémie", 1, 0]]);
    await extra(c.lab.user, item.id, "failed", null, idem); // same request again: recorded once
    expect(await onHand(c.bench.id, c.strip.id)).toBe(9);
    d = await detail();
    await call(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, d.items[0]!.id, d.items[0]!.row_version, JSON.stringify({ glu: 0.95 }), key()]);
    expect(await onHand(c.bench.id, c.strip.id)).toBe(8);
    await extra(c.lab.user, item.id);
    expect(await onHand(c.bench.id, c.strip.id)).toBe(7);
    const moves = await asSuperuser<{ source_type: string; note: string | null }>(
      "select source_type, note from stock_movements where item_id = $1 and quantity < 0 order by occurred_at, id", [c.strip.id]);
    expect(moves.rows).toEqual([{ source_type: "lab_rerun", note: "Test raté" }, { source_type: "lab_item", note: null },
      { source_type: "lab_rerun", note: "Reprise : Hémolysé" }]);

    await expect(extra(c.reception.user, item.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(extra(c.lab.user, item.id, "other")).rejects.toThrow("INVALID_REQUEST");
    const stranger = await createClinic("Reagents-Stranger");
    await expect(call(stranger.owner, "select public.record_lab_extra_use($1, $2, 'rerun', null, $3) as r",
      [stranger.org, item.id, key()])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'lab.extra_use'", [c.org]);
    expect(audit.rowCount).toBe(2);
  });
});
