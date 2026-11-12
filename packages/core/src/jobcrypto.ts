import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { canonicalJson } from "./release.js";

/**
 * End-to-end encryption of job data.
 *
 * The requester encrypts the job with a random job key. Only the node that runs
 * the job receives that key, sealed to the node's X25519 key. Results come back
 * encrypted with the same job key. The coordinator stores and forwards only
 * ciphertext, and compares replica results through an HMAC commitment it cannot
 * compute itself.
 */

export interface BoxKeys {
  /** Base64 DER (spki) X25519 public key. */
  publicKey: string;
  /** Base64 DER (pkcs8) X25519 private key. */
  privateKey: string;
}

const SEAL_INFO = Buffer.from("bitpull-seal-v1");

export function generateBoxKeys(): BoxKeys {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

export const newJobKey = (): Buffer => randomBytes(32);

const pub = (b64: string) => createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
const priv = (b64: string) => createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });

function aesEncrypt(key: Buffer, data: Buffer): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  const ct = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([nonce, ct, c.getAuthTag()]);
}

function aesDecrypt(key: Buffer, blob: Buffer): Buffer {
  if (blob.length < 28) throw new Error("ciphertext too short");
  const d = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(blob.length - 16));
  return Buffer.concat([d.update(blob.subarray(12, blob.length - 16)), d.final()]);
}

/** Seals a job key so that only the holder of `recipientPublicKey` can open it. */
export function sealJobKey(jobKey: Buffer, recipientPublicKey: string): string {
  const eph = generateKeyPairSync("x25519");
  const ephPub = eph.publicKey.export({ type: "spki", format: "der" });
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: pub(recipientPublicKey) });
  const wrap = Buffer.from(hkdfSync("sha256", shared, ephPub, SEAL_INFO, 32));
  return JSON.stringify({ e: ephPub.toString("base64"), c: aesEncrypt(wrap, jobKey).toString("base64") });
}

export function openJobKey(sealed: string, keys: BoxKeys): Buffer {
  const { e, c } = JSON.parse(sealed) as { e: string; c: string };
  const ephPub = Buffer.from(e, "base64");
  const shared = diffieHellman({ privateKey: priv(keys.privateKey), publicKey: pub(e) });
  const wrap = Buffer.from(hkdfSync("sha256", shared, ephPub, SEAL_INFO, 32));
  return aesDecrypt(wrap, Buffer.from(c, "base64"));
}

export function encryptJson(jobKey: Buffer, value: unknown): string {
  return aesEncrypt(jobKey, Buffer.from(JSON.stringify(value))).toString("base64");
}

export function decryptJson<T = unknown>(jobKey: Buffer, blob: string): T {
  return JSON.parse(aesDecrypt(jobKey, Buffer.from(blob, "base64")).toString("utf8")) as T;
}

/** Same result + same job key = same commitment; without the key it cannot be forged. */
export function resultCommitment(jobKey: Buffer, result: unknown): string {
  return createHmac("sha256", jobKey).update(canonicalJson(result)).digest("hex");
}

/**
 * One part of a large job file. The part's place ("<file id>/<n>") is bound to it, so parts cannot be
 * swapped, reordered or moved to another file without the decryption failing.
 */
export function encryptPart(jobKey: Buffer, data: Buffer, place: string): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", jobKey, nonce);
  c.setAAD(Buffer.from(place));
  const ct = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([nonce, ct, c.getAuthTag()]);
}

export function decryptPart(jobKey: Buffer, blob: Buffer, place: string): Buffer {
  if (blob.length < 28) throw new Error("ciphertext too short");
  const d = createDecipheriv("aes-256-gcm", jobKey, blob.subarray(0, 12));
  d.setAAD(Buffer.from(place));
  d.setAuthTag(blob.subarray(blob.length - 16));
  return Buffer.concat([d.update(blob.subarray(12, blob.length - 16)), d.final()]);
}
