import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { AccessPolicy } from "./access.js";
import { scanFileName, scanText, type SecretFinding } from "./secrets.js";

export interface RepoFile {
  /** Repo-relative POSIX path. */
  path: string;
  size: number;
}

const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", "target",
  "__pycache__", ".venv", "venv", ".idea", ".vscode", ".cache", "coverage",
]);

export const MAX_FILES = 20_000;
export const MAX_TEXT_BYTES = 1_000_000;

/** Lists the files of a folder, skipping build output and tooling folders. */
export async function listFiles(root: string): Promise<RepoFile[]> {
  const out: RepoFile[] = [];
  async function walk(dir: string, rel: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(join(dir, e.name), relPath);
      } else if (e.isFile()) {
        const s = await stat(join(dir, e.name));
        out.push({ path: relPath, size: s.size });
      }
    }
  }
  await walk(root, "");
  return out;
}

/** True when the start of the file contains a NUL byte. */
export async function isBinary(absPath: string): Promise<boolean> {
  const fh = await open(absPath, "r");
  try {
    const buf = Buffer.alloc(8000);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } finally {
    await fh.close();
  }
}

/** Reads a file as text, or null when it is binary or too large to scan. */
export async function readTextFile(absPath: string, size: number): Promise<string | null> {
  if (size > MAX_TEXT_BYTES || (await isBinary(absPath))) return null;
  return readFile(absPath, "utf8");
}

/**
 * Scans every file that would be published (those the policy allows)
 * and returns the credentials found. Any finding blocks publication.
 */
export async function scanForSecrets(
  root: string,
  files: RepoFile[],
  policy: AccessPolicy,
): Promise<SecretFinding[]> {
  const findings: SecretFinding[] = [];
  for (const f of files) {
    if (!policy(f.path)) continue;
    const byName = scanFileName(f.path);
    if (byName) {
      findings.push(byName);
      continue;
    }
    const text = await readTextFile(join(root, f.path), f.size);
    if (text !== null) findings.push(...scanText(f.path, text));
  }
  return findings;
}
