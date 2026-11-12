import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccessPolicy } from "./access.js";
import type { Manifest } from "./manifest.js";
import { readTextFile, type RepoFile } from "./scan.js";
import { scanText } from "./secrets.js";

/** One shared file, identified by its content hash. */
export interface IndexedFile {
  path: string;
  sha256: string;
  size: number;
}

/** What an author publishes: the manifest plus the exact files others may read. */
export interface Release {
  manifest: Manifest;
  files: IndexedFile[];
}

export interface SignedRelease extends Release {
  /** sha256 of the canonical release: changes whenever any file or the manifest changes. */
  version: string;
  /** Base64 ed25519 signature of the version by the author's node key. */
  signature: string;
  /** Base64 DER (spki) ed25519 public key of the author's node. */
  publicKey: string;
}

export interface NodeKeys {
  publicKey: string;
  privateKey: string;
}

/** JSON with object keys sorted at every level, so the same data always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

export function releaseVersion(release: Release): string {
  return sha256(canonicalJson({ manifest: release.manifest, files: release.files }));
}

export function generateNodeKeys(): NodeKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

export function signRelease(release: Release, keys: NodeKeys): SignedRelease {
  const version = releaseVersion(release);
  const key = createPrivateKey({ key: Buffer.from(keys.privateKey, "base64"), format: "der", type: "pkcs8" });
  const signature = sign(null, Buffer.from(version), key).toString("base64");
  return { ...release, version, signature, publicKey: keys.publicKey };
}

/** Checks the version matches the content and was signed by the given key. */
export function verifyRelease(release: SignedRelease, expectedPublicKey = release.publicKey): boolean {
  if (release.publicKey !== expectedPublicKey) return false;
  if (releaseVersion(release) !== release.version) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(release.publicKey, "base64"), format: "der", type: "spki" });
    return verify(null, Buffer.from(release.version), key, Buffer.from(release.signature, "base64"));
  } catch {
    return false;
  }
}

/**
 * Builds the file index of a release: every file the policy allows that is
 * text, small enough to share and free of credentials.
 */
export async function buildIndex(root: string, files: RepoFile[], policy: AccessPolicy): Promise<IndexedFile[]> {
  const out: IndexedFile[] = [];
  for (const f of files) {
    if (f.path === "bitpull.json" || !policy(f.path)) continue;
    const text = await readTextFile(join(root, f.path), f.size);
    if (text === null || scanText(f.path, text).length) continue;
    out.push({ path: f.path, sha256: sha256(await readFile(join(root, f.path))), size: f.size });
  }
  return out;
}
