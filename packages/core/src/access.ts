import picomatch from "picomatch";
import { MANIFEST_FILE, type Manifest } from "./manifest.js";

/**
 * Paths that are never served, whatever the manifest says.
 * Protects credentials and tooling folders from accidental publication.
 */
export const HARD_DENY = [
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/*.p12",
  "**/*.pfx",
  "**/*.keystore",
  "**/id_rsa*",
  "**/id_dsa*",
  "**/id_ecdsa*",
  "**/id_ed25519*",
  "**/.npmrc",
  "**/.pypirc",
  "**/.netrc",
  "**/.git/**",
  "**/.ssh/**",
  "**/.aws/**",
  "**/.gnupg/**",
  "**/node_modules/**",
];

/**
 * Turns a requested path into a clean repo-relative POSIX path,
 * or null when it tries to escape the repo.
 */
export function normalizeRepoPath(input: string): string | null {
  if (!input || input.includes("\0")) return null;
  const p = input.replace(/\\/g, "/");
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return null;
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  return parts.length ? parts.join("/") : null;
}

export type AccessPolicy = (path: string) => boolean;

/** Builds the check deciding which files of a repo other users may read. */
export function createAccessPolicy(manifest: Pick<Manifest, "allow" | "deny">): AccessPolicy {
  const allow = picomatch(manifest.allow, { dot: true });
  const deny = picomatch([...HARD_DENY, ...manifest.deny], { dot: true });
  return (path) => {
    const p = normalizeRepoPath(path);
    if (!p) return false;
    if (p === MANIFEST_FILE) return true;
    return allow(p) && !deny(p);
  };
}
