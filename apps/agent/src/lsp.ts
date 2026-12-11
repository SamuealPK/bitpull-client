/**
 * Language servers for Projects: go to definition, find references, rename, hover, suggestions and errors,
 * the way Cursor and VS Code do it (owner's plan, 2026-11-30).
 *
 * A server is installed only when a file of its language is opened in a project, and runs on this
 * computer in the project's folder, while the editor is open:
 * - TypeScript/JavaScript: typescript-language-server + TypeScript 6 (npm, with BitPull's own Node.js);
 * - Python: pyright (npm, with BitPull's own Node.js);
 * - Go: gopls, from the PATH or installed with the project's own Go;
 * - Rust: rust-analyzer, from the PATH or added with rustup (build scripts and macros are not run).
 * None of them runs a program chosen by the project's files: see the *LspEnv functions below.
 *
 * The page talks to it over a WebSocket of the dashboard's own server: the same checks as the terminal
 * (this computer only, the dashboard's own page, the token), and only for authorised folders.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { homedir, platform } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { bitpullHome } from "./config.js";
import { installPortableNode, portableBin } from "./toolpath.js";

export type LspId = "typescript" | "python" | "go" | "rust" | "php" | "cpp" | "java" | "csharp";

export const LSP_SERVERS: Record<LspId, { name: string; languages: string[] }> = {
  typescript: { name: "TypeScript", languages: ["typescript", "javascript", "typescriptreact", "javascriptreact"] },
  python: { name: "Pyright", languages: ["python"] },
  go: { name: "gopls", languages: ["go"] },
  rust: { name: "rust-analyzer", languages: ["rust"] },
  // PHP, C/C++, Java and C# (gap analysis, 2026-12-11).
  php: { name: "Intelephense", languages: ["php"] },
  cpp: { name: "clangd", languages: ["c", "cpp", "objective-c", "objective-cpp"] },
  java: { name: "Eclipse JDT LS", languages: ["java"] },
  csharp: { name: "csharp-ls", languages: ["csharp"] },
};

/** Fixed versions: the same everywhere, changed on purpose. */
export const NPM_SERVERS = {
  typescript: { packages: ["typescript-language-server@6.1.0", "typescript@6.0.3"], main: ["typescript-language-server", "lib", "cli.mjs"], args: ["--stdio"] },
  python: { packages: ["pyright@1.1.414"], main: ["pyright", "langserver.index.js"], args: ["--stdio"] },
  // Intelephense: free features without a licence key (completion, definitions, references, errors).
  php: { packages: ["intelephense@1.14.4"], main: ["intelephense", "lib", "intelephense.js"], args: ["--stdio"] },
} as const;

export const lspDir = (id: LspId) => join(bitpullHome(), "runtimes", "lsp", id);
const exe = (name: string) => (platform() === "win32" ? `${name}.exe` : name);

function onPath(name: string): string | null {
  for (const d of (process.env.PATH ?? "").split(delimiter)) if (d && isAbsolute(d) && existsSync(join(d, exe(name)))) return join(d, exe(name));
  return null;
}

function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}): Promise<void> {
  return new Promise((ok, fail) =>
    execFile(cmd, args, { ...opts, windowsHide: true, timeout: opts.timeout ?? 600_000, shell: platform() === "win32" && /\.cmd$/i.test(cmd) }, (err, _out, stderr) =>
      err ? fail(new Error(String(stderr || err.message).trim().split("\n").slice(-3).join(" ").slice(0, 300))) : ok(),
    ),
  );
}

export interface Launch {
  cmd: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  /** Sent in "initialize": what the server should (not) do. */
  initializationOptions?: unknown;
}

/** Runs a command and returns what it printed (trimmed), or null when it fails. */
function output(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((ok) =>
    execFile(cmd, args, { cwd: homedir(), env, windowsHide: true, timeout: 60_000 }, (err, out) => ok(err ? null : String(out).trim())),
  );
}

/**
 * The environment every language server runs with. A cloned repository must not choose the programs they start:
 * - PATH without relative or empty entries ("." would find a program placed in the project's folder);
 * - Windows: the current folder is not searched for programs (a `python.exe` or `go.exe` in the project).
 */
