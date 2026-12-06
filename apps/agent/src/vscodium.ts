/**
 * The real VS Code in Projects (owner's decision, 2026-12-01): VSCodium's web server (MIT, extensions from
 * Open VSX, as Cursor) runs on this computer, and the Projects page shows it beside BitPull's own panels.
 *
 * - Downloaded once into ~/.bitpull/runtimes, checked against the SHA-256 fixed below (VSCodium's own).
 * - Listens on 127.0.0.1 only with its own access code, behind BitPull's door (vscodiumDoor): the door answers
 *   only addresses that start with a secret path (a new one at each start) and adds the code itself. The
 *   Projects page gets the address from the dashboard, which only its own page can ask.
 * - Its settings, extensions and data stay in ~/.bitpull/vscodium. Only folders the person authorised in
 *   BitPull are opened in it; there it trusts them, as an editor opened on one's own folder does.
 * - Extensions run their own code, as in Cursor and VS Code (the public pages say so).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { bitpullHome } from "./config.js";
import { downloadVerified } from "./group.js";
import { isMusl } from "./toolpath.js";

export const VSCODIUM = {
  version: "1.143.17232",
  sha256: {
    "darwin-arm64": "2a33e8d5c39cad9a1f6c81a56c908367a60738f08ff72304ff42b62652c41b01",
    "darwin-x64": "414a4d2ec2abd60d9a2704d0dd205c256e13ece2f162a3889b914e4a92fb2184",
    "linux-x64": "0d1e00fa4e3564617aba798a88395d9a5fb507d771d711e0454bb1065a030f7c",
    "linux-arm64": "5ad0ccbda2010e99dbb8306fbabfcfd91c80a56ad579ad7903f6635b95d0615f",
    "alpine-x64": "11d6437715f38be8664a90cae3cc2c10d5557ea9dab16b1c83f28bbec286319d",
    "alpine-arm64": "bfb155fb897a3162913b4a27c1710952191500a1e53cc0454364171d1b936581",
    "win32-x64": "391348e8fcecce9a6a14907d9663d5d0a67726abb2a001a71aaabe2616613489",
  } as Record<string, string>,
};

/** VSCodium's name for this system, or null where it has no web server (Windows on ARM: the classic editor stays). */
export function vscodiumTarget(os = platform(), cpu = arch(), musl = os === "linux" && isMusl()): string | null {
  const c = cpu === "arm64" ? "arm64" : cpu === "x64" ? "x64" : null;
  if (!c) return null;
  const name = os === "darwin" ? `darwin-${c}` : os === "win32" ? `win32-${c}` : os === "linux" ? `${musl ? "alpine" : "linux"}-${c}` : null;
  return name && VSCODIUM.sha256[name] ? name : null;
}

export const vscodiumUrl = (target: string) => `https://github.com/VSCodium/vscodium/releases/download/${VSCODIUM.version}/vscodium-reh-web-${target}-${VSCODIUM.version}.tar.gz`;
export const vscodiumDir = (home = bitpullHome()) => join(home, "runtimes", `vscodium-${VSCODIUM.version}`);
export const vscodiumState = (home = bitpullHome()) => join(home, "vscodium");
const nodeExe = (dir: string) => join(dir, platform() === "win32" ? "node.exe" : "node");
export const vscodiumInstalled = (home = bitpullHome()) => existsSync(join(vscodiumDir(home), "out", "server-main.js")) && existsSync(nodeExe(vscodiumDir(home)));

let installing: Promise<void> | null = null;

