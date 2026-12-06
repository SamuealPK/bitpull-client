import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { platform } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { ToolError } from "./tools.js";
import { installPortableUv, prepareCommand, toolOnPath, withPath } from "./toolpath.js";

/**
 * "Start preview" with one click, for people who do not program: BitPull looks at the folder, gets what
 * the site needs and starts it, on macOS, Windows and Linux alike.
 *
 * - Only HTML, CSS and JavaScript: a small server inside BitPull shows the files, nothing to install.
 * - Node.js (package.json): Node.js itself if missing (BitPull's own copy), the packages once
 *   (npm, pnpm or yarn install), then the project's own dev, start or serve script.
 * - Python (Django, Flask, FastAPI, Streamlit): uv, which BitPull downloads once, brings the right Python
 *   and the packages, in its own folders, without administrator rights.
 * - PHP: the computer's own php when there is one.
 */

export type SitePlan =
  | { kind: "static"; root: string }
  | { kind: "node"; pm: "npm" | "pnpm" | "yarn"; script: string; install: boolean }
  | { kind: "python"; framework: "django" | "flask" | "fastapi" | "streamlit"; entry: string; requirements: string | null; pyproject: boolean }
  | { kind: "php" }
  | { kind: "unknown" };

const readJson = (file: string): any => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** Whether every package the project lists is already in node_modules. */
export function nodePackagesReady(folder: string): boolean {
  const pkg = readJson(join(folder, "package.json")) ?? {};
  const names = Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) });
  return names.every((n) => existsSync(join(folder, "node_modules", ...n.split("/"), "package.json")));
}

const STATIC_ROOTS = ["", "public", "site", "docs", "dist", "build", "www"];

/** What the folder is and how to start it. */
export function detectSite(folder: string): SitePlan {
  const pkg = readJson(join(folder, "package.json"));
  if (pkg) {
    const scripts = (pkg.scripts ?? {}) as Record<string, string>;
    const script = ["dev", "start", "serve", "preview"].find((s) => typeof scripts[s] === "string" && scripts[s]!.trim());
    if (script) {
      const pm = existsSync(join(folder, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(folder, "yarn.lock")) ? "yarn" : "npm";
      return { kind: "node", pm, script, install: !nodePackagesReady(folder) };
    }
  }
  const req = existsSync(join(folder, "requirements.txt")) ? "requirements.txt" : null;
  const pyproject = existsSync(join(folder, "pyproject.toml"));
  const deps = `${readText(join(folder, "requirements.txt"))}\n${readText(join(folder, "pyproject.toml"))}`.toLowerCase();
  const py = (f: string) => existsSync(join(folder, f));
  const entry = ["app.py", "main.py", "server.py", "streamlit_app.py"].find(py);
  if (py("manage.py")) return { kind: "python", framework: "django", entry: "manage.py", requirements: req, pyproject };
  if (entry) {
    const source = readText(join(folder, entry)).toLowerCase();
    const has = (name: string) => new RegExp(`\\b${name}\\b`).test(deps) || new RegExp(`\\bimport ${name}\\b|\\bfrom ${name}\\b`).test(source);
    if (has("streamlit")) return { kind: "python", framework: "streamlit", entry, requirements: req, pyproject };
    if (has("fastapi")) return { kind: "python", framework: "fastapi", entry, requirements: req, pyproject };
    if (has("flask")) return { kind: "python", framework: "flask", entry, requirements: req, pyproject };
  }
  if (py("index.php")) return { kind: "php" };
  for (const r of STATIC_ROOTS) if (existsSync(join(folder, r, "index.html"))) return { kind: "static", root: join(folder, r) };
  return { kind: "unknown" };
}

/** A free port on this computer. */
export function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createNetServer();
    s.unref();
    s.on("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => ok(port));
    });
  });
}

const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;

