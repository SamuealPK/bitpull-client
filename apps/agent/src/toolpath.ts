import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import { arch, homedir, platform } from "node:os";
import { delimiter, join } from "node:path";
import { bitpullHome } from "./config.js";
import { downloadVerified } from "./group.js";
import { extendPath, windowsRegistryPath } from "./setup.js";

/**
 * Programs the person installed (node, npm, pnpm, python…) must be found whichever way BitPull started.
 *
 * - macOS: an app opened from the Dock or the Finder gets launchd's PATH (/usr/bin:/bin:/usr/sbin:/sbin),
 *   without what .zshrc or .bash_profile add (Homebrew, nvm, Volta, fnm, asdf…).
 * - Linux: an app opened from the menu or by autostart does not read .bashrc either.
 * - Windows: an app keeps the PATH of when it started, so a program installed afterwards is not found.
 *
 * So the PATH is asked once to the person's login shell (or to the registry on Windows), and the usual
 * install folders are added. When Node is still missing or too old for the project, BitPull installs
 * its own copy in ~/.bitpull/runtimes, verified, without administrator rights.
 */

/** Asks the person's shell for its PATH, as a terminal would have it. Null if it does not answer in time. */
export function loginShellPath(shell = process.env.SHELL || (platform() === "darwin" ? "/bin/zsh" : "/bin/bash"), timeoutMs = 5000): Promise<string[] | null> {
  if (platform() === "win32") return Promise.resolve(null);
  const mark = "__BITPULL_PATH__";
  // The markers drop whatever the profile prints (banners, nvm messages). fish joins $PATH with ":" too.
  const script = `printf '%s%s%s' '${mark}' "$PATH" '${mark}'`;
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", script],
      // Without a terminal, some profiles stop at prompts: no input, and a plain terminal type.
      { timeout: timeoutMs, env: { ...process.env, TERM: "dumb", DISABLE_AUTO_UPDATE: "true", ZSH_DISABLE_COMPFIX: "true" }, maxBuffer: 1_000_000, windowsHide: true },
      (_err, stdout) => {
        const m = new RegExp(`${mark}(.*?)${mark}`, "s").exec(String(stdout ?? ""));
        resolve(m?.[1] ? m[1].split(":").filter(Boolean) : null);
      },
    ).stdin?.end();
  });
}