/** Downloads (about 92 MB) and unpacks VSCodium's web server once. */
export function installVscodium(onProgress: (percent: number) => void = () => {}, home = bitpullHome()): Promise<void> {
  installing ??= (async () => {
    if (vscodiumInstalled(home)) return;
    const target = vscodiumTarget();
    if (!target) throw new Error("vscodium_unsupported_system");
    const dir = vscodiumDir(home);
    const tmp = `${dir}.partial`;
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    const archive = join(tmp, "vscodium.tar.gz");
    await downloadVerified(vscodiumUrl(target), archive, VSCODIUM.sha256[target]!, onProgress);
    const unpacked = join(tmp, "server");
    await mkdir(unpacked);
    await new Promise<void>((ok, fail) => {
      const t = spawn("tar", ["-xzf", archive, "-C", unpacked], { stdio: "ignore", windowsHide: true });
      t.on("error", fail);
      t.on("close", (code) => (code === 0 ? ok() : fail(new Error(`tar failed (${code})`))));
    });
    await rm(dir, { recursive: true, force: true });
    await rename(unpacked, dir);
    await rm(tmp, { recursive: true, force: true });
    if (platform() !== "win32") await chmod(nodeExe(dir), 0o755);
  })().finally(() => {
    installing = null;
  });
  return installing;
}

/**
 * VSCodium's defaults for BitPull: no telemetry, no update checks (BitPull updates it), no welcome page,
 * folders opened from BitPull trusted, and the dark theme like the rest of the app. The person's own
 * changes are kept: only missing keys are added.
 */
export const VSCODIUM_DEFAULTS: Record<string, unknown> = {
  "telemetry.telemetryLevel": "off",
  "update.mode": "none",
  "update.showReleaseNotes": false,
  "workbench.startupEditor": "none",
  "workbench.enableExperiments": false,
  "workbench.secondarySideBar.defaultVisibility": "hidden",
  "chat.commandCenter.enabled": false,
  "extensions.autoCheckUpdates": true,
  "workbench.colorTheme": "Default Dark Modern",
};

/** The settings file of the person in VSCodium, where defaults and settings imported from Cursor go. */
/** Machine settings of the editor (on disk): the defaults below; the person's own live in the window. */
export const vscodiumSettingsFile = (home = bitpullHome()) => join(vscodiumState(home), "data", "Machine", "settings.json");

export async function mergeVscodiumSettings(add: Record<string, unknown>, opts: { overwrite?: boolean } = {}, home = bitpullHome()): Promise<void> {
  const file = vscodiumSettingsFile(home);
  await mkdir(join(file, ".."), { recursive: true });
  const now = await readFile(file, "utf8").then((t) => JSON.parse(t) as Record<string, unknown>, () => ({}) as Record<string, unknown>);
  for (const [k, v] of Object.entries(add)) if (opts.overwrite || !(k in now)) now[k] = v;
  await writeFile(file, `${JSON.stringify(now, null, 2)}\n`);
}

/**
 * VS Code in the person's language: Microsoft's language packs on Open VSX exist for these of BitPull's
 * languages (the others stay in English). VS Code's own locale name, and the pack's extension id.
 */
export const VSCODE_LOCALES: Record<string, { locale: string; pack: string }> = {
  it: { locale: "it", pack: "MS-CEINTL.vscode-language-pack-it" },
  es: { locale: "es", pack: "MS-CEINTL.vscode-language-pack-es" },
  fr: { locale: "fr", pack: "MS-CEINTL.vscode-language-pack-fr" },
  de: { locale: "de", pack: "MS-CEINTL.vscode-language-pack-de" },
  ru: { locale: "ru", pack: "MS-CEINTL.vscode-language-pack-ru" },
  zh: { locale: "zh-cn", pack: "MS-CEINTL.vscode-language-pack-zh-hans" },
  pt: { locale: "pt-br", pack: "MS-CEINTL.vscode-language-pack-pt-BR" },
};

/**
 * BitPull's mark (the "b" made of bits, as on bitpull.cloud) where VSCodium shows its own: the empty editor's
 * watermark and the app icon. One colour, as VS Code's watermark is: light on dark themes, dark on light ones.
 */
