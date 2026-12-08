// Types for scripts/storage-backup.mjs (used by tests/unit/storage-backup.test.ts).
type FetchLike = typeof fetch;
export const BUCKET: string;
export function generateKeys(passphrase: string): { publicKey: string; privateKey: string };
export function backup(options: { url: string; serviceKey: string; publicKey: string; outFile: string; fetchImpl?: FetchLike }):
  Promise<{ files: number; bytes: number }>;
export function readBackup(options: { inFile: string; privateKey: string; passphrase: string;
  onFile?: (file: { path: string; contentType: string; data: Buffer }) => Promise<void> }): Promise<{ files: number; bytes: number }>;
export function restore(options: { url: string; serviceKey: string; inFile: string; privateKey: string; passphrase: string; fetchImpl?: FetchLike }):
  Promise<{ files: number; bytes: number; added: number; present: number }>;
