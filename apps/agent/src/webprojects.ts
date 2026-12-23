import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { SITES_DIR, siteSlug } from "./sitekit.js";
import { ToolError } from "./tools.js";
import { fileHash, type WebLink } from "./websync.js";

/**
 * Projects made with "Crea con BitPull" in a browser or on a phone (owner's decision, 2026-12-02): the same
 * account on this computer finds them, and brings one here as a folder, with its files and its chat, to go on
 * with all of BitPull (agents, terminal, previews, publishing).
 */
export interface WebProjectsClient {
  /** Personal projects, or (with a workspace's id) the projects of a shared workspace the person is in. */
  webProjects(workspace?: string | null): Promise<{ projects: { id: string; name: string; kind: "site" | "app"; site: string | null; updatedAt: string; bytes: number; workspace?: string | null }[]; role?: string }>;
  webProject(id: string): Promise<{ id: string; name: string; kind: "site" | "app"; site: string | null; siteUrl: string | null; workspace?: string | null; chat: { role: string; text: string; steps?: string[] }[]; files: { path: string; data: string; binary: boolean }[] }>;
  /** Where the project stands (two-way sync, websync.ts): its revision. */
  webSyncState?(id: string): Promise<{ rev: number }>;
}

/** A file's place inside the folder, or null for anything that would leave it. */
export function placeIn(folder: string, path: string): string | null {
  const clean = String(path).replace(/\\/g, "/").replace(/^\.?\/+/, "");
  if (!clean || clean.split("/").some((p) => !p || p === "." || p === ".." || /[\0<>:"|?*]/.test(p))) return null;
  const abs = resolve(folder, clean);
  return abs.startsWith(resolve(folder) + sep) ? abs : null;
}

/** The chat as a page to read (in .bitpull/, so it is never published). */
export function chatMarkdown(name: string, chat: { role: string; text: string; steps?: string[] }[]): string {
  return [`# ${name}`, "", "The conversation from Crea con BitPull (browser or phone).", "", ...chat.flatMap((m) => [`## ${m.role === "user" ? "You" : "BitPull"}`, "", m.text, ...(m.steps?.length ? ["", `Files: ${m.steps.join(", ")}`] : []), ""])].join("\n");
}

export async function downloadWebProject(client: WebProjectsClient, id: string, parent = SITES_DIR(), exact?: string) {
  // The revision before reading the files: a change made meanwhile only makes the first sync compare them again.
  const rev = client.webSyncState ? ((await client.webSyncState(id).catch(() => null))?.rev ?? -1) : -1;
  const p = await client.webProject(id);
  const base = siteSlug(p.name);
  await mkdir(parent, { recursive: true });
  let folder = exact ?? "";
  for (let i = 1; i < 100 && !folder; i++) {
    const c = join(parent, i === 1 ? base : `${base}-${i}`);
    if (!(await stat(c).then(() => true, () => false))) folder = c;
  }
  if (!folder) throw new ToolError("site_folder_taken");
  await mkdir(folder, { recursive: true });
  let written = 0;
  for (const f of p.files) {
    const abs = placeIn(folder, f.path);
    if (!abs) continue;
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, f.binary ? Buffer.from(f.data, "base64") : f.data);
    written++;
  }
  await mkdir(join(folder, ".bitpull"), { recursive: true });
  // The link with the browser (websync.ts): the files as they are now, and "Sync with the browser" on.
  const files = Object.fromEntries(p.files.filter((f) => placeIn(folder, f.path)).map((f) => [f.path, fileHash(f.data, f.binary)]));
  const link: WebLink = { id: p.id, name: p.name, kind: p.kind, site: p.site, siteUrl: p.siteUrl, workspace: p.workspace ?? null, rev, files, sync: true, syncedAt: new Date().toISOString(), conflict: null };
  await writeFile(join(folder, ".bitpull", "web-project.json"), JSON.stringify(link, null, 2));
  await writeFile(join(folder, ".bitpull", "web-chat.md"), chatMarkdown(p.name, p.chat ?? []));
  const prompt = `This project ("${p.name}") was made with Crea con BitPull in a browser; its conversation is in .bitpull/web-chat.md.${p.kind === "app" ? " It is an app with a BitPull backend: server/index.js (Cloudflare Worker), db/migrations/, plain pages at the root." : " It is a site of plain HTML, CSS and JavaScript."} Show it in the preview, then ask me what to do next.`;
  return { folder, files: written, prompt, name: p.name, siteUrl: p.siteUrl, sync: true };
}
