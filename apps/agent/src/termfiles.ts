import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ToolError } from "./tools.js";

/**
 * Files the person picks for their own terminal (from a phone, which cannot drag one onto the computer).
 * They are saved in one folder of the app on this computer and their path is typed into the shell, so the
 * program running there (an AI assistant, an editor) can open them. They come in pieces, because a phone's
 * messages pass through the relay, which takes a little under 2 MB at a time.
 */
export const MAX_TERMINAL_FILE_BYTES = 50 * 1024 * 1024;
/** A piece, before base64: well under the relay's message size. */
export const TERMINAL_FILE_PIECE = 768 * 1024;
/** Picked files are for the moment: after a few days they are removed. */
export const TERMINAL_FILE_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const UPLOAD_TTL_MS = 10 * 60 * 1000;

/** A name that is safe as a file name everywhere and still recognisable. */
export function safeFileName(name: string): string {
  const base = String(name).split(/[\\/]/).pop() ?? "";
  const clean = base
    .normalize("NFC")
    .replace(/[\x00-\x1f<>:"|?*\\/]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(-120);
  return clean || "file";
}

export class TerminalFiles {
  private uploads = new Map<string, { path: string; size: number; at: number }>();

  constructor(
    private dir: string,
    private now: () => number = Date.now,
  ) {}

  /** One piece of a file. The first one (no `upload`) starts it; `done` gives back its path. */
  async piece(b: { upload?: unknown; name?: unknown; data?: unknown; done?: unknown }): Promise<{ upload: string } | { path: string; size: number }> {
    const data = Buffer.from(typeof b.data === "string" ? b.data : "", "base64");
    if (data.length > TERMINAL_FILE_PIECE + 1024) throw new ToolError("file_piece_too_large");
    for (const [id, u] of this.uploads) if (this.now() - u.at > UPLOAD_TTL_MS) this.uploads.delete(id);
    let id = typeof b.upload === "string" ? b.upload : "";
    let u = id ? this.uploads.get(id) : undefined;
    if (id && !u) throw new ToolError("file_upload_not_found");
    if (!u) {
      await mkdir(this.dir, { recursive: true });
      await this.prune();
      const stamp = new Date(this.now()).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
      id = randomBytes(9).toString("base64url");
      u = { path: join(this.dir, `${stamp}-${id.slice(0, 4)}-${safeFileName(String(b.name ?? ""))}`), size: 0, at: this.now() };
      await writeFile(u.path, "", { flag: "wx", mode: 0o600 });
      this.uploads.set(id, u);
    }
    if (u.size + data.length > MAX_TERMINAL_FILE_BYTES) {
      this.uploads.delete(id);
      await rm(u.path, { force: true });
      throw new ToolError("file_too_large");
    }
    if (data.length) await appendFile(u.path, data);
    u.size += data.length;
    u.at = this.now();
    if (b.done !== true) return { upload: id };
    this.uploads.delete(id);
    return { path: u.path, size: u.size };
  }

  /** Removes picked files older than a few days. */
  async prune(): Promise<void> {
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(this.dir, n);
      try {
        if (this.now() - (await stat(p)).mtimeMs > TERMINAL_FILE_KEEP_MS) await rm(p, { force: true });
      } catch {
        /* gone already */
      }
    }
  }
}