export function bitpullMark(color: string, opacity = 1): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="220 120 520 760" width="40" height="58"><g fill="none" opacity="${opacity}"><rect x="243" y="135" width="128" height="128" rx="30" fill="${color}" opacity=".45"/><rect x="243" y="285" width="128" height="128" rx="30" fill="${color}" opacity=".75"/><path d="M307 497V825M307 497H537A164 164 0 0 1 537 825H307" stroke="${color}" stroke-width="128" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`;
}
const MARKS: Record<string, string> = {
  "letterpress-dark.svg": bitpullMark("#ffffff", 0.1),
  "letterpress-hcDark.svg": bitpullMark("#ffffff", 0.25),
  "letterpress-light.svg": bitpullMark("#000000", 0.08),
  "letterpress-hcLight.svg": bitpullMark("#000000", 0.25),
  "code-icon.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs><linearGradient id="t" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4a6dff"/><stop offset="1" stop-color="#14a9cf"/></linearGradient></defs><rect width="1024" height="1024" rx="232" fill="url(#t)"/><g transform="translate(-23 -15)"><rect x="266" y="150" width="128" height="128" rx="30" fill="#fff" opacity=".45"/><rect x="266" y="300" width="128" height="128" rx="30" fill="#fff" opacity=".75"/><path d="M330 512V840M330 512H560A164 164 0 0 1 560 840H330" fill="none" stroke="#fff" stroke-width="128" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`,
};

const portFree = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

export interface VscodiumRunning {
  /** The address the Projects page shows: BitPull's own door to the editor. */
  port: number;
  /** The secret start of every address of that door; a new one at each start. */
  secret: string;
  /** VSCodium's own access code: the page's first address carries it, then VSCodium keeps it as a cookie. */
  token: string;
}

const okHost = (host: string | undefined, port: number) => host === `localhost:${port}` || host === `127.0.0.1:${port}`;

/**
 * BitPull's door to VSCodium. VSCodium keeps its own access code (a cookie it checks); a cookie would be
 * blocked inside the Projects window, which is another site, so this door adds it: only for requests that
 * start with the secret path, only for this computer's own names (no DNS rebinding). Everything else is 404.
 */
export function vscodiumDoor(o: { inner: () => number; token: () => string; secret: () => string; port: () => number; locale?: () => string | null; nls?: () => string | null }): http.Server {
  const allowed = (req: http.IncomingMessage) => {
    const u = req.url ?? "";
    const base = `/${o.secret()}`;
    // The secret, then the end, a "/" or a "?": never a longer name that only starts like it.
    return okHost(req.headers.host, o.port()) && (u === base || u.startsWith(`${base}/`) || u.startsWith(`${base}?`));
  };
  // The access code, and the language VS Code shows (its server reads it from this cookie).
  const cookie = (have: string | string[] | undefined) => {
    const locale = o.locale?.();
    const theirs = have ? String(have).split(";").map((x) => x.trim()).filter((x) => x && !(locale && x.startsWith("vscode.nls.locale="))) : [];
    return [`vscode-tkn=${o.token()}`, ...(locale ? [`vscode.nls.locale=${locale}`] : []), ...theirs].join("; ");
  };
  const server = http.createServer((req, res) => {
    if (!allowed(req)) return void res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    // BitPull's mark in place of VSCodium's (empty editor, app icon).
    const mark = /\/(letterpress-(?:dark|light|hcDark|hcLight)\.svg|code-icon\.svg)(\?|$)/.exec(req.url ?? "");
    if (mark && req.method === "GET" && MARKS[mark[1]!]) {
      return void res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-cache" }).end(MARKS[mark[1]!]);
    }
    // VS Code's words in the person's language (see buildNls).
    const nls = o.nls?.();
    if (nls && req.method === "GET" && /\/static\/out\/nls\.messages\.js(\?|$)/.test(req.url ?? "")) {
      return void res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }).end(nls);
    }
    // The original host stays: VSCodium tells the window to reach it again through this door.
    const headers = { ...req.headers, cookie: cookie(req.headers.cookie) };
    const up = http.request({ host: "127.0.0.1", port: o.inner(), method: req.method, path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  server.on("upgrade", (req, socket, head) => {
    // A WebSocket comes from the editor's own page: another site in the browser cannot open one here.
    const origin = req.headers.origin;
    const sameSite = !origin || okHost(origin.replace(/^http:\/\//, ""), o.port());
    if (!allowed(req) || !sameSite) return socket.destroy();
    const up = net.connect(o.inner(), "127.0.0.1", () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i]!;
        if (/^cookie$/i.test(k)) continue;
        lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`Cookie: ${cookie(req.headers.cookie)}`);
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  });
  return server;
}

/**
 * VS Code's own words in the person's language, for the web window: the web version takes them from a
 * Microsoft address VSCodium does not have, so BitPull builds the same file from the installed language pack
 * (out/nls.keys.json gives the order, the pack's main.i18n.json the words; English where a word is missing).
 */
export async function buildNls(dir: string, packDir: string, language: string): Promise<string> {
  const keys = JSON.parse(await readFile(join(dir, "out", "nls.keys.json"), "utf8")) as [string, string[]][];
  const english = JSON.parse(await readFile(join(dir, "out", "nls.messages.json"), "utf8")) as string[];
  const pack = JSON.parse(await readFile(join(packDir, "translations", "main.i18n.json"), "utf8")) as { contents?: Record<string, Record<string, string>> };
  const out: string[] = [];
  let i = 0;
  for (const [module, list] of keys) {
    const words = pack.contents?.[module] ?? {};
    for (const key of list) {
      out.push(typeof words[key] === "string" ? words[key]! : english[i]!);
      i++;
    }
  }
  if (i !== english.length) throw new Error("nls keys and messages differ");
  return `globalThis._VSCODE_NLS_MESSAGES=${JSON.stringify(out)};globalThis._VSCODE_NLS_LANGUAGE=${JSON.stringify(language)};`;
}

/** Installs a language pack with VSCodium's own command (up to two minutes); false when it could not. */
function installPack(dir: string, state: string, pack: string): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn(nodeExe(dir), [join(dir, "out", "server-main.js"), "--install-extension", pack, "--extensions-dir", join(state, "extensions"), "--server-data-dir", state, "--accept-server-license-terms"], { cwd: dir, stdio: "ignore", windowsHide: true });
    const t = setTimeout(() => p.kill(), 120_000);
    p.on("error", () => (clearTimeout(t), resolve(false)));
    p.on("close", (code) => (clearTimeout(t), resolve(code === 0)));
  });
}

