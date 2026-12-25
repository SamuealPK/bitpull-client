import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GROUP_ENGINE_BUILD } from "@bitpull/core";
import { checkWatched, enginesNow, forgetEngines, modelFit, newestBuild, watched, watchModel } from "../src/engines.js";
import { dropOldEngines, ensureEngine } from "../src/group.js";
import { downloadModel } from "../src/modellab.js";
import { ollamaDir, ollamaUpdateState, recoverOllama, updateOllama, type OllamaUpdateDeps } from "../src/ollama.js";

// The engines of the open models: what they can start, and how they change version (2026-12-25).
const before = process.env.BITPULL_HOME;
let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bitpull-engines-"));
  process.env.BITPULL_HOME = home;
  forgetEngines();
});
afterEach(async () => {
  process.env.BITPULL_HOME = before;
  await rm(home, { recursive: true, force: true });
});

const many = Array.from({ length: 60 }, (_, i) => `arch${i}`);
const source = (more: string[]) => [...many, "llama", ...more].map((a, i) => `{ LLM_ARCH_A${i}, "${a}" },`).join("\n");
const o = { ollamaUrl: "http://ollama.test", coordinatorUrl: "https://coordinator.test" };
/** Ollama 0.40.19 here; 0.40.25 tried by BitPull, whose llama.cpp also reads "newkind". */
function net(w: { have: string | null; newest: string | null; repoArch?: string }) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "http://ollama.test/api/version") {
      if (!w.have) throw new Error("no answer");
      return Response.json({ version: w.have });
    }
    if (url.endsWith("/public/engines")) return Response.json({ llama: { build: "b13638", files: {}, archs: [...many, "llama", "newkind"] }, intel: null, base: { build: GROUP_ENGINE_BUILD, files: {}, archs: [...many, "llama"] }, ollama: w.newest ? { version: w.newest, files: {} } : null });
    if (url.endsWith("/v0.40.19/LLAMA_CPP_VERSION")) return new Response("b12734\n");
    if (url.endsWith("/v0.40.25/LLAMA_CPP_VERSION")) return new Response("b13500\n");
    if (url.includes("/b12734/")) return new Response(source([]));
    if (url.includes("/b13500/")) return new Response(source(["newkind"]));
    if (url.includes("/tree/main")) return Response.json([{ path: "m-Q4_K_M.gguf", size: 5 }]);
    if (url.includes("huggingface.co/api/models/")) return Response.json({ gguf: { architecture: w.repoArch }, tags: ["license:mit"] });
    if (init?.method === "POST") throw new Error("a download started");
    return new Response("", { status: 404 });
  }) as typeof fetch;
}

describe("whether a model will start, before downloading it", () => {
  it("answers from the exact versions: works, needs an update, not yet, or cannot be told", async () => {
    const http = net({ have: "0.40.19", newest: "0.40.25" });
    expect(await modelFit("llama", o, http)).toMatchObject({ me: "ok", group: "ok" });
    expect(await modelFit("newkind", o, http)).toMatchObject({ me: "update", group: "ok", have: "0.40.19", newest: "0.40.25" });
    expect(await modelFit("sensenova_loop", o, http)).toMatchObject({ me: "unsupported", group: "unsupported" });
    expect(await modelFit(null, o, http)).toMatchObject({ me: "unknown", group: "unknown" });
    forgetEngines();
    // An Ollama too old to say its llama.cpp, or nothing reachable: never a reason to stop.
    expect(await modelFit("whatever", o, net({ have: "0.12.0", newest: null }))).toMatchObject({ me: "unknown" });
    forgetEngines();
    expect(await modelFit("whatever", o, (async () => { throw new Error("offline"); }) as never)).toMatchObject({ me: "unknown", group: "unknown" });
  });

  it("stops a download that would not start, unless the person wants it anyway", async () => {
    const get = (repoArch: string, force?: boolean) => downloadModel({ ...o, repo: "a/m-GGUF", file: "m-Q4_K_M.gguf", force }, net({ have: "0.40.19", newest: "0.40.25", repoArch }));
    await expect(get("sensenova_loop")).rejects.toThrow("lab_engine_unsupported: sensenova_loop");
    await expect(get("newkind")).rejects.toThrow("lab_engine_update: 0.40.25");
    expect((await get("sensenova_loop", true)).model.repo).toBe("a/m-GGUF");
  });

  it("tells once when a model that was waited for begins to work", async () => {
    await watchModel("a/new", "newkind", true);
    await watchModel("a/never", "sensenova_loop", true);
    expect(await checkWatched(o, net({ have: "0.40.19", newest: null }))).toEqual([]);
    forgetEngines();
    const now = net({ have: "0.40.25", newest: "0.40.25" });
    expect((await checkWatched(o, now)).map((w) => [w.repo, w.ready])).toEqual([["a/new", "ok"]]);
    expect(await checkWatched(o, now)).toEqual([]);
    expect((await watchModel("a/never", null, false)).map((w) => w.repo)).toEqual(["a/new"]);
    expect(await watched()).toHaveLength(1);
  });

  it("uses the app's own engine when the server names none for this computer", async () => {
    const e = await enginesNow(o.coordinatorUrl, net({ have: null, newest: null }));
    expect(newestBuild(e, "darwin-arm64").build).toBe(GROUP_ENGINE_BUILD);
    expect(newestBuild({ ...e!, llama: { build: "b13638", archs: [], files: { "linux-x64": { file: "f", sha256: "s" } } } }, "linux-x64").build).toBe("b13638");
    expect(newestBuild(null).build).toBe(GROUP_ENGINE_BUILD);
  });
});

