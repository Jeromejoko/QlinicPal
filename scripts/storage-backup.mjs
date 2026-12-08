// TD-168: an encrypted copy of the uploaded files (Supabase Storage bucket `clinic-files`), kept outside Supabase.
// docs/feature-specs/td-168-files-backup.md, docs/runbooks/backup-restore.md.
//
//   node scripts/storage-backup.mjs keygen  <folder>            make the key pair (once, on the owner's computer)
//   node scripts/storage-backup.mjs backup  <file>              copy every file into one encrypted backup file
//   node scripts/storage-backup.mjs verify  <file>              check a backup file can be read and is complete
//   node scripts/storage-backup.mjs restore <file>              put the files back (skips files already there)
//
// Settings come from the environment, never from the command line or the code:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   backup and restore
//   BACKUP_PUBLIC_KEY                         backup (the public key: it can lock, not unlock)
//   BACKUP_PRIVATE_KEY, BACKUP_KEY_PASSPHRASE verify and restore (held by the owner only)
//
// The output never names a file: only counts and sizes (paths hold clinic and patient ids).
import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, constants }
  from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

export const BUCKET = "clinic-files";
const MAGIC = Buffer.from("QLINICPAL-FILES-1\n");
const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };

// ---------------------------------------------------------------------------------------------------------------------
// Supabase Storage (REST)

function storage(url, serviceKey, fetchImpl = fetch) {
  const base = `${url.replace(/\/$/, "")}/storage/v1/object`;
  const headers = { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };
  const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");
  const fail = async (what, response) => {
    // The body can repeat the path: only the status is shown.
    throw new Error(`storage ${what} failed with HTTP ${response.status}`);
  };
  return {
    /** Every file in the bucket, folder by folder. */
    async list(prefix = "") {
      const files = [];
      for (let offset = 0; ; offset += 1000) {
        const response = await fetchImpl(`${base}/list/${BUCKET}`, {
          method: "POST", headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: "name", order: "asc" } }),
        });
        if (!response.ok) await fail("list", response);
        const items = await response.json();
        for (const item of items) {
          const path = prefix ? `${prefix}/${item.name}` : item.name;
          if (item.id === null) files.push(...await this.list(path)); // a folder
          else files.push({ path, contentType: item.metadata?.mimetype ?? "application/octet-stream" });
        }
        if (items.length < 1000) return files;
      }
    },
    async download(path) {
      const response = await fetchImpl(`${base}/authenticated/${BUCKET}/${encodePath(path)}`, { headers });
      if (!response.ok) await fail("download", response);
      return Buffer.from(await response.arrayBuffer());
    },
    /** Returns false when the file is already there (a restore can be run again). */
    async upload(path, contentType, data) {
      const response = await fetchImpl(`${base}/${BUCKET}/${encodePath(path)}`, {
        method: "POST", headers: { ...headers, "Content-Type": contentType, "x-upsert": "false" }, body: data,
      });
      if (response.ok) return true;
      const text = await response.text();
      if (response.status === 409 || /already exists|duplicate/i.test(text)) return false;
      return fail("upload", response);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The backup file: MAGIC, length + locked key (RSA-OAEP), IV, AES-256-GCM ciphertext, 16-byte tag.
// Inside: for each file "F" + path length + path + type length + type + size (8 bytes) + SHA-256 + bytes; then "E" + count.

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function fileRecord({ path, contentType, data }) {
  const p = Buffer.from(path, "utf8");
  const t = Buffer.from(contentType, "utf8");
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(data.length));
  return Buffer.concat([Buffer.from("F"), u32(p.length), p, u32(t.length), t, size, createHash("sha256").update(data).digest(), data]);
}

export function generateKeys(passphrase) {
  if (!passphrase || passphrase.length < 12) throw new Error("the passphrase must be at least 12 characters");
  return generateKeyPairSync("rsa", {
    modulusLength: 4096,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase },
  });
}

/** Copies every file of the bucket into `outFile`, locked with the public key. */
export async function backup({ url, serviceKey, publicKey, outFile, fetchImpl }) {
  const store = storage(url, serviceKey, fetchImpl);
  const files = await store.list();
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const lockedKey = publicEncrypt({ key: publicKey, ...OAEP }, key);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  let bytes = 0;
  async function* records() {
    for (const file of files) {
      const data = await store.download(file.path);
      bytes += data.length;
      yield fileRecord({ ...file, data });
    }
    yield Buffer.concat([Buffer.from("E"), u32(files.length)]);
  }
  const out = createWriteStream(outFile, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, u32(lockedKey.length), lockedKey, iv]));
  await pipeline(Readable.from(records()), cipher, out, { end: false });
  out.end(cipher.getAuthTag());
  await new Promise((resolve, reject) => out.on("finish", resolve).on("error", reject));
  return { files: files.length, bytes };
}

