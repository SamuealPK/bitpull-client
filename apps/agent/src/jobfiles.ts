import { createHash } from "node:crypto";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { decryptPart, encryptPart, normalizeRepoPath } from "@bitpull/core";
import type { NewFile } from "./client.js";

/**
 * Large job files: encrypted here in parts with the job's key, then sent straight to the object store
 * with signed links, and fetched the same way by the computer that needs them. Neither the store nor
 * the BitPull server can read them.
 */

/** Parts in flight at once: fast on a good line, without holding too much in memory. */
const PARALLEL = 3;
const TRIES = 4;
/** One part (at most a few tens of MB) gets 5 minutes, then it is tried again. */
const PART_TIMEOUT_MS = 5 * 60_000;

/** A large file of a job, as written in the job's encrypted part. */
export interface JobFileRef {
  path: string;
  id: string;
  bytes: number;
  partBytes: number;
  /** SHA-256 of the plain file: the receiver checks it. */
  sha256?: string;
}

async function retry<T>(what: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < TRIES; i++) {
    try {
      return await what();
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** i));
    }
  }
  throw last;
}

async function pool(n: number, run: (i: number) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < n) await run(next++);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, n) }, worker));
}

/** Encrypts a local file part by part and uploads it to the links of `file`. Returns its checksum. */
export async function uploadFile(key: Buffer, local: string, file: NewFile, fetcher: typeof fetch = fetch): Promise<string> {
  const fh = await open(local, "r");
  try {
    const size = (await fh.stat()).size;
    if (size !== file.bytes) throw new Error("file changed while sending");
    const hashes: Buffer[] = new Array(file.parts);
    await pool(file.parts, async (n) => {
      const len = Math.min(file.partBytes, size - n * file.partBytes);
      const buf = Buffer.alloc(Math.max(0, len));
      if (len > 0) await fh.read(buf, 0, len, n * file.partBytes);
      hashes[n] = createHash("sha256").update(buf).digest();
      const body = encryptPart(key, buf, `${file.id}/${n}`);
      await retry(async () => {
        // Never waits forever: a stuck upload kept finished frames in "sending_results" for 45 minutes (2026-12-09).
        const res = await fetcher(file.urls[n]!, { method: "PUT", body: new Uint8Array(body), headers: { "content-type": "application/octet-stream" }, signal: AbortSignal.timeout(PART_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`upload failed: ${res.status}`);
      });
    });
    // A checksum of the part checksums: the same file always gives the same value.
    return createHash("sha256").update(Buffer.concat(hashes)).digest("hex");
  } finally {
    await fh.close();
  }
}

/** Downloads and decrypts a file into `dest`. A missing, altered or moved part fails the download. */
export async function downloadFile(key: Buffer, urls: string[], ref: Pick<JobFileRef, "id" | "bytes" | "partBytes" | "sha256">, dest: string, fetcher: typeof fetch = fetch): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  // "wx": never replaces an existing file, nor follows a link already there.
  const fh = await open(dest, "wx");
  try {
    const hashes: Buffer[] = new Array(urls.length);
    await pool(urls.length, async (n) => {
      const blob = await retry(async () => {
        const res = await fetcher(urls[n]!, { signal: AbortSignal.timeout(PART_TIMEOUT_MS) });
        if (!res.ok) throw new Error(`download failed: ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      });
      const plain = decryptPart(key, blob, `${ref.id}/${n}`);
      const expected = Math.min(ref.partBytes, ref.bytes - n * ref.partBytes);
      if (plain.length !== Math.max(0, expected)) throw new Error("file part has the wrong size");
      hashes[n] = createHash("sha256").update(plain).digest();
      if (plain.length) await fh.write(plain, 0, plain.length, n * ref.partBytes);
    });
    if (ref.sha256 && createHash("sha256").update(Buffer.concat(hashes)).digest("hex") !== ref.sha256) throw new Error("file does not match its checksum");
  } catch (err) {
    await fh.close().catch(() => undefined);
    await rm(dest, { force: true });
    throw err;
  }
  await fh.close();
}

/** Where a job's file goes inside a folder: never outside it, whatever its name says. */
export function placeIn(folder: string, path: string): string | null {
  const rel = normalizeRepoPath(path);
  if (!rel) return null;
  const root = resolve(folder);
  const target = resolve(root, rel);
  return target.startsWith(root + sep) ? target : null;
}

export const fileSize = async (p: string) => (await stat(p)).size;

/** Human size: "1.5 GB". */
export function gbText(bytes: number): string {
  if (bytes >= 1e9) return `${Math.round((bytes / 1e9) * 10) / 10} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