/** VSCodium's web server while BitPull runs: one for the computer, started when Projects first needs it. */
export class VscodiumServer {
  private proc: ChildProcess | null = null;
  private door: http.Server | null = null;
  private running: VscodiumRunning | null = null;
  private starting: Promise<VscodiumRunning> | null = null;
  lastError: string | null = null;

  constructor(
    private o: {
      home?: string;
      env?: () => NodeJS.ProcessEnv;
      /** BitPull's own extension (ui/vscode-bridge): file name → content, put among VSCodium's built-in ones. */
      bridge?: () => Promise<Record<string, Buffer>>;
      /** BitPull's language (it, es…): VS Code is shown in it when a language pack exists. */
      language?: () => string | undefined;
      /** The door's port used last time: the editor keeps its settings in the window, per address, so it must not change. */
      port?: () => number | undefined;
      onPort?: (port: number) => void;
    } = {},
  ) {}

  get info(): VscodiumRunning | null {
    return this.proc && this.proc.exitCode === null ? this.running : null;
  }

  start(): Promise<VscodiumRunning> {
    if (this.info) return Promise.resolve(this.info);
    this.starting ??= this.doStart().finally(() => (this.starting = null));
    return this.starting;
  }

  private async doStart(): Promise<VscodiumRunning> {
    const home = this.o.home ?? bitpullHome();
    if (!vscodiumInstalled(home)) throw new Error("vscodium_not_installed");
    const state = vscodiumState(home);
    for (const d of ["data", "user", "extensions"]) await mkdir(join(state, d), { recursive: true });
    await mergeVscodiumSettings(VSCODIUM_DEFAULTS, {}, home);
    const dir = vscodiumDir(home);
    // The editor says "BitPull" where it would say "VSCodium" (title, About); the licence notices stay.
    const productFile = join(dir, "product.json");
    const product = JSON.parse(await readFile(productFile, "utf8").catch(() => "{}")) as Record<string, unknown>;
    if (product.nameShort !== "BitPull" || product.nameLong !== "BitPull Projects") {
      product.nameShort = "BitPull";
      product.nameLong = "BitPull Projects";
      await writeFile(productFile, `${JSON.stringify(product, null, "\t")}\n`).catch(() => undefined);
    }
    // The bridge among the built-in extensions: always the copy of this app version.
    const files = (await this.o.bridge?.()) ?? {};
    if (Object.keys(files).length) {
      const ext = join(dir, "extensions", "bitpull-bridge");
      await rm(ext, { recursive: true, force: true });
      await mkdir(ext, { recursive: true });
      for (const [name, data] of Object.entries(files)) await writeFile(join(ext, name), data);
    }
    // The person's language: its pack from Open VSX, once (without network VS Code stays in English).
    const lang = VSCODE_LOCALES[this.o.language?.() ?? ""];
    let locale: string | null = null;
    let nls: string | null = null;
    if (lang) {
      const extDir = join(state, "extensions");
      const find = async () => (await readdir(extDir).catch(() => [] as string[])).filter((d) => d.toLowerCase().startsWith(`${lang.pack.toLowerCase()}-`)).sort().pop();
      let packDir = await find();
      if (!packDir && (await installPack(dir, state, lang.pack))) packDir = await find();
      if (packDir) {
        locale = lang.locale;
        nls = await buildNls(dir, join(extDir, packDir), lang.locale).catch(() => null);
      }
    }
    // One left by an app that was forced to quit holds the files: it goes first.
    const pidFile = join(state, "server.pid");
    const stale = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (stale > 0 && stale !== process.pid) {
      try {
        process.kill(stale);
        await new Promise((r) => setTimeout(r, 300));
      } catch {
        /* already gone */
      }
    }
    // VSCodium's own access code, in a file only this user can read, never on a command line or in the window.
    const token = randomBytes(24).toString("hex");
    const tokenFile = join(state, "token");
    await writeFile(tokenFile, token, { mode: 0o600 });
    const secret = randomBytes(18).toString("hex");
    const inner = await freePort();
    const proc = spawn(
      nodeExe(dir),
      [
        join(dir, "out", "server-main.js"),
        "--host", "127.0.0.1",
        "--port", String(inner),
        "--connection-token-file", tokenFile,
        "--server-base-path", `/${secret}`,
        "--accept-server-license-terms",
        "--server-data-dir", state,
        "--user-data-dir", join(state, "data"),
        "--extensions-dir", join(state, "extensions"),
        "--disable-telemetry",
        // Only folders the person authorised in BitPull reach this editor: no "Restricted Mode" on them.
        "--disable-workspace-trust",
      ],
      { cwd: dir, env: { ...process.env, ...this.o.env?.(), VSCODE_AGENT_FOLDER: state }, stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
    );
    let errText = "";
    proc.stderr?.on("data", (c: Buffer) => (errText = (errText + c.toString()).slice(-2000)));
    proc.on("exit", (code) => {
      if (code) this.lastError = `VSCodium stopped (${code}): ${errText.trim().split("\n").pop() ?? ""}`.slice(0, 300);
    });
    this.proc = proc;
    if (proc.pid) await writeFile(pidFile, String(proc.pid)).catch(() => undefined);
    // The door, on the same port as last time when it is free.
    const wanted = this.o.port?.();
    const port = wanted && (await portFree(wanted)) ? wanted : await freePort();
    if (port !== wanted) this.o.onPort?.(port);
    this.door?.close();
    const door = vscodiumDoor({ inner: () => inner, token: () => token, secret: () => secret, port: () => port, locale: () => locale, nls: () => nls });
    await new Promise<void>((ok, fail) => door.once("error", fail).listen(port, "127.0.0.1", () => ok()));
    this.door = door;
    // Ready when it answers through the door.
    for (let i = 0; i < 120; i++) {
      if (proc.exitCode !== null) {
        this.stop();
        throw new Error(this.lastError ?? "vscodium_did_not_start");
      }
      const ok = await fetch(`http://127.0.0.1:${port}/${secret}/`, { redirect: "manual", signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
      if (ok) {
        this.running = { port, secret, token };
        return this.running;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    this.stop();
    throw new Error("vscodium_did_not_start");
  }

  stop() {
    this.proc?.kill();
    this.proc = null;
    this.door?.close();
    this.door = null;
    this.running = null;
  }
}
