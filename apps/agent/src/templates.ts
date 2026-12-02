import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { collectFiles } from "./deploy.js";
import { securityCheck } from "./securitycheck.js";
import { siteSlug, SITES_DIR } from "./sitekit.js";
import { ToolError } from "./tools.js";

/**
 * Community templates (owner's decision, 2026-12-02, like Lovable's remix): the person publishes their own
 * project for others to copy, and copies other people's. Publishing sends a compressed copy of the sources,
 * never installed packages, builds, hidden files, .env files or files that hold keys; the security check
 * must find nothing serious. Copying makes a new folder in ~/BitPull Sites.
 */
const MAX_BYTES = 30 * 1024 * 1024;
const SKIP = new Set(["dist", "build", "out", ".bitpull"]);

const tar = (args: string[], cwd: string) =>
  new Promise<void>((ok, ko) => execFile("tar", args, { cwd, timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, _o, e) => (err ? ko(new ToolError(`template_archive_failed: ${String(e || err.message).slice(0, 200)}`)) : ok())));

export interface TemplateClient {
  templateCreate(body: { title: string; description: string; kind: string; liveUrl?: string; bytes: number; files: number }): Promise<{ id: string; upload: string }>;
  templateReady(id: string): Promise<unknown>;
  templateDownload(id: string): Promise<{ title: string; description: string; kind: string; url: string }>;
}

/** What kind of project a folder is, for the gallery. */
async function kindOf(folder: string): Promise<string> {
  const has = (f: string) => stat(join(folder, f)).then(() => true, () => false);
  if (await has("bitpull.json")) return "fullstack";
  if (await has("app.json")) return "mobile";
  if (await has("supabase/migrations")) return "app";
  if (await has("package.json")) return "react";
  if (await has("index.html")) return "static";
  return "other";
}

export async function publishTemplate(client: TemplateClient, folder: string, o: { title: string; description: string; liveUrl?: string }, http: typeof fetch = fetch) {
  const files = (await collectFiles(folder, SKIP)).filter((f) => !f.rel.split("/").some((p) => SKIP.has(p)));
  if (!files.length) throw new ToolError("no_files_to_publish");
  const bytes = files.reduce((n, f) => n + f.size, 0);
  if (bytes > MAX_BYTES) throw new ToolError("template_too_large");
  // Others will run it: nothing serious may be in it.
  const { findings } = await securityCheck(folder, { published: files });
  const serious = findings.filter((f) => f.level === "block");
  if (serious.length) throw new ToolError(`security_check_failed: ${serious.map((f) => `${f.code}${f.file ? ` in ${f.file}` : ""}`).join("; ")}`);
  const dir = await mkdtemp(join(tmpdir(), "bitpull-template-"));
  const archive = join(dir, "template.tgz");
  const list = join(dir, "files.txt");
  await (await import("node:fs/promises")).writeFile(list, files.map((f) => f.rel).join("\n"));
  await tar(["-czf", archive, "-T", list], folder);
  const size = (await stat(archive)).size;
  const t = await client.templateCreate({ title: o.title, description: o.description, kind: await kindOf(folder), liveUrl: o.liveUrl, bytes: size, files: files.length });
  const res = await http(t.upload, { method: "PUT", body: Readable.toWeb(createReadStream(archive)) as never, headers: { "content-length": String(size) }, duplex: "half" } as RequestInit);
  await rm(dir, { recursive: true, force: true });
  if (!res.ok) throw new ToolError(`template_upload_failed: HTTP ${res.status}`);
  await client.templateReady(t.id);
  return { id: t.id, files: files.length, bytes: size };
}

/** Every path inside `root`: an archive that tried to write elsewhere is refused. */
async function insideOnly(root: string) {
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.isSymbolicLink()) throw new ToolError("template_unsafe");
      const p = join(d, e.name);
      if (relative(root, p).startsWith("..")) throw new ToolError("template_unsafe");
      if (e.isDirectory()) await walk(p);
    }
  };
  await walk(root);
}

export async function copyTemplate(client: TemplateClient, id: string, name: string, parent = SITES_DIR(), http: typeof fetch = fetch) {
  const t = await client.templateDownload(id);
  const base = siteSlug(name || t.title);
  await mkdir(parent, { recursive: true });
  let folder = "";
  for (let i = 1; i < 100 && !folder; i++) {
    const c = join(parent, i === 1 ? base : `${base}-${i}`);
    if (!(await stat(c).then(() => true, () => false))) folder = c;
  }
  if (!folder) throw new ToolError("site_folder_taken");
  const dir = await mkdtemp(join(tmpdir(), "bitpull-copy-"));
  const archive = join(dir, "template.tgz");
  const res = await http(t.url);
  if (!res.ok || !res.body) throw new ToolError(`template_download_failed: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(archive));
  if ((await stat(archive)).size > MAX_BYTES) throw new ToolError("template_too_large");
  // Unpacked in a scratch folder first, checked, then moved in place.
  const scratch = join(dir, "x");
  await mkdir(scratch);
  await tar(["-xzf", archive, "--no-same-owner", "-C", scratch], scratch);
  await insideOnly(scratch);
  await (await import("node:fs/promises")).rename(scratch, folder).catch(async () => {
    await (await import("node:fs/promises")).cp(scratch, folder, { recursive: true });
  });
  await rm(dir, { recursive: true, force: true });
  const prompt = `This project is a copy of the community template "${t.title}" (${t.description.slice(0, 300)}). Start it with serve and show it in the preview; read BITPULL.md or the README if there is one. Then ask me what to change to make it mine.`;
  return { folder, prompt, title: t.title };
}