describe("engines side by side", () => {
  it("removes only builds nobody used for a month, and never takes another build for the one asked", async () => {
    const at = (n: string) => join(home, "runtimes", n);
    for (const n of ["llama-b11111", "llama-b11112-vulkan", "ollama", "lsp"]) await mkdir(at(n), { recursive: true });
    const old = new Date(Date.now() - 40 * 86_400_000);
    for (const n of ["llama-b11111", "ollama", "lsp"]) await utimes(at(n), old, old);
    await dropOldEngines();
    expect(["llama-b11111", "llama-b11112-vulkan", "ollama", "lsp"].map((n) => existsSync(at(n)))).toEqual([false, true, true, true]);
    await expect(ensureEngine(() => undefined, false, { build: "b13638", files: {} })).rejects.toThrow("engine_unusable: b13638");
  });
});

describe("Ollama updates itself", () => {
  const put = async (dir: string, version: string) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "ollama"), version);
  };
  const here = () => readFile(join(ollamaDir(), "ollama"), "utf8");
  const make = (w: { idle?: boolean; bad?: "unpack" | "version" | "start" | "answer"; free?: number }) => {
    const log: string[] = [];
    const d: OllamaUpdateDeps = {
      unpack: async (v, dir) => { log.push("unpack"); if (w.bad === "unpack") throw new Error("cut"); await put(dir, w.bad === "version" ? "0.0.1" : v); },
      versionOf: (exe) => readFile(exe, "utf8"),
      idle: async () => w.idle !== false,
      stop: async () => void log.push("stop"),
      start: async () => { const v = await here(); log.push(`start ${v}`); return !(w.bad === "start" && v === "0.40.25"); },
      tryIt: async () => { if (w.bad === "answer") throw new Error("no answer from m"); },
      freeBytes: async () => w.free ?? 1e12,
    };
    return { d, log };
  };

  it("replaces the old one only when no model is in use, without downloading twice", async () => {
    await put(ollamaDir(), "0.40.19");
    const w = { idle: false };
    const { d, log } = make(w);
    expect(await updateOllama({ version: "0.40.25" }, d)).toBe("busy");
    expect(await here()).toBe("0.40.19");
    expect(log).toEqual(["unpack"]);
    w.idle = true;
    expect(await updateOllama({ version: "0.40.25" }, d)).toBe("updated");
    expect(await here()).toBe("0.40.25");
    expect(log).toEqual(["unpack", "stop", "start 0.40.25"]);
    expect(existsSync(`${ollamaDir()}.old`)).toBe(false);
    expect((await ollamaUpdateState()).last).toMatchObject({ version: "0.40.25", ok: true });
  });

  it.each(["start", "answer"] as const)("goes back to the old one when the new one fails (%s), and does not try it again", async (bad) => {
    await put(ollamaDir(), "0.40.19");
    const { d, log } = make({ bad });
    expect(await updateOllama({ version: "0.40.25" }, d)).toBe("failed");
    expect(await here()).toBe("0.40.19");
    expect(log.at(-1)).toBe("start 0.40.19");
    expect((await ollamaUpdateState()).refused).toEqual(["0.40.25"]);
  });

  it("never stops the old one for a download that fails, the wrong program or a full disk", async () => {
    await put(ollamaDir(), "0.40.19");
    for (const w of [{ bad: "unpack" as const }, { bad: "version" as const }, { free: 1e9 }]) {
      const { d, log } = make(w);
      expect(await updateOllama({ version: "0.40.25" }, d)).toBe("failed");
      expect(log).not.toContain("stop");
      expect(await here()).toBe("0.40.19");
      expect(existsSync(`${ollamaDir()}.new`)).toBe(false);
    }
  });

  it("puts the old one back if BitPull was closed in the middle", async () => {
    await put(`${ollamaDir()}.old`, "0.40.19");
    await recoverOllama();
    expect(await here()).toBe("0.40.19");
  });
});
