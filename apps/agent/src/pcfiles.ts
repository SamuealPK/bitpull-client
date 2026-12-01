import { existsSync } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { ToolError, type AgentContext } from "./tools.js";

/** Most entries one folder shows, and the largest file a page may take (to attach it to the chat). */
const MAX_ENTRIES = 3000;
export const MAX_READ = 25 * 1024 * 1024;
const PIECE = 768 * 1024;

/**
 * The computer's files, for the person's own page: on a phone "Choose a file" shows these, not the phone's
 * (owner's request, 2026-11-28: "work from the phone as from the computer").
 *
 * Where: the whole computer, as when one picks a file sitting at it (owner's decision, 2026-11-29: "all the
 * files one can choose on the computer"). The page is the person's own (the local page, or a phone joined by
 * the code shown on the computer). Never for an AI (NOT_FOR_AI in actions.ts).
 */
export class PcFiles {
  constructor(private ctx: Pick<AgentContext, "config">) {}

  scope(): "computer" | "folders" {
    return "computer";
  }

  /** Where one can start: the home folder (and the drives on Windows), or the authorised folders. */
  roots(): string[] {
    if (this.scope() === "folders") return [...this.ctx.config.folders];
    const out = [homedir()];
    if (platform() === "win32") {
      for (const l of "CDEFGHIJKLMNOPQRSTUVWXYZ") if (existsSync(`${l}:\\`)) out.push(`${l}:\\`);
    } else out.push("/");
    return out;
  }

  /** A path the page may read: absolute, real (links followed) and, with the folders scope, inside them. */
  async allowed(p: string): Promise<string> {
    if (!isAbsolute(p)) throw new ToolError("pcfiles_not_found");
    const real = await realpath(resolve(p)).catch(() => {
      throw new ToolError("pcfiles_not_found");
    });
    if (this.scope() === "computer") return real;
    for (const f of this.ctx.config.folders) {
      const root = await realpath(f).catch(() => null);
      if (root && (real === root || real.startsWith(root.endsWith(sep) ? root : root + sep))) return real;
    }
    throw new ToolError("pcfiles_not_allowed");
  }

  async list(body: unknown) {
    const b = z.object({ dir: z.string().max(4096).optional(), hidden: z.boolean().optional() }).parse(body ?? {});
    const roots = this.roots();
    const base = { scope: this.scope(), platform: platform(), sep, roots };
    // No folder yet: the places to start from.
    if (!b.dir) {
      if (this.scope() === "folders") return { ...base, dir: "", parent: null, entries: roots.map((r) => ({ name: basename(r) || r, path: r, dir: true })) };
      b.dir = homedir();
    }
    const dir = await this.allowed(b.dir);
    const info = await stat(dir);
    if (!info.isDirectory()) throw new ToolError("pcfiles_not_a_folder");
    const items = await readdir(dir, { withFileTypes: true }).catch(() => {
      throw new ToolError("pcfiles_cannot_read");
    });
    const entries: { name: string; path: string; dir: boolean; size?: number; mtime?: number }[] = [];
    for (const e of items) {
      if (!b.hidden && e.name.startsWith(".")) continue;
      const path = join(dir, e.name);
      let isDir = e.isDirectory();
      let size: number | undefined;
      let mtime: number | undefined;
      if (e.isSymbolicLink() || e.isFile()) {
        const s = await stat(path).catch(() => null);
        if (!s) continue;
        isDir = s.isDirectory();
        if (!isDir) size = s.size;
        mtime = s.mtimeMs;
      }
      if (!isDir && !e.isFile() && !e.isSymbolicLink()) continue;
      entries.push({ name: e.name, path, dir: isDir, ...(size !== undefined ? { size } : {}), ...(mtime ? { mtime: Math.round(mtime) } : {}) });
    }
    entries.sort((x, y) => (x.dir === y.dir ? x.name.localeCompare(y.name, undefined, { sensitivity: "base", numeric: true }) : x.dir ? -1 : 1));
    // Up: never above where this page may go.
    const up = dirname(dir);
    let parent: string | null = up !== dir ? up : null;
    if (parent && this.scope() === "folders") parent = await this.allowed(parent).then((p) => p, () => "");
    return { ...base, dir, parent, entries: entries.slice(0, MAX_ENTRIES), more: entries.length > MAX_ENTRIES };
  }

  /**
   * A file's bytes, for the page to attach it to the chat as if picked on this computer: in pieces of 768 KB,
   * since the phone's link carries 2 MB a message at most (as /api/terminal/file, the other way).
   */
  async read(body: unknown) {
    const b = z.object({ path: z.string().min(1).max(4096), offset: z.number().int().min(0).optional() }).parse(body ?? {});
    const path = await this.allowed(b.path);
    const s = await stat(path);
    if (!s.isFile()) throw new ToolError("pcfiles_not_a_file");
    if (s.size > MAX_READ) throw new ToolError("pcfiles_too_big");
    const at = Math.min(b.offset ?? 0, s.size);
    const fh = await open(path, "r");
    try {
      const buf = Buffer.alloc(Math.min(PIECE, s.size - at));
      const { bytesRead } = await fh.read(buf, 0, buf.length, at);
      const next = at + bytesRead;
      return { name: basename(path), size: s.size, data: buf.subarray(0, bytesRead).toString("base64"), ...(next < s.size ? { next } : {}) };
    } finally {
      await fh.close();
    }
  }
}