const newestFirst = (names: string[]) =>
  names.sort((a, b) => {
    const va = a.replace(/^[^\d]*/, "").split(".").map(Number);
    const vb = b.replace(/^[^\d]*/, "").split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((vb[i] ?? 0) !== (va[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
    return 0;
  });

const list = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** Where Node and the other developer tools usually are, when they are there. */
export function toolDirs(home = homedir(), os = platform()): string[] {
  const out: string[] = [];
  if (os === "win32") {
    const pf = process.env.ProgramFiles ?? "C:\\Program Files";
    const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
    const local = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    out.push(join(pf, "nodejs"), join(appData, "npm"), join(local, "Volta", "bin"), join(local, "pnpm"), join(home, ".bun", "bin"), join(local, "fnm_multishells"));
    if (process.env.NVM_SYMLINK) out.push(process.env.NVM_SYMLINK);
    if (process.env.VOLTA_HOME) out.push(join(process.env.VOLTA_HOME, "bin"));
  } else {
    out.push("/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin", "/home/linuxbrew/.linuxbrew/bin");
    // node@20, node@22… from Homebrew are not linked into its bin folder: the newest first.
    for (const prefix of ["/opt/homebrew/opt", "/usr/local/opt"]) for (const n of newestFirst(list(prefix).filter((x) => /^node(@\d+)?$/.test(x)))) out.push(join(prefix, n, "bin"));
    out.push(join(home, ".volta", "bin"), join(home, ".local", "bin"), join(home, ".bun", "bin"), join(home, ".deno", "bin"), join(home, ".cargo", "bin"));
    out.push(join(home, ".asdf", "shims"), join(home, ".local", "share", "mise", "shims"), join(home, ".local", "share", "pnpm"), join(home, "Library", "pnpm"));
    out.push(join(home, ".fnm", "aliases", "default", "bin"), join(home, ".local", "share", "fnm", "aliases", "default", "bin"));
    const nvm = process.env.NVM_DIR ?? join(home, ".nvm");
    const dflt = (() => {
      try {
        return readFileSync(join(nvm, "alias", "default"), "utf8").trim().replace(/^v/, "");
      } catch {
        return "";
      }
    })();
    const versions = newestFirst(list(join(nvm, "versions", "node")));
    const chosen = versions.find((v) => dflt && v.replace(/^v/, "").startsWith(dflt)) ?? versions[0];
    if (chosen) out.push(join(nvm, "versions", "node", chosen, "bin"));
    out.push(join(home, ".npm-global", "bin"), "/snap/bin");
  }
  return out.filter((d) => existsSync(d));
}

let ready: Promise<void> | null = null;

/** Done once per run: the PATH of the person's shell or registry, then the usual folders, then ours. */
export function ensureUserPath(): Promise<void> {
  ready ??= (async () => {
    const fromShell = platform() === "win32" ? await windowsRegistryPath().catch(() => []) : ((await loginShellPath().catch(() => null)) ?? []);
    // The shell's order first (a terminal finds the same node), then what the app had, then the usual folders.
    const current = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
    process.env.PATH = [...new Set([...fromShell, ...current])].join(delimiter);
    extendPath(toolDirs());
    const own = portableBin();
    if (existsSync(own)) extendPath([own]);
  })();
  return ready;
}

/** Only for tests. */
export function resetUserPath() {
  ready = null;
}

// ---- Node.js ------------------------------------------------------------------------------------------

/** The Node.js BitPull installs when the computer has none, or one too old: an LTS, checked file by file. */
export const PORTABLE_NODE = {
  version: "24.22.3",
  sha256: {
    "darwin-arm64": "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd",
    "darwin-x64": "977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7",
    "linux-arm64": "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8",
    "linux-x64": "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2",
    // Linux with musl (Alpine): Node.js's own unofficial builds.
    "linux-arm64-musl": "248c96a84f6c8338646b9fd73bf125124678f8fb08db5f23023f462055e0eedc",
    "linux-x64-musl": "2db4f8a40abe5f5b5d119964223fedc9c4c7c5e7c632901ae860af522c7844b2",
    "win-arm64": "b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14",
    "win-x64": "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f",
  } as Record<string, string>,
};

/** Linux with musl instead of glibc (Alpine): Node.js reports no glibc version there. */
export function isMusl(): boolean {
  if (platform() !== "linux") return false;
  try {
    const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
    return !header?.glibcVersionRuntime;
  } catch {
    return existsSync("/lib/ld-musl-x86_64.so.1") || existsSync("/lib/ld-musl-aarch64.so.1");
  }
}

export const nodeTarget = (os = platform(), cpu = arch(), musl = isMusl()) => {
  const o = os === "win32" ? "win" : os === "darwin" ? "darwin" : os === "linux" ? "linux" : null;
  const a = cpu === "arm64" ? "arm64" : cpu === "x64" ? "x64" : null;
  return o && a ? `${o}-${a}${o === "linux" && musl ? "-musl" : ""}` : null;
};

const portableDir = () => join(bitpullHome(), "runtimes", `node-v${PORTABLE_NODE.version}`);
/** The folder with node and npm in BitPull's own copy. */
export const portableBin = () => (platform() === "win32" ? portableDir() : join(portableDir(), "bin"));

/** First word of a command that needs Node.js to run. */
const NODE_TOOL = /^\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*(npm|npx|node|pnpm|pnpx|yarn|corepack|vite|next|astro|nuxt|remix|serve|http-server)(?:\.cmd)?\b/;

export function needsNode(command: string): boolean {
  return NODE_TOOL.test(command);
}

/** The lowest Node.js version the project asks for in package.json (engines.node), or the one Vite 7 needs. */
export function requiredNode(cwd: string): [number, number] {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { engines?: { node?: string } };
    const m = /(\d+)(?:\.(\d+))?/.exec(pkg.engines?.node ?? "");
    if (m) return [Number(m[1]), Number(m[2] ?? 0)];
  } catch {
    /* no package.json: the default below */
  }
  return [20, 19];
}

/** The version of the first "node" on the PATH, or null when there is none. */
export function nodeOnPath(): Promise<[number, number] | null> {
  return new Promise((resolve) => {
    execFile(platform() === "win32" ? "node.exe" : "node", ["--version"], { timeout: 10_000, windowsHide: true, env: process.env }, (err, out) => {
      const m = /v(\d+)\.(\d+)/.exec(String(out ?? ""));
      resolve(err || !m ? null : [Number(m[1]), Number(m[2])]);
    });
  });
}

/** Whether npm (or the tool named) can be started from the PATH. */
export function toolOnPath(tool: string): boolean {
  const names = platform() === "win32" ? [`${tool}.cmd`, `${tool}.exe`, tool] : [tool];
  return (process.env.PATH ?? "").split(delimiter).some((d) => d && names.some((n) => existsSync(join(d, n))));
}

const run = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const c = spawn(cmd, args, { stdio: "ignore", windowsHide: true });
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed (${code})`))));
  });

let installing: Promise<string> | null = null;

/** BitPull's own Node.js, downloaded from nodejs.org once and checked against its fingerprint. */
export function installPortableNode(onProgress: (percent: number) => void = () => {}): Promise<string> {
  installing ??= (async () => {
    const bin = portableBin();
    if (existsSync(join(bin, platform() === "win32" ? "node.exe" : "node"))) return bin;
    const target = nodeTarget();
    const sha = target && PORTABLE_NODE.sha256[target];
    if (!target || !sha) throw new Error("node_unsupported_system");
    const name = `node-v${PORTABLE_NODE.version}-${target}`;
    const file = `${name}.${platform() === "win32" ? "zip" : "tar.gz"}`;
    const root = join(bitpullHome(), "runtimes");
    const tmp = join(root, `${name}.partial`);
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const archive = join(tmp, file);
    const site = target.endsWith("-musl") ? "https://unofficial-builds.nodejs.org/download/release" : "https://nodejs.org/dist";
    await downloadVerified(`${site}/v${PORTABLE_NODE.version}/${file}`, archive, sha, onProgress);
    // bsdtar (macOS, Windows 10+) and GNU tar unpack .tar.gz; bsdtar also unpacks .zip on Windows.
    await run("tar", ["-xf", archive, "-C", tmp]);
    await rm(portableDir(), { recursive: true, force: true });
    await rename(join(tmp, name), portableDir());
    await rm(tmp, { recursive: true, force: true });
    if (platform() !== "win32") await chmod(join(bin, "node"), 0o755);
    return bin;
  })().finally(() => {
    installing = null;
  });
  return installing;
}

// ---- Python (through uv) --------------------------------------------------------------------------------

/**
 * uv, one program from Astral that runs Python projects: it downloads the Python version a project needs
 * and its packages, in its own folders, without administrator rights, on every system. BitPull installs
 * it once in ~/.bitpull/runtimes, checked against its fingerprint, when a project needs Python.
 */
export const PORTABLE_UV = {
  version: "0.13.6",
  sha256: {
    "aarch64-apple-darwin": "60fbd5c8a1ed681845eea28d9d622fcde03c51e91a43465b64a1e17db1ed3472",
    "x86_64-apple-darwin": "63ba17fdda55ad1a230d4b37fc6017ffa10c23688c83818bd3bfdf914c652a02",
    // The musl builds are static: they run on every Linux, Alpine included.
    "aarch64-unknown-linux-musl": "819692e404d23e5aae6bc44c0e260f1f5492fd1910ab4693b2c650f926dbe800",
    "x86_64-unknown-linux-musl": "5d61f26b6c7213779eda90edc6971ea6b0b796bfb8d49a574c8ad69b59838548",
    "aarch64-pc-windows-msvc": "c2426c0c8e28b53d8c440e47a18d96ad4db51e159866c0e81435b196d7f0081c",
    "x86_64-pc-windows-msvc": "a2a8820d5eea32f08ef467ef3b7f66883a9b076d5737a2fc2fbb5f458d1bb50f",
  } as Record<string, string>,
};

export const uvTarget = (os = platform(), cpu = arch()) => {
  const a = cpu === "arm64" ? "aarch64" : cpu === "x64" ? "x86_64" : null;
  const o = os === "darwin" ? "apple-darwin" : os === "linux" ? "unknown-linux-musl" : os === "win32" ? "pc-windows-msvc" : null;
  return a && o ? `${a}-${o}` : null;
};

const uvDir = () => join(bitpullHome(), "runtimes", `uv-${PORTABLE_UV.version}`);
/** The uv program BitPull uses: the computer's own when it has one, otherwise BitPull's copy. */
export const portableUv = () => join(uvDir(), platform() === "win32" ? "uv.exe" : "uv");

let installingUv: Promise<string> | null = null;

export function installPortableUv(onProgress: (percent: number) => void = () => {}): Promise<string> {
  installingUv ??= (async () => {
    if (existsSync(portableUv())) return portableUv();
    const target = uvTarget();
    const sha = target && PORTABLE_UV.sha256[target];
    if (!target || !sha) throw new Error("python_unsupported_system");
    const file = `uv-${target}.${platform() === "win32" ? "zip" : "tar.gz"}`;
    const tmp = join(bitpullHome(), "runtimes", `uv-${PORTABLE_UV.version}.partial`);
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const archive = join(tmp, file);
    await downloadVerified(`https://github.com/astral-sh/uv/releases/download/${PORTABLE_UV.version}/${file}`, archive, sha, onProgress);
    await run("tar", ["-xf", archive, "-C", tmp]);
    // The .tar.gz has a folder named after the target; the Windows .zip has the programs at its root.
    const from = platform() === "win32" ? tmp : join(tmp, `uv-${target}`);
    await rm(uvDir(), { recursive: true, force: true });
    await mkdir(uvDir(), { recursive: true });
    for (const f of readdirSync(from)) if (/^uvx?(\.exe)?$|^uvw\.exe$/.test(f)) await rename(join(from, f), join(uvDir(), f));
    await rm(tmp, { recursive: true, force: true });
    if (platform() !== "win32") await chmod(portableUv(), 0o755);
    return portableUv();
  })().finally(() => {
    installingUv = null;
  });
  return installingUv;
}

