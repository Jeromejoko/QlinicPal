import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { backup, BUCKET, generateKeys, readBackup, restore } from "../../scripts/storage-backup.mjs";

/*
 * TD-168: the encrypted copy of uploaded files, against a fake Supabase Storage that behaves like the real REST API
 * (folders listed with id null, private download, upload refused when the file exists). Synthetic files only.
 */
const SERVICE_KEY = "service-key-for-tests";
const PASSPHRASE = "a long test passphrase";
let keys: { publicKey: string; privateKey: string };
let dir: string;

beforeAll(() => {
  keys = generateKeys(PASSPHRASE);
  dir = mkdtempSync(join(tmpdir(), "qp-files-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Stored = Map<string, { contentType: string; data: Buffer }>;

function fakeStorage(files: Stored): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Bearer ${SERVICE_KEY}`) return new Response("{}", { status: 403 });
    const prefix = `/storage/v1/object/`;
    const rest = url.pathname.slice(prefix.length);
    if (rest === `list/${BUCKET}`) {
      const body = JSON.parse(String(init?.body)) as { prefix: string; limit: number; offset: number };
      const base = body.prefix ? `${body.prefix}/` : "";
      const names = new Map<string, boolean>();
      for (const path of [...files.keys()].filter((p) => p.startsWith(base)).sort()) {
        const [first, ...more] = path.slice(base.length).split("/");
        names.set(first!, more.length > 0);
      }
      const items = [...names].map(([name, folder]) => folder ? { name, id: null }
        : { name, id: name, metadata: { mimetype: files.get(base + name)!.contentType } });
      return Response.json(items.slice(body.offset, body.offset + body.limit));
    }
    const path = decodeURIComponent(rest.replace(/^authenticated\//, "").slice(BUCKET.length + 1));
    if (init?.method === "POST") {
      if (files.has(path)) return Response.json({ statusCode: "409", error: "Duplicate", message: "The resource already exists" }, { status: 400 });
      files.set(path, { contentType: headers.get("content-type")!, data: Buffer.from(init.body as Uint8Array) });
      return Response.json({ Key: path });
    }
    const file = files.get(path);
    return file ? new Response(new Uint8Array(file.data)) : new Response("{}", { status: 404 });
  }) as typeof fetch;
}

function sampleBucket(): Stored {
  const org = "org/7c9e6679-7425-40de-944b-e07fc1f90ae7";
  return new Map([
    [`${org}/branding/logo.png`, { contentType: "image/png", data: randomBytes(2_000) }],
    [`${org}/patients/0b1d2e3f-0000-4000-8000-000000000001/compte rendu é.pdf`, { contentType: "application/pdf", data: randomBytes(300_000) }],
    [`${org}/patients/0b1d2e3f-0000-4000-8000-000000000002/scan.jpg`, { contentType: "image/jpeg", data: Buffer.alloc(0) }],
  ]);
}

describe("encrypted copy of uploaded files (TD-168)", () => {
  it("copies every file, in every folder, into one file that cannot be read without the private key", async () => {
    const live = sampleBucket();
    const file = join(dir, "copy.qpfiles");
    const result = await backup({ url: "https://project.test", serviceKey: SERVICE_KEY, publicKey: keys.publicKey, outFile: file, fetchImpl: fakeStorage(live) });
    expect(result).toEqual({ files: 3, bytes: 302_000 });
    const raw = readFileSync(file);
    // Neither the paths nor the contents appear in the clear.
    expect(raw.includes(Buffer.from("patients"))).toBe(false);
    expect(raw.includes(live.values().next().value!.data.subarray(0, 64))).toBe(false);

    const read: string[] = [];
    await readBackup({ inFile: file, privateKey: keys.privateKey, passphrase: PASSPHRASE, onFile: async (f) => { read.push(f.path); } });
    expect(read.sort()).toEqual([...live.keys()].sort());
    await expect(readBackup({ inFile: file, privateKey: keys.privateKey, passphrase: "the wrong passphrase" })).rejects.toThrow();
    const other = generateKeys("another long passphrase");
    await expect(readBackup({ inFile: file, privateKey: other.privateKey, passphrase: "another long passphrase" })).rejects.toThrow();
  });

  it("puts the files back into an empty project, byte for byte, and can be run again safely", async () => {
    const live = sampleBucket();
    const file = join(dir, "restore.qpfiles");
    await backup({ url: "https://project.test", serviceKey: SERVICE_KEY, publicKey: keys.publicKey, outFile: file, fetchImpl: fakeStorage(live) });

    const fresh: Stored = new Map();
    const first = await restore({ url: "https://new.test", serviceKey: SERVICE_KEY, inFile: file, privateKey: keys.privateKey, passphrase: PASSPHRASE, fetchImpl: fakeStorage(fresh) });
    expect(first).toMatchObject({ files: 3, added: 3, present: 0 });
    for (const [path, original] of live) {
      expect(fresh.get(path)?.contentType).toBe(original.contentType);
      expect(fresh.get(path)?.data.equals(original.data)).toBe(true);
    }
    const again = await restore({ url: "https://new.test", serviceKey: SERVICE_KEY, inFile: file, privateKey: keys.privateKey, passphrase: PASSPHRASE, fetchImpl: fakeStorage(fresh) });
    expect(again).toMatchObject({ added: 0, present: 3 });
  });

  it("refuses a changed or cut-short copy before restoring anything", async () => {
    const live = sampleBucket();
    const file = join(dir, "damaged.qpfiles");
    await backup({ url: "https://project.test", serviceKey: SERVICE_KEY, publicKey: keys.publicKey, outFile: file, fetchImpl: fakeStorage(live) });
    const raw = readFileSync(file);
    const changed = Buffer.from(raw);
    changed[changed.length - 1000]! ^= 1;
    writeFileSync(join(dir, "changed.qpfiles"), changed);
    writeFileSync(join(dir, "short.qpfiles"), raw.subarray(0, raw.length - 5000));

    for (const name of ["changed.qpfiles", "short.qpfiles"]) {
      const fresh: Stored = new Map();
      await expect(restore({ url: "https://new.test", serviceKey: SERVICE_KEY, inFile: join(dir, name), privateKey: keys.privateKey, passphrase: PASSPHRASE, fetchImpl: fakeStorage(fresh) }))
        .rejects.toThrow();
      expect(fresh.size).toBe(0);
    }
  });

  it("says why it stopped without naming any file", async () => {
    const live = sampleBucket();
    await expect(backup({ url: "https://project.test", serviceKey: "wrong", publicKey: keys.publicKey, outFile: join(dir, "x.qpfiles"), fetchImpl: fakeStorage(live) }))
      .rejects.toThrow(/^storage list failed with HTTP 403$/);
    expect(() => generateKeys("short")).toThrow(/12 characters/);
  });
});