export function baseLspEnv(base: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  const sep = os === "win32" ? ";" : ":";
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const absolute = (d: string) => (os === "win32" ? /^([a-z]:[\\/]|[\\/]{2})/i.test(d) : d.startsWith("/"));
  env[key] = (env[key] ?? "").split(sep).filter((d) => d && absolute(d)).join(sep);
  if (os === "win32") env.NoDefaultCurrentDirectoryInExePath = "1";
  return env;
}

/**
 * Pyright. A project cannot name the interpreter: pyrightconfig.json and [tool.pyright] only give `venvPath`/`venv`,
 * which pyright reads as folders (site-packages) without running anything; `python.pythonPath` comes only from the
 * client, and BitPull's page and diagnostics answer it with nothing. Pyright then runs the person's own python3 from
 * PATH in the project's folder (it removes that folder from sys.path itself); PYTHONSAFEPATH does it again on 3.11+.
 */
export function pythonLspEnv(base: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): NodeJS.ProcessEnv {
  return { ...baseLspEnv(base, os), PYTHONSAFEPATH: "1" };
}

/**
 * gopls. GOTOOLCHAIN=local: a go.mod or go.work naming a newer Go ("go 1.99", "toolchain go1.99") does not make the
 * go command download and run another toolchain; gopls uses the Go installed on this computer.
 */
export function goLspEnv(base: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): NodeJS.ProcessEnv {
  return { ...baseLspEnv(base, os), GOTOOLCHAIN: "local" };
}

/**
 * rust-analyzer runs cargo and rustc. A project can choose those programs with rust-toolchain.toml (a `path` toolchain,
 * through rustup's proxies) and .cargo/config.toml (`build.rustc`, `build.rustc-wrapper`, `build.rustc-workspace-wrapper`).
 * The environment wins over both: RUSTUP_TOOLCHAIN is the person's default toolchain, RUSTC and CARGO are this computer's
 * programs, and the wrappers are empty (cargo then runs no wrapper).
 */
export function rustLspEnv(t: { toolchain?: string; rustc?: string; cargo?: string }, base: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseLspEnv(base, os), RUSTC: t.rustc ?? "rustc", RUSTC_WRAPPER: "", RUSTC_WORKSPACE_WRAPPER: "", CARGO_BUILD_RUSTC_WRAPPER: "", CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER: "" };
  delete env.CARGO_BUILD_RUSTC;
  if (t.cargo) env.CARGO = t.cargo;
  if (t.toolchain) env.RUSTUP_TOOLCHAIN = t.toolchain;
  return env;
}

/** rust-analyzer's settings: nothing that runs the project's code (build scripts, procedural macros, cargo check on save). */
export const RUST_OPTIONS = { cargo: { buildScripts: { enable: false } }, procMacro: { enable: false }, checkOnSave: false } as const;

/** The toolchain rustup uses by default ("stable-aarch64-apple-darwin (default)" → its name), asked outside the project. */
async function rustupDefault(rustup: string): Promise<string> {
  const env = baseLspEnv();
  delete env.RUSTUP_TOOLCHAIN;
  const out = await output(rustup, ["default"], env);
  return /^([^\s]+)/.exec(out ?? "")?.[1] ?? "stable";
}

