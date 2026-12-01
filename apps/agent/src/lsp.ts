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
import { delimiter, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { bitpullHome } from "./config.js";
import { installPortableNode, portableBin } from "./toolpath.js";

export type LspId = "typescript" | "python" | "go" | "rust";

export const LSP_SERVERS: Record<LspId, { name: string; languages: string[] }> = {
  typescript: { name: "TypeScript", languages: ["typescript", "javascript", "typescriptreact", "javascriptreact"] },
  python: { name: "Pyright", languages: ["python"] },
  go: { name: "gopls", languages: ["go"] },
  rust: { name: "rust-analyzer", languages: ["rust"] },
};

/** Fixed versions: the same everywhere, changed on purpose. */
export const NPM_SERVERS = {
  typescript: { packages: ["typescript-language-server@6.1.0", "typescript@6.0.3"], main: ["typescript-language-server", "lib", "cli.mjs"], args: ["--stdio"] },
  python: { packages: ["pyright@1.1.414"], main: ["pyright", "langserver.index.js"], args: ["--stdio"] },
} as const;

export const lspDir = (id: LspId) => join(bitpullHome(), "runtimes", "lsp", id);
const exe = (name: string) => (platform() === "win32" ? `${name}.exe` : name);

function onPath(name: string): string | null {
  for (const d of (process.env.PATH ?? "").split(delimiter)) if (d && existsSync(join(d, exe(name)))) return join(d, exe(name));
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

/** Where the server is, installing it first when needed; `onStatus` tells the page what happens. */
export async function prepareServer(id: LspId, onStatus: (state: string) => void = () => {}): Promise<Launch> {
  if (id === "typescript" || id === "python") {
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
    return { cmd: node, args: [main, ...spec.args] };
  }
  if (id === "go") {
    const gobin = lspDir("go");
    const found = onPath("gopls") ?? [join(homedir(), "go", "bin", exe("gopls")), join(gobin, exe("gopls"))].find((p) => existsSync(p));
    if (found) return { cmd: found, args: [] };
    const go = onPath("go");
    if (!go) throw new Error("needs_go");
    onStatus("installing");
    await mkdir(gobin, { recursive: true });
    await run(go, ["install", "golang.org/x/tools/gopls@latest"], { env: { ...process.env, GOBIN: gobin } });
    return { cmd: join(gobin, exe("gopls")), args: [] };
  }
  // Rust. Build scripts and procedural macros run the project's own code: off, as in an untrusted folder.
  const options = { cargo: { buildScripts: { enable: false } }, procMacro: { enable: false } };
  const found = onPath("rust-analyzer") ?? [join(homedir(), ".cargo", "bin", exe("rust-analyzer"))].find((p) => existsSync(p));
  if (found) return { cmd: found, args: [], initializationOptions: options };
  const rustup = onPath("rustup") ?? [join(homedir(), ".cargo", "bin", exe("rustup"))].find((p) => existsSync(p));
  if (!rustup) throw new Error("needs_rust");
  onStatus("installing");
  await run(rustup, ["component", "add", "rust-analyzer"]);
  return { cmd: rustup, args: ["run", "stable", "rust-analyzer"], initializationOptions: options };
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
      const child = spawn(launch.cmd, launch.args, { cwd: folder, env: { ...process.env, ...launch.env }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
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