/** "uv run" with what the project needs: its pyproject.toml, or its requirements plus the framework. */
export function uvRun(plan: Extract<SitePlan, { kind: "python" }>, uv: string): string {
  const extra = { django: "django", flask: "flask", fastapi: "uvicorn", streamlit: "streamlit" }[plan.framework];
  return plan.pyproject && !plan.requirements ? `${q(uv)} run` : `${q(uv)} run --no-project${plan.requirements ? ` --with-requirements ${q(plan.requirements)}` : ""} --with ${extra}`;
}

/** The command that starts a Python site through uv, listening on `port`. */
export function pythonCommand(plan: Extract<SitePlan, { kind: "python" }>, uv: string, port: number): string {
  const base = uvRun(plan, uv);
  const module = plan.entry.replace(/\.py$/, "");
  switch (plan.framework) {
    case "django":
      return `${base} python manage.py runserver 127.0.0.1:${port}`;
    case "flask":
      return `${base} python -m flask --app ${module} run --host 127.0.0.1 --port ${port}`;
    case "fastapi":
      return `${base} python -m uvicorn ${module}:app --host 127.0.0.1 --port ${port}`;
    case "streamlit":
      return `${base} python -m streamlit run ${plan.entry} --server.address 127.0.0.1 --server.port ${port} --server.headless true`;
  }
}

