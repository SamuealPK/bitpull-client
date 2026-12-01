import { execFile } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { siteSlug } from "./sitekit.js";
import { ToolError } from "./tools.js";

const run = promisify(execFile);

/** Where new projects go unless the person says otherwise. */
export const PROJECTS_DIR = () => join(homedir(), "BitPull Projects");

/** "~/x" and relative paths become absolute, from the home folder. */
export function expandHome(path: string): string {
  const p = path.trim();
  if (!p) return PROJECTS_DIR();
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return isAbsolute(p) ? resolve(p) : join(homedir(), p);
}

const GITIGNORE = "node_modules/\ndist/\nbuild/\n.env\n.env.local\n.DS_Store\n";

/**
 * A new, empty project the person asked for (owner's request, 2026-11-28): a folder that did not exist,
 * with a short README and, if wanted, a git repository. A name in use gets a number; a folder that already
 * has files is never written into.
 */
export async function createProject(o: { name: string; parent?: string; git?: boolean }): Promise<{ folder: string; git: boolean; gitProblem?: string }> {
  const name = o.name.trim().slice(0, 80);
  if (!name) throw new ToolError("project_name_missing");
  const parent = expandHome(o.parent ?? "");
  await mkdir(parent, { recursive: true });
  const base = siteSlug(name);
  let folder = "";
  for (let i = 1; i < 100; i++) {
    const candidate = join(parent, i === 1 ? base : `${base}-${i}`);
    const entries = await readdir(candidate).catch(() => null);
    if (entries === null || entries.length === 0) {
      folder = candidate;
      break;
    }
  }
  if (!folder) throw new ToolError("project_folder_taken");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "README.md"), `# ${name}\n`, { flag: "wx" });
  if (!o.git) return { folder, git: false };
  await writeFile(join(folder, ".gitignore"), GITIGNORE, { flag: "wx" });
  try {
    await run("git", ["init", "-b", "main"], { cwd: folder, timeout: 20_000 });
    return { folder, git: true };
  } catch (err) {
    // No git on this computer, or an old one: the folder is there anyway, and the person is told.
    const msg = (err as NodeJS.ErrnoException).code === "ENOENT" ? "git_missing" : String((err as Error).message).slice(0, 200);
    if (msg !== "git_missing") {
      try {
        await run("git", ["init"], { cwd: folder, timeout: 20_000 });
        return { folder, git: true };
      } catch {
        /* reported below */
      }
    }
    return { folder, git: false, gitProblem: msg };
  }
}
