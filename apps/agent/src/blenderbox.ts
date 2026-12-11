import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { findBlender } from "./blenderlocal.js";
import { RENDER_IMAGE } from "./render.js";
import { ensureImage, sandboxArgs, selectSandbox } from "./sandbox.js";

/**
 * `bitpull blender …` (gap analysis, 2026-12-11): Blender for a video's folder. When the video uses resources made by
 * other people (shared on BitPull: their Python code runs while the scene is built), Blender runs inside BitPull's
 * Blender image in the sandbox: no network, no access outside the video's folder, no root. With only the person's own
 * resources it is the Blender of this computer, as before. Renders are unchanged (they already run in containers on
 * the network, or with the person's Blender at home).
 */
export async function foreignAssets(folder: string): Promise<string[]> {
  const dir = join(folder, "assets");
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of await readdir(dir)) {
    const meta = await readFile(join(dir, name, ".bitpull-asset.json"), "utf8").then((t) => JSON.parse(t) as { from?: string }, () => null);
    if (meta?.from === "bitpull") out.push(name);
  }
  return out;
}

/** Paths inside the folder become /work paths; any other absolute path is refused (the container cannot see it). */
export function containerArgs(folder: string, args: string[]): string[] {
  return args.map((a) => {
    if (!isAbsolute(a)) return a;
    const rel = relative(folder, a);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${a} is outside the video's folder: the sandboxed Blender only sees the folder.`);
    return `/work/${rel.split("\\").join("/")}`;
  });
}

const run = (cmd: string, args: string[], cwd: string) =>
  new Promise<number>((done) => {
    const p = spawn(cmd, args, { cwd, stdio: "inherit", windowsHide: true });
    p.on("close", (code) => done(code ?? 1));
    p.on("error", (e) => {
      console.error(e.message);
      done(1);
    });
  });

export async function runBlender(args: string[], o: { folder?: string; sandbox?: boolean } = {}): Promise<number> {
  const folder = resolve(o.folder ?? process.cwd());
  const foreign = await foreignAssets(folder);
  if (!foreign.length && !o.sandbox) {
    const blender = await findBlender();
    if (!blender) {
      console.error("Blender is not on this computer: install it from the app (Set up this computer), or use --sandbox.");
      return 1;
    }
    return run(blender, args, folder);
  }
  if (foreign.length) console.error(`Resources by other people in this video (${foreign.join(", ")}): Blender runs in BitPull's sandbox, without network.`);
  const { sandbox } = await selectSandbox();
  if (!sandbox) {
    console.error("This needs Docker (or Podman) running: the code of resources made by others only runs in the sandbox. Start it and try again.");
    return 1;
  }
  const image = await ensureImage(sandbox, RENDER_IMAGE, 30 * 60_000);
  if (!image.ok) {
    console.error(`Could not get BitPull's Blender image: ${image.error}`);
    return 1;
  }
  const spec = { image: image.ref, command: ["blender", ...containerArgs(folder, args)], cpus: Math.max(1, Math.floor(cpus().length / 2)), memoryMb: Math.max(2048, Math.floor((totalmem() / 1048576) * 0.5)), gpu: "none" };
  const docker = sandboxArgs(sandbox, `bitpull-blender-${Date.now()}`, folder, spec);
  // Blender writes its settings under HOME; on Linux the folder belongs to the person, so the container uses their ids.
  const at = docker.indexOf(spec.image);
  docker.splice(docker[at - 1] === "--" ? at - 1 : at, 0, "-e", "HOME=/tmp");
  if (process.platform === "linux" && typeof process.getuid === "function") {
    const u = docker.indexOf("65534:65534");
    if (u > 0) docker[u] = `${process.getuid()}:${process.getgid!()}`;
  }
  return run(sandbox.cli, docker, folder);
}