/** Where the server is, installing it first when needed; `onStatus` tells the page what happens. */
export async function prepareServer(id: LspId, onStatus: (state: string) => void = () => {}): Promise<Launch> {
  // C/C++: clangd already on the computer (Xcode's tools, LLVM, a package); it runs no program of the project's
  // (no --query-driver). Java: jdtls on the PATH. C#: csharp-ls on the PATH or installed as a .NET tool.
  if (id === "cpp") {
    const clangd = onPath("clangd") ?? (platform() === "darwin" && existsSync("/Library/Developer/CommandLineTools/usr/bin/clangd") ? "/Library/Developer/CommandLineTools/usr/bin/clangd" : null);
    if (!clangd) throw new Error("needs_clangd");
    return { cmd: clangd, args: ["--background-index"], env: baseLspEnv() };
  }
  if (id === "java") {
    const jdtls = onPath("jdtls");
    if (!jdtls) throw new Error("needs_jdtls");
    return { cmd: jdtls, args: [], env: baseLspEnv() };
  }
  if (id === "csharp") {
    const dir = lspDir("csharp");
    const found = onPath("csharp-ls") ?? [join(homedir(), ".dotnet", "tools", exe("csharp-ls")), join(dir, exe("csharp-ls"))].find((p) => existsSync(p));
    if (found) return { cmd: found, args: [], env: baseLspEnv() };
    const dotnet = onPath("dotnet");
    if (!dotnet) throw new Error("needs_dotnet");
    onStatus("installing");
    await mkdir(dir, { recursive: true });
    await run(dotnet, ["tool", "install", "csharp-ls", "--tool-path", dir], { cwd: homedir(), env: baseLspEnv() });
    return { cmd: join(dir, exe("csharp-ls")), args: [], env: baseLspEnv() };
  }
  if (id === "typescript" || id === "python" || id === "php") {
    const spec = NPM_SERVERS[id];
    const dir = lspDir(id);
    const main = join(dir, "node_modules", ...spec.main);
    // Its own Node.js: typescript-language-server needs a recent one, whatever the computer has.
    const bin = await installPortableNode();
    const node = join(bin, exe("node"));
    if (!existsSync(main)) {
      onStatus("installing");
      await mkdir(dir, { recursive: true });
      const npmCli = platform() === "win32" ? join(bin, "node_modules", "npm", "bin", "npm-cli.js") : join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
      await run(node, [npmCli, "install", "--prefix", dir, "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error", ...spec.packages], {
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` },
      });
      if (!existsSync(main)) throw new Error("the language server did not install");
    }
    // TypeScript: always BitPull's own tsserver. Otherwise the server takes the copy found in the project (or any
    // folder above it: node_modules/typescript, .yarn/sdks…), and opening a cloned repository would run its code.
    if (id === "typescript")
      return { cmd: node, args: [main, ...spec.args], env: baseLspEnv(), initializationOptions: { tsserver: { path: join(dir, "node_modules", "typescript", "lib", "tsserver.js") } } };
    return { cmd: node, args: [main, ...spec.args], env: pythonLspEnv() };
  }
  if (id === "go") {
    const gobin = lspDir("go");
    const found = onPath("gopls") ?? [join(homedir(), "go", "bin", exe("gopls")), join(gobin, exe("gopls"))].find((p) => existsSync(p));
    if (found) return { cmd: found, args: [], env: goLspEnv() };
    const go = onPath("go");
    if (!go) throw new Error("needs_go");
    onStatus("installing");
    await mkdir(gobin, { recursive: true });
    // Outside any project (cwd = BitPull's folder): only gopls' own go.mod counts.
    await run(go, ["install", "golang.org/x/tools/gopls@latest"], { cwd: gobin, env: { ...baseLspEnv(), GOBIN: gobin } });
    return { cmd: join(gobin, exe("gopls")), args: [], env: goLspEnv() };
  }
  // Rust. Build scripts and procedural macros run the project's own code: off, as in an untrusted folder.
  const rustup = onPath("rustup") ?? [join(homedir(), ".cargo", "bin", exe("rustup"))].find((p) => existsSync(p));
  if (rustup) {
    // Always the real program inside the person's toolchain, never rustup's proxy (which follows rust-toolchain.toml).
    const toolchain = process.env.RUSTUP_TOOLCHAIN || (await rustupDefault(rustup));
    const which = (tool: string) => output(rustup, ["which", "--toolchain", toolchain, tool], baseLspEnv());
    // A rust-analyzer installed apart (Homebrew, a package) is used as it is; rustup's proxy, next to rustup, is not.
    const own = onPath("rust-analyzer");
    let ra = own && dirname(own) !== dirname(rustup) ? own : await which("rust-analyzer");
    if (!ra) {
      onStatus("installing");
      await run(rustup, ["component", "add", "rust-analyzer", "--toolchain", toolchain], { cwd: homedir(), env: baseLspEnv() });
      ra = await which("rust-analyzer");
    }
    if (!ra) throw new Error("needs_rust");
    const [rustc, cargo] = await Promise.all([which("rustc"), which("cargo")]);
    return { cmd: ra, args: [], env: rustLspEnv({ toolchain, rustc: rustc ?? undefined, cargo: cargo ?? undefined }), initializationOptions: RUST_OPTIONS };
  }
  const found = onPath("rust-analyzer");
  if (!found) throw new Error("needs_rust");
  return { cmd: found, args: [], env: rustLspEnv({ rustc: onPath("rustc") ?? undefined, cargo: onPath("cargo") ?? undefined }), initializationOptions: RUST_OPTIONS };
}

// ---- the Content-Length framing of the language server protocol ----------------------------------------

export function frame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

/** Reads framed messages from a stream of chunks. */
export function reader(onMessage: (text: string) => void) {
  let buf = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const m = /content-length:\s*(\d+)/i.exec(buf.subarray(0, end).toString("ascii"));
      if (!m) {
        buf = buf.subarray(end + 4);
        continue;
      }
      const len = Number(m[1]);
      if (buf.length < end + 4 + len) return;
      onMessage(buf.subarray(end + 4, end + 4 + len).toString("utf8"));
      buf = buf.subarray(end + 4 + len);
    }
  };
}

// ---- the page's WebSocket ------------------------------------------------------------------------------

const loopback = (addr: string | undefined) => addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface LspSocketOptions {
  port: () => number;
  config: () => { controlToken: string; folders: string[]; lsp?: { enabled?: boolean } };
  /** For tests: a fake server instead of the real one. */
  prepare?: typeof prepareServer;
}

/** At most this many messages a second from the page (a typing burst sends a few). */
const MAX_PAGE_MESSAGE = 8 * 1024 * 1024;

export function lspSocket(o: LspSocketOptions) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAGE_MESSAGE });
  const live = new Set<ChildProcess>();

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/lsp") return false;
    const port = o.port();
    const refuse = (code: number) => {
      socket.write(`HTTP/1.1 ${code} Forbidden\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const pages = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
    if (!loopback(req.socket.remoteAddress)) return refuse(403), true;
    if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return refuse(403), true;
    if (!req.headers.origin || !pages.includes(req.headers.origin)) return refuse(403), true;
    // A phone reaches the computer through the relay, never this socket.
    if (req.headers["x-bitpull-phone"]) return refuse(403), true;
    wss.handleUpgrade(req, socket, head, (ws) => serve(ws));
    return true;
  };

  function serve(ws: WebSocket) {
    let proc: ChildProcess | null = null;
    const send = (m: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
    const timer = setTimeout(() => ws.close(4401, "unauthorized"), 10_000);
    ws.on("close", () => {
      clearTimeout(timer);
      if (proc) {
        live.delete(proc);
        proc.kill();
      }
    });
    ws.on("message", async (raw, isBinary) => {
      let m: any;
      try {
        if (isBinary) throw new Error("binary");
        m = JSON.parse(String(raw));
      } catch {
        return ws.close(4400, "bad message");
      }
      if (proc) {
        if (m?.t === "msg" && m.data && typeof m.data === "object") proc.stdin?.write(frame(m.data));
        return;
      }
      if (m?.t !== "auth") return ws.close(4400, "bad message");
      clearTimeout(timer);
      const cfg = o.config();
      if (typeof m.token !== "string" || !safeEqual(m.token, cfg.controlToken)) return ws.close(4401, "unauthorized");
      if (cfg.lsp?.enabled === false) return ws.close(4409, "off");
      const id = String(m.server) as LspId;
      if (!(id in LSP_SERVERS)) return ws.close(4400, "unknown server");
      const folder = typeof m.folder === "string" ? resolve(m.folder) : "";
      // Only a folder the person authorised, as for everything else in Projects.
      if (!cfg.folders.some((f) => resolve(f) === folder)) return ws.close(4403, "folder not authorised");
      let launch: Launch;
      try {
        launch = await (o.prepare ?? prepareServer)(id, (state) => send({ t: "status", state }));
      } catch (err) {
        send({ t: "status", state: "failed", detail: (err as Error).message.slice(0, 300) });
        return ws.close(4500, "failed");
      }
      if (ws.readyState !== ws.OPEN) return;
      const child = spawn(launch.cmd, launch.args, { cwd: folder, env: launch.env ?? process.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      proc = child;
      live.add(child);
      child.stdout!.on("data", reader((text) => ws.readyState === ws.OPEN && ws.send(`{"t":"msg","data":${text}}`)));
      child.on("error", (err) => send({ t: "status", state: "failed", detail: err.message.slice(0, 300) }));
      child.on("exit", () => {
        live.delete(child);
        if (ws.readyState === ws.OPEN) ws.close(4500, "server stopped");
      });
      send({ t: "status", state: "ready", initializationOptions: launch.initializationOptions ?? null });
    });
  }

  return {
    handleUpgrade,
    close: () => {
      for (const p of live) p.kill();
      wss.close();
    },
  };
}
