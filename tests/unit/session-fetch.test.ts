import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setErrorSink, type ErrorReport } from "@/lib/error-report";
import { errorMessageKey } from "@/lib/errors";
import { sessionFetch } from "@/lib/session-fetch";

/* Issue #146: a call is never sent as "nobody" when the sign-in could not be renewed. Synthetic values only. */
const URL_ = "https://project.example.test";
const KEY = "sb_publishable_test";
const now = () => Math.floor(Date.now() / 1000);

function setup(expiresIn: number | null) {
  const calls: { path: string; authorization: string | null }[] = [];
  let online = false;
  const token = (name: string, seconds: number) => ({ access_token: name, refresh_token: "r1", token_type: "bearer",
    expires_in: seconds, expires_at: now() + seconds, user: { id: "u1" } });
  const saved = new Map<string, string>();
  if (expiresIn !== null) saved.set("session", JSON.stringify(token("old", expiresIn)));
  const send = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    calls.push({ path: pathname, authorization: new Headers(init?.headers).get("Authorization") });
    if (pathname === "/auth/v1/token" && !online) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(Response.json(pathname === "/auth/v1/token" ? token("new", 3600) : { orders: [] }));
  }) as unknown as typeof fetch;
  const client = createClient(URL_, KEY, {
    auth: { persistSession: true, autoRefreshToken: false, storageKey: "session",
      storage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v), removeItem: (k) => void saved.delete(k) } },
    global: { fetch: sessionFetch(KEY, send) },
  });
  return { client, calls, goOnline: () => { online = true; } };
}

const rpcCalls = (calls: { path: string }[]) => calls.filter((c) => c.path.startsWith("/rest/"));

describe("calls when the sign-in is not renewed (#146)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); setErrorSink(null); });

  it("sends the person's own sign-in when it is valid", async () => {
    const { client, calls } = setup(3600);
    const { error } = await client.rpc("list_lab_worklist", {});
    expect(error).toBeNull();
    expect(rpcCalls(calls)).toEqual([{ path: "/rest/v1/rpc/list_lab_worklist", authorization: "Bearer old" }]);
  });

  it("does not send the call without the sign-in, says the connection was lost, reports nothing, then recovers", async () => {
    const reports: ErrorReport[] = [];
    setErrorSink((r) => reports.push(r));
    const { client, calls, goOnline } = setup(-60);
    const first = client.rpc("list_lab_worklist", {}).then((r) => r);
    await vi.advanceTimersByTimeAsync(60_000);
    const { error } = await first;
    expect(rpcCalls(calls)).toEqual([]);
    expect(errorMessageKey(error)).toBe("connection.lost");
    expect(reports).toEqual([]);

    goOnline();
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await client.rpc("list_lab_worklist", {})).error).toBeNull();
    expect(rpcCalls(calls)).toEqual([{ path: "/rest/v1/rpc/list_lab_worklist", authorization: "Bearer new" }]);
  });

  it("covers files and server functions, and leaves sign-in alone", async () => {
    const { client, calls } = setup(null);
    expect((await client.storage.from("files").createSignedUrl("a", 60)).error?.message).toContain("Failed to fetch");
    expect((await client.functions.invoke("invite-staff", { body: {} })).error).not.toBeNull();
    expect(calls).toEqual([]);
    await client.auth.signInWithPassword({ email: "aline@example.test", password: "correct-horse" });
    expect(calls.map((c) => c.path)).toEqual(["/auth/v1/token"]);
  });
});
