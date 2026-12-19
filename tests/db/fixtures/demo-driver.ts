import { Json, type Driver } from "../../../scripts/demo-clinic/seed";
import { asSuperuser, asUser } from "../helpers";

/** Runs the demo clinic seed (scripts/demo-clinic) straight against the test database. */
const sqlOf = (fn: string, args: Record<string, unknown>) => {
  const names = Object.keys(args);
  const values = names.map((n) => (args[n] instanceof Json ? JSON.stringify((args[n] as Json).value) : args[n]));
  return { call: `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`, values };
};
export const local: Driver = {
  async createUser(email, fullName) {
    const r = await asSuperuser<{ id: string }>(
      "insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), $1, $2) returning id", [email, { full_name: fullName }]);
    return r.rows[0]!.id;
  },
  async call<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const q = sqlOf(fn, args);
    return asUser<{ r: T }>(userId, `select ${q.call} as r`, q.values).then((r) => r.rows[0]!.r);
  },
  async rows<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const q = sqlOf(fn, args);
    return asUser(userId, `select * from ${q.call}`, q.values).then((r) => r.rows as T[]);
  },
};
