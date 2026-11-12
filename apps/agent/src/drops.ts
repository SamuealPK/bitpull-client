import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { basename } from "node:path";

/**
 * What the person dropped on the app's window. The desktop app gets the real paths from the system and
 * tells them here; the page then refers to a drop only by its id, so it can read or authorise exactly
 * what was dropped and nothing else, and only for a few minutes.
 */
export const DROP_TTL_MS = 10 * 60_000;
/** A dropped file goes into the chat like an attached one: the same limit. */
export const MAX_DROP_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ITEMS = 50;

export interface DropItem {
  i: number;
  name: string;
  path: string;
  kind: "folder" | "file" | "other";
  size: number;
}

export class Drops {
  private drops = new Map<string, { at: number; items: DropItem[] }>();

  constructor(private now: () => number = Date.now) {}

  private prune() {
    for (const [id, d] of this.drops) if (this.now() - d.at > DROP_TTL_MS) this.drops.delete(id);
  }

  async add(paths: string[]): Promise<{ id: string; items: DropItem[] }> {
    this.prune();
    const items: DropItem[] = [];
    for (const p of paths.slice(0, MAX_ITEMS)) {
      if (typeof p !== "string" || !p) continue;
      try {
        const real = await realpath(p);
        const s = await stat(real);
        items.push({ i: items.length, name: basename(real) || real, path: real, kind: s.isDirectory() ? "folder" : s.isFile() ? "file" : "other", size: s.isFile() ? s.size : 0 });
      } catch {
        /* gone already, or not readable: left out */
      }
    }
    const id = randomBytes(12).toString("base64url");
    this.drops.set(id, { at: this.now(), items });
    return { id, items };
  }

  get(id: string, i: number): DropItem | null {
    this.prune();
    return this.drops.get(id)?.items.find((x) => x.i === i) ?? null;
  }
}