/** Reads a backup file; calls onFile for each file. Throws if the file was changed, cut short or locked with another key. */
export async function readBackup({ inFile, privateKey, passphrase, onFile = async () => {} }) {
  const chunks = [];
  for await (const chunk of createReadStream(inFile)) chunks.push(chunk);
  const all = Buffer.concat(chunks);
  if (!all.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("not a QlinicPal files backup");
  let at = MAGIC.length;
  const keyLength = all.readUInt32BE(at);
  at += 4;
  const key = privateDecrypt({ key: privateKey, passphrase, ...OAEP }, all.subarray(at, at + keyLength));
  at += keyLength;
  const iv = all.subarray(at, at + 12);
  at += 12;
  if (all.length - at < 16) throw new Error("the backup file is cut short");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(all.subarray(all.length - 16));
  // Checked as a whole before anything is used: final() throws if a single byte was changed.
  const plain = Buffer.concat([decipher.update(all.subarray(at, all.length - 16)), decipher.final()]);

  let p = 0;
  const take = (n) => {
    if (p + n > plain.length) throw new Error("the backup file is cut short");
    const part = plain.subarray(p, p + n);
    p += n;
    return part;
  };
  const files = [];
  for (;;) {
    const type = take(1).toString();
    if (type === "E") {
      const count = take(4).readUInt32BE();
      if (count !== files.length) throw new Error("the backup file is incomplete");
      break;
    }
    if (type !== "F") throw new Error("the backup file is damaged");
    const path = take(take(4).readUInt32BE()).toString("utf8");
    const contentType = take(take(4).readUInt32BE()).toString("utf8");
    const size = Number(take(8).readBigUInt64BE());
    const sum = take(32);
    const data = take(size);
    if (!createHash("sha256").update(data).digest().equals(sum)) throw new Error("a file in the backup is damaged");
    files.push({ path, contentType, data });
  }
  for (const file of files) await onFile(file);
  return { files: files.length, bytes: files.reduce((n, f) => n + f.data.length, 0) };
}

/** Puts the files back into the bucket. Files already there are left as they are. */
export async function restore({ url, serviceKey, inFile, privateKey, passphrase, fetchImpl }) {
  const store = storage(url, serviceKey, fetchImpl);
  let added = 0;
  let present = 0;
  const result = await readBackup({
    inFile, privateKey, passphrase,
    onFile: async ({ path, contentType, data }) => {
      if (await store.upload(path, contentType, data)) added += 1;
      else present += 1;
    },
  });
  return { ...result, added, present };
}

// ---------------------------------------------------------------------------------------------------------------------

function need(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (docs/runbooks/backup-restore.md)`);
  return value;
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function main([command, target]) {
  if (!target) throw new Error("usage: node scripts/storage-backup.mjs keygen|backup|verify|restore <file or folder>");
  if (command === "keygen") {
    const { publicKey, privateKey } = generateKeys(need("BACKUP_KEY_PASSPHRASE"));
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "qlinicpal-backup-public.pem"), publicKey);
    writeFileSync(join(target, "qlinicpal-backup-private.pem"), privateKey, { mode: 0o600 });
    console.log(`Keys written to ${target}. Keep the private key and its passphrase offline, in two separate places.`);
  } else if (command === "backup") {
    const r = await backup({ url: need("SUPABASE_URL"), serviceKey: need("SUPABASE_SERVICE_ROLE_KEY"),
      publicKey: need("BACKUP_PUBLIC_KEY"), outFile: target });
    console.log(`Backed up ${r.files} file(s), ${mb(r.bytes)}.`);
  } else if (command === "verify") {
    const r = await readBackup({ inFile: target, privateKey: need("BACKUP_PRIVATE_KEY"), passphrase: need("BACKUP_KEY_PASSPHRASE") });
    console.log(`The backup is complete and unchanged: ${r.files} file(s), ${mb(r.bytes)}.`);
  } else if (command === "restore") {
    const r = await restore({ url: need("SUPABASE_URL"), serviceKey: need("SUPABASE_SERVICE_ROLE_KEY"), inFile: target,
      privateKey: need("BACKUP_PRIVATE_KEY"), passphrase: need("BACKUP_KEY_PASSPHRASE") });
    console.log(`Restored ${r.added} file(s); ${r.present} were already there. ${r.files} file(s) in the backup.`);
  } else {
    throw new Error(`unknown command ${command}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`storage-backup: ${error.message}`);
    process.exit(1);
  });
}
