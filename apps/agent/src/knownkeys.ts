/**
 * Keys remembered the first time they are seen (2026-12-07), so a key handed out by BitPull's server cannot be
 * swapped later without this computer noticing: the key a repo is signed with, and each computer's key for sealing
 * job keys. Like SSH's known_hosts: the first sight is trusted, a change afterwards is refused and said plainly.
 *
 * ~/.bitpull/known-keys.json. Public keys only: nothing secret is kept here.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";

type Kind = "repo" | "node";
type Known = Record<Kind, Record<string, string>>;

const file = (home: string) => join(home, "known-keys.json");

async function load(home: string): Promise<Known> {
  try {
    const k = JSON.parse(await readFile(file(home), "utf8")) as Partial<Known>;
    return { repo: k.repo ?? {}, node: k.node ?? {} };
  } catch {
    return { repo: {}, node: {} };
  }
}

/** A short fingerprint of a public key, to read aloud or compare on two screens: 4 groups of 4. */
export function fingerprint(key: string): string {
  const h = createHash("sha256").update(key).digest("hex").slice(0, 16).toUpperCase();
  return h.match(/.{4}/g)!.join("-");
}

/** "new" (remembered now), "same", or "changed" (a different key than the one remembered: not used). */
export async function checkKey(kind: Kind, id: string, key: string, home = bitpullHome()): Promise<"new" | "same" | "changed"> {
  const known = await load(home);
  const was = known[kind][id];
  if (was === key) return "same";
  if (was) return "changed";
  known[kind][id] = key;
  // Bounded: the oldest entries go first when there are very many.
  const entries = Object.entries(known[kind]);
  if (entries.length > 5000) known[kind] = Object.fromEntries(entries.slice(-5000));
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(file(home), JSON.stringify(known), { mode: 0o600 });
  return "new";
}

/** The person accepts a new key (the author moved to another computer): the next one seen is remembered. */
export async function forgetKey(kind: Kind, id: string, home = bitpullHome()): Promise<boolean> {
  const known = await load(home);
  if (!known[kind][id]) return false;
  delete known[kind][id];
  await writeFile(file(home), JSON.stringify(known), { mode: 0o600 });
  return true;
}