const older = (a: [number, number], b: [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

export interface Prepared {
  /** BitPull installed its own Node.js for this command. */
  installedNode?: boolean;
  /** Node.js found on the computer, too old for the project, and BitPull's used instead. */
  oldNode?: string;
}

/**
 * Before a command runs on this computer: the person's PATH, and for a Node.js command a Node.js that
 * is there and new enough for the project, BitPull's own when needed. pnpm and yarn come from corepack.
 */
export async function prepareCommand(command: string, cwd: string, onProgress?: (percent: number) => void): Promise<Prepared> {
  await ensureUserPath();
  if (!needsNode(command)) return {};
  const need = requiredNode(cwd);
  const have = await nodeOnPath();
  const out: Prepared = {};
  if (!have || older(have, need) || !toolOnPath("npm")) {
    // A computer without Node.js or with an old one: BitPull's copy comes first in the PATH.
    const bin = await installPortableNode(onProgress);
    process.env.PATH = [bin, ...(process.env.PATH ?? "").split(delimiter).filter((d) => d && d !== bin)].join(delimiter);
    out.installedNode = true;
    if (have) out.oldNode = `${have[0]}.${have[1]}`;
  }
  const tool = /^\s*(?:[A-Z_][A-Z0-9_]*=\S*\s+)*(pnpm|pnpx|yarn)\b/.exec(command)?.[1];
  if (tool && !toolOnPath(tool === "pnpx" ? "pnpm" : tool)) {
    const bin = portableBin();
    if (!existsSync(bin)) await installPortableNode(onProgress);
    extendPath([bin]);
    await run(join(bin, platform() === "win32" ? "corepack.cmd" : "corepack"), ["enable", "--install-directory", bin]).catch(() => undefined);
  }
  return out;
}

/** "command not found" from the shell, or the program could not be started at all. */
export function notFound(output: string, code: number | null): boolean {
  return code === 127 || /command not found|not recognized as an internal or external command|No such file or directory.*\b(npm|node|npx|pnpm|yarn)\b|ENOENT/i.test(output);
}

/** The same environment, with the PATH as it is now (Windows spells it "Path"). */
export function withPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  const keys = Object.keys(out).filter((k) => k.toUpperCase() === "PATH");
  if (!keys.length) keys.push("PATH");
  for (const k of keys) out[k] = process.env.PATH ?? "";
  return out;
}