/** Runs a command to its end in the folder (npm install…), with the person's PATH. */
export function runToEnd(command: string, cwd: string, onOutput: (text: string) => void, ms = 20 * 60_000): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    const env = withPath(process.env);
    const child =
      platform() === "win32"
        ? // shell: cmd.exe /d /s /c "command" word for word, so quoted paths with spaces survive.
          spawn(command, { shell: true, cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
        : spawn("/bin/sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const feed = (c: Buffer) => {
      output = (output + c.toString()).slice(-60_000);
      onOutput(c.toString());
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    const timer = setTimeout(() => child.kill(), ms);
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, output: `${output}\n${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, output });
    });
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg",
  ".wav": "audio/wav", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".pdf": "application/pdf", ".wasm": "application/wasm", ".map": "application/json",
};

/**
 * A server for a folder of HTML, CSS and JavaScript, on 127.0.0.1 only. It never serves a file outside
 * the folder (links followed included) nor hidden files such as .env.
 */
export function serveStatic(root: string): Promise<{ url: string; close: () => void; server: Server }> {
  const base = realpathSync(root);
  const server = createServer((req, res) => {
    try {
      // Another website that points its own name at 127.0.0.1 (DNS rebinding) must not read the folder.
      const port = (server.address() as AddressInfo | null)?.port;
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return void res.writeHead(403).end("Forbidden");
      const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
      if (path.split("/").some((p) => p.startsWith(".") && p !== ".well-known")) return void res.writeHead(404).end("Not found");
      let file = resolve(base, `.${path}`);
      if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
      // A page address without a file (a single-page app's route) shows index.html.
      if (!existsSync(file) && !extname(path)) file = join(base, "index.html");
      if (!existsSync(file)) return void res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      const real = realpathSync(file);
      if (real !== base && !real.startsWith(base + sep)) return void res.writeHead(404).end("Not found");
      res.writeHead(200, { "content-type": MIME[extname(real).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
      createReadStream(real).pipe(res);
    } catch {
      res.writeHead(400).end("Bad request");
    }
  });
  return new Promise((ok, fail) => {
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close(), server }));
  });
}

// ---- the job the page follows -------------------------------------------------------------------------

export interface AutoJob {
  id: string;
  folder: string;
  status: "running" | "done" | "error";
  /** What is happening now, for a sentence in the person's language. */
  step: "detect" | "approve" | "node" | "python" | "install" | "start" | "done";
  percent: number | null;
  kind: SitePlan["kind"] | null;
  url: string | null;
  error: string | null;
  /** The last lines of the program that failed, for the AI that fixes it. */
  output: string;
}

export interface AutoStarter {
  /** Starts a long-running command (the dev server) and waits for its address. */
  startServer(command: string, cwd: string): Promise<{ url: string | null; running: boolean; output: string }>;
  /** Registers the built-in server of a static folder. */
  startStatic(root: string): Promise<{ url: string | null }>;
}

const jobs = new Map<string, AutoJob>();
export const autoJob = (id: string) => {
  const j = jobs.get(id);
  if (!j) throw new ToolError("job_not_found");
  return j;
};

/**
 * Whose code a folder holds. A copy of a community template is a stranger's code: before its first start the
 * app asks the person ("run" = allowed, install scripts included; "safe" = allowed, packages installed without
 * their install scripts; "deny" = not started). Set by the app; without it every folder runs as before.
 */
export type CodeGuard = (folder: string) => Promise<"run" | "safe" | "deny">;
let codeGuard: CodeGuard | null = null;
export const setCodeGuard = (g: CodeGuard | null) => {
  codeGuard = g;
};

/** The install command, without the packages' own install scripts when the person did not allow them. */
export const installCommand = (pm: "npm" | "pnpm" | "yarn", scripts: boolean) => `${pm} install${scripts ? "" : " --ignore-scripts"}`;

export function startAuto(folder: string, starter: AutoStarter): AutoJob {
  for (const j of jobs.values()) if (j.folder === folder && j.status === "running") return j;
  const job: AutoJob = { id: randomUUID(), folder, status: "running", step: "detect", percent: null, kind: null, url: null, error: null, output: "" };
  jobs.set(job.id, job);
  if (jobs.size > 50) jobs.delete(jobs.keys().next().value!);
  const fail = (code: string, output = "") => Object.assign(job, { status: "error", error: code, output: output.slice(-6000) });
  (async () => {
    const plan = detectSite(folder);
    job.kind = plan.kind;
    if (plan.kind === "unknown") return fail("site_unknown");
    if (plan.kind === "static") {
      job.step = "start";
      const r = await starter.startStatic(plan.root);
      return Object.assign(job, { status: "done", step: "done", url: r.url });
    }
    // Code runs from here on: a stranger's code only after the person's click.
    let trust: "run" | "safe" | "deny" = "run";
    if (codeGuard) {
      job.step = "approve";
      trust = await codeGuard(folder).catch(() => "deny" as const);
    }
    if (trust === "deny") return fail("template_not_trusted");
    let command: string;
    if (plan.kind === "node") {
      job.step = "node";
      try {
        await prepareCommand(`${plan.pm} install`, folder, (p) => (job.percent = p));
      } catch (err) {
        return fail((err as Error).message === "node_unsupported_system" ? "node_unsupported_system" : "node_install_failed");
      }
      job.percent = null;
      if (plan.install) {
        job.step = "install";
        const r = await runToEnd(installCommand(plan.pm, trust === "run"), folder, (t) => (job.output = (job.output + t).slice(-6000)));
        if (r.code !== 0) return fail("install_failed", r.output);
        job.output = "";
      }
      command = `${plan.pm} run ${plan.script}`;
    } else if (plan.kind === "python") {
      job.step = "python";
      let uv: string;
      try {
        uv = toolOnPath("uv") ? "uv" : await installPortableUv((p) => (job.percent = p));
      } catch (err) {
        return fail((err as Error).message === "python_unsupported_system" ? "python_unsupported_system" : "python_install_failed");
      }
      job.percent = null;
      // Python and the packages are fetched first (minutes the first time), then the server starts quickly.
      job.step = "install";
      const r = await runToEnd(`${uvRun(plan, uv)} python -c "pass"`, folder, (t) => (job.output = (job.output + t).slice(-6000)));
      if (r.code !== 0) return fail("install_failed", r.output);
      job.output = "";
      command = pythonCommand(plan, uv, await freePort());
    } else {
      if (!toolOnPath("php")) return fail("php_missing");
      command = `php -S 127.0.0.1:${await freePort()}`;
    }
    job.step = "start";
    const s = await starter.startServer(command, folder);
    if (!s.running) return fail("start_failed", s.output);
    if (!s.url) return fail("no_address", s.output);
    Object.assign(job, { status: "done", step: "done", url: s.url });
  })().catch((err) => fail(err instanceof ToolError ? err.message : "start_failed", String((err as Error)?.message ?? err)));
  return job;
}
