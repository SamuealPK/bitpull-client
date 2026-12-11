import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { bitpullHome } from "./config.js";
import { ToolError } from "./tools.js";

/**
 * Java debugging (gap analysis, 2026-12-11), as VS Code's Java debugger does: the Eclipse language server (jdtls,
 * already used for Java in Projects) is started with Microsoft's java-debug plugin (EPL, taken from the "Debugger for
 * Java" extension on Open VSX the first time), it imports the project (Maven, Gradle or plain sources), and its
 * command vscode.java.startDebugSession opens a Debug Adapter Protocol server on a local port, which BitPull's DAP
 * client uses like the other languages. The main class and class path come from jdtls too.
 */
async function debugPlugin(): Promise<string> {
  const dir = join(bitpullHome(), "debug-adapters", "java-debug");
  const found = await readdir(dir).catch(() => [] as string[]);
  const jar = found.find((f) => /^com\.microsoft\.java\.debug\.plugin-.*\.jar$/.test(f));
  if (jar) return join(dir, jar);
  const meta = (await (await fetch("https://open-vsx.org/api/vscjava/vscode-java-debug", { signal: AbortSignal.timeout(30_000) })).json()) as { files?: { download?: string } };
  const url = meta.files?.download;
  if (!url?.startsWith("https://")) throw new ToolError("debug_needs_java");
  const { readZip } = await import("./extensions.js");
  const zip = readZip(Buffer.from(await (await fetch(url, { signal: AbortSignal.timeout(180_000) })).arrayBuffer()));
  for (const [name, data] of zip) {
    const m = /^extension\/server\/(com\.microsoft\.java\.debug\.plugin-[^/]+\.jar)$/.exec(name);
    if (!m) continue;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, m[1]!), data);
    return join(dir, m[1]!);
  }
  throw new ToolError("debug_needs_java");
}

/** A minimal Language Server Protocol client over stdio: requests, and waiting for jdtls to say it is ready. */
export class LspClient {
  private seq = 0;
  private buf = Buffer.alloc(0);
  private pending = new Map<number, { ok: (v: any) => void; ko: (e: Error) => void }>();
  private readyWaiters: (() => void)[] = [];
  ready = false;
  constructor(readonly proc: { stdin: NodeJS.WritableStream | null; stdout: NodeJS.ReadableStream | null; on: (e: string, f: (...a: any[]) => void) => unknown }) {
    proc.stdout!.on("data", (d: Buffer) => this.data(d));
    proc.on("exit", () => {
      for (const p of this.pending.values()) p.ko(new ToolError("debug_ended"));
      this.pending.clear();
    });
  }
  private send(o: object) {
    const body = JSON.stringify({ jsonrpc: "2.0", ...o });
    this.proc.stdin!.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }
  request(method: string, params: unknown, ms = 120_000): Promise<any> {
    const id = ++this.seq;
    this.send({ id, method, params });
    return new Promise((ok, ko) => {
      const t = setTimeout(() => (this.pending.delete(id), ko(new ToolError("debug_java_timeout"))), ms);
      this.pending.set(id, { ok: (v) => (clearTimeout(t), ok(v)), ko: (e) => (clearTimeout(t), ko(e)) });
    });
  }
  notify(method: string, params: unknown) {
    this.send({ method, params });
  }
  waitReady(ms = 300_000) {
    if (this.ready) return Promise.resolve();
    return new Promise<void>((ok, ko) => {
      const t = setTimeout(() => ko(new ToolError("debug_java_timeout")), ms);
      this.readyWaiters.push(() => (clearTimeout(t), ok()));
    });
  }
  private data(d: Buffer) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const head = this.buf.indexOf("\r\n\r\n");
      if (head < 0) return;
      const len = Number(/Content-Length: (\d+)/i.exec(this.buf.subarray(0, head).toString())?.[1] ?? 0);
      if (this.buf.length < head + 4 + len) return;
      const m = JSON.parse(this.buf.subarray(head + 4, head + 4 + len).toString());
      this.buf = this.buf.subarray(head + 4 + len);
      if (m.id !== undefined && !m.method) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p?.ko(new ToolError(String(m.error.message ?? "lsp_error")));
        else p?.ok(m.result);
      } else if (m.method === "language/status" && m.params?.type === "ServiceReady") {
        this.ready = true;
        for (const w of this.readyWaiters.splice(0)) w();
      } else if (m.id !== undefined && m.method) {
        // Requests from the server (configuration, capability registration): answered empty.
        this.send({ id: m.id, result: m.method === "workspace/configuration" ? (m.params?.items ?? []).map(() => null) : null });
      }
    }
  }
}

export interface JavaSession {
  jdtls: ChildProcess;
  port: number;
  launch: { mainClass: string; projectName?: string; classPaths: string[]; modulePaths: string[] };
}

/** Starts jdtls with the debug plugin for the project, and the debug server; returns its port and how to launch. */
export async function startJavaDebug(folder: string, o: { mainClass?: string; projectName?: string }): Promise<JavaSession> {
  const { toolOnPath } = await import("./toolpath.js");
  if (!toolOnPath("jdtls")) throw new ToolError("debug_needs_jdtls");
  const plugin = await debugPlugin();
  const data = join(tmpdir(), "bitpull-jdtls", createHash("sha256").update(folder).digest("hex").slice(0, 16));
  await mkdir(dirname(data), { recursive: true });
  const jdtls = spawn("jdtls", ["-data", data], { cwd: folder, stdio: ["pipe", "pipe", "ignore"], windowsHide: true, shell: process.platform === "win32" });
  const lsp = new LspClient(jdtls);
  try {
    await lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(folder).href, capabilities: { workspace: { configuration: true } }, initializationOptions: { bundles: [plugin], settings: { java: { autobuild: { enabled: true } } } } });
    lsp.notify("initialized", {});
    await lsp.waitReady();
    const exec = (command: string, args: unknown[]) => lsp.request("workspace/executeCommand", { command, arguments: args });
    let main = o.mainClass;
    let project = o.projectName;
    if (!main) {
      const found = ((await exec("vscode.java.resolveMainClass", [pathToFileURL(folder).href])) ?? []) as { mainClass: string; projectName?: string }[];
      if (!found.length) throw new ToolError("debug_java_no_main");
      main = found[0]!.mainClass;
      project = project ?? found[0]!.projectName;
    }
    const [modulePaths, classPaths] = ((await exec("vscode.java.resolveClasspath", [main, project ?? null])) ?? [[], []]) as [string[], string[]];
    const port = Number(await exec("vscode.java.startDebugSession", []));
    if (!port) throw new ToolError("debug_needs_java");
    return { jdtls, port, launch: { mainClass: main, ...(project ? { projectName: project } : {}), classPaths, modulePaths } };
  } catch (err) {
    jdtls.kill();
    throw err;
  }
}

export const hasJavaProject = async (folder: string) =>
  (await Promise.all(["pom.xml", "build.gradle", "build.gradle.kts", "src"].map((f) => stat(join(folder, f)).then(() => true, () => false)))).some(Boolean);
