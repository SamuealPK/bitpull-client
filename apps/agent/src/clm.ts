import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { bitpullHome } from "./config.js";
import { downloadVerified, ensureEngine, findExe } from "./group.js";
import type { AgentContext } from "./tools.js";

/**
 * CLM-8B, a decision model (2026-12-12, owner's request): Contrastive-LM's CLM v0.1 (github.com/Contrastive-LM/CLM,
 * Apache-2.0). A state and typed questions (yes/no, a choice, a score) become probabilities in a fraction of a second,
 * like the closed Jev it matches. BitPull uses it to shorten long conversations without summarising them (it decides
 * which old tool calls and results are still needed) and to pick the best of several answers.
 *
 * How it runs here, with no Python: the encoder is Qwen3-8B (Apache-2.0, Qwen's own Q8_0 GGUF) read by llama.cpp's
 * server (the engine BitPull already installs for groups) with last-token pooling, as CLM was trained; the decision
 * head (75 MB, CLM_v0.1-8B.pt) is read from PyTorch's file format by this module and computed in plain TypeScript:
 * two small networks (4096 → 1536 → 1536 → 512, GELU, LayerNorm) project the state and each option, and the answer is
 * the softmax of scale × cosine — exactly CLM's engine (schema.py, heads.py).
 */

const ENCODER = { url: "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q8_0.gguf", sha256: "408b955510e196121c1c375201744783b5c9a43c7956d73fc78df54c66e883d6", bytes: 8_709_518_112 };
const HEAD = { url: "https://huggingface.co/Contrastive-LM/CLM-v0.1-8B/resolve/e939398d4556fcd9400c76fa8c5a513202f42b0a/CLM_v0.1-8B.pt", sha256: "b2b4a8c9c2d39263eff78a351eb909a342ce9b3bf21a3f07c1d1bf15f1c4eda5", bytes: 75_557_149 };
export const CLM_MODEL = "clm-8b";
/** Tokens a state may have (CLM keeps the end of longer states): counted here as characters, about 3 a token. */
const STATE_CHARS = 24_000;

const dir = () => join(bitpullHome(), "runtimes", "clm");
const encoderFile = () => join(dir(), "Qwen3-8B-Q8_0.gguf");
const headFile = () => join(dir(), "CLM_v0.1-8B.pt");
export const clmInstalled = () => existsSync(encoderFile()) && existsSync(headFile());

/** Downloads the encoder and the head (each checked against its SHA-256) and the llama.cpp engine if missing. */
export async function installClm(onProgress: (p: number) => void = () => undefined) {
  await mkdir(dir(), { recursive: true });
  await downloadVerified(HEAD.url, headFile(), HEAD.sha256, (p) => onProgress(Math.round(p * 0.01)));
  await downloadVerified(ENCODER.url, encoderFile(), ENCODER.sha256, (p) => onProgress(1 + Math.round(p * 0.94)));
  await ensureEngine((p) => onProgress(95 + Math.round(p * 0.05)));
  onProgress(100);
}

// ---- reading PyTorch's checkpoint (a zip of a pickle and raw tensors), only what a CLM head uses ------------------------

type Tensor = { shape: number[]; data: Float32Array };

/** The stored (uncompressed) entries of a zip file, by name. */
export function zipEntries(buf: Buffer): Map<string, Buffer> {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("clm: not a zip file");
  let count = buf.readUInt16LE(eocd + 10);
  let cd = buf.readUInt32LE(eocd + 16);
  // ZIP64 (PyTorch writes it for large files): the real counts and offset are in the ZIP64 end record.
  if (cd === 0xffffffff || count === 0xffff) {
    const loc = buf.readUInt32LE(eocd - 20) === 0x07064b50 ? Number(buf.readBigUInt64LE(eocd - 12)) : -1;
    if (loc < 0) throw new Error("clm: bad zip64");
    count = Number(buf.readBigUInt64LE(loc + 32));
    cd = Number(buf.readBigUInt64LE(loc + 48));
  }
  const out = new Map<string, Buffer>();
  for (let i = 0, p = cd; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("clm: bad zip directory");
    const method = buf.readUInt16LE(p + 10);
    let size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    // ZIP64 sizes and offsets live in the extra field.
    for (let e = p + 46 + nameLen; e < p + 46 + nameLen + extraLen; ) {
      const id = buf.readUInt16LE(e);
      const len = buf.readUInt16LE(e + 2);
      if (id === 1) {
        let q = e + 4;
        if (size === 0xffffffff) {
          q += 8; // uncompressed size first, then compressed
          size = Number(buf.readBigUInt64LE(q));
          q += 8;
        }
        if (local === 0xffffffff) local = Number(buf.readBigUInt64LE(q));
      }
      e += 4 + len;
    }
    if (method !== 0) throw new Error("clm: compressed checkpoint not supported");
    const lname = buf.readUInt16LE(local + 26);
    const lextra = buf.readUInt16LE(local + 28);
    const start = local + 30 + lname + lextra;
    out.set(name, buf.subarray(start, start + size));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

type Py = unknown;
const MARK = Symbol("mark");

/**
 * A pickle as PyTorch writes a checkpoint: dicts, tuples, numbers, strings, and tensors rebuilt from the zip's raw
 * storages. Any other global is refused (a checkpoint can never make this code run anything).
 */
export function readCheckpoint(buf: Buffer): Record<string, Py> {
  const files = zipEntries(buf);
  const pkName = [...files.keys()].find((n) => n.endsWith("/data.pkl"));
  if (!pkName) throw new Error("clm: no data.pkl");
  const prefix = pkName.slice(0, -"data.pkl".length);
  const pk = files.get(pkName)!;
  const stack: Py[] = [];
  const memo = new Map<number, Py>();
  const marks: number[] = [];
  const popMark = () => {
    const at = marks.pop()!;
    return stack.splice(at);
  };
  const ALLOWED = new Set(["collections OrderedDict", "torch._utils _rebuild_tensor_v2", "torch FloatStorage", "torch._utils _rebuild_parameter"]);
  let i = 0;
  const u8 = () => pk[i++]!;
  const u16 = () => ((i += 2), pk.readUInt16LE(i - 2));
  const u32 = () => ((i += 4), pk.readUInt32LE(i - 4));
  const i32 = () => ((i += 4), pk.readInt32LE(i - 4));
  const line = () => {
    const e = pk.indexOf(10, i);
    const s = pk.toString("utf8", i, e);
    i = e + 1;
    return s;
  };
  const tensorOf = (storage: { key: string }, offset: number, shape: number[]): Tensor => {
    const raw = files.get(`${prefix}data/${storage.key}`);
    if (!raw) throw new Error(`clm: missing storage ${storage.key}`);
    const n = shape.reduce((a, b) => a * b, 1);
    const data = new Float32Array(n);
    for (let k = 0; k < n; k++) data[k] = raw.readFloatLE((offset + k) * 4);
    return { shape, data };
  };
  for (;;) {
    const op = u8();
    switch (op) {
      case 0x80: u8(); break; // PROTO
      case 0x7d: stack.push(new Map()); break; // EMPTY_DICT
      case 0x5d: stack.push([]); break; // EMPTY_LIST
      case 0x29: stack.push([]); break; // EMPTY_TUPLE
      case 0x28: marks.push(stack.length); break; // MARK
      case 0x71: memo.set(u8(), stack[stack.length - 1]); break; // BINPUT
      case 0x72: memo.set(u32(), stack[stack.length - 1]); break; // LONG_BINPUT
      case 0x68: stack.push(memo.get(u8())); break; // BINGET
      case 0x6a: stack.push(memo.get(u32())); break; // LONG_BINGET
      case 0x58: { const n = u32(); stack.push(pk.toString("utf8", i, i + n)); i += n; break; } // BINUNICODE
      case 0x8c: { const n = u8(); stack.push(pk.toString("utf8", i, i + n)); i += n; break; } // SHORT_BINUNICODE
      case 0x4b: stack.push(u8()); break; // BININT1
      case 0x4d: stack.push(u16()); break; // BININT2
      case 0x4a: stack.push(i32()); break; // BININT
      case 0x47: stack.push(((i += 8), pk.readDoubleBE(i - 8))); break; // BINFLOAT
      case 0x88: stack.push(true); break; // NEWTRUE
      case 0x89: stack.push(false); break; // NEWFALSE
      case 0x4e: stack.push(null); break; // NONE
      case 0x63: { const g = `${line()} ${line()}`; if (!ALLOWED.has(g)) throw new Error(`clm: global ${g} not allowed`); stack.push({ global: g }); break; } // GLOBAL
      case 0x74: stack.push(popMark()); break; // TUPLE
      case 0x85: stack.push([stack.pop()]); break; // TUPLE1
      case 0x86: { const b = stack.pop(); const a = stack.pop(); stack.push([a, b]); break; } // TUPLE2
      case 0x87: { const c = stack.pop(); const b = stack.pop(); const a = stack.pop(); stack.push([a, b, c]); break; } // TUPLE3
      case 0x51: { const pid = stack.pop() as unknown[]; stack.push({ storage: true, key: String(pid[2]) }); break; } // BINPERSID
      case 0x52: { // REDUCE
        const args = stack.pop() as Py[];
        const f = (stack.pop() as { global: string }).global;
        if (f === "collections OrderedDict") stack.push(new Map());
        else if (f === "torch._utils _rebuild_tensor_v2") stack.push(tensorOf(args[0] as { key: string }, args[1] as number, args[2] as number[]));
        else if (f === "torch._utils _rebuild_parameter") stack.push(args[0]);
        else throw new Error(`clm: cannot call ${f}`);
        break;
      }
      case 0x73: { const v = stack.pop(); const k = stack.pop(); (stack[stack.length - 1] as Map<Py, Py>).set(k, v); break; } // SETITEM
      case 0x75: { const items = popMark(); const d = stack[stack.length - 1] as Map<Py, Py>; for (let k = 0; k < items.length; k += 2) d.set(items[k], items[k + 1]); break; } // SETITEMS
      case 0x61: { const v = stack.pop(); (stack[stack.length - 1] as Py[]).push(v); break; } // APPEND
      case 0x65: { const items = popMark(); (stack[stack.length - 1] as Py[]).push(...items); break; } // APPENDS
      case 0x62: stack.pop(); break; // BUILD: the state of an OrderedDict (its metadata), not needed
      case 0x2e: { // STOP
        const toObj = (v: Py): Py => (v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [String(k), toObj(x)])) : v);
        return toObj(stack.pop()) as Record<string, Py>;
      }
      default:
        throw new Error(`clm: pickle opcode 0x${op.toString(16)} not supported`);
    }
  }
}

// ---- the decision head --------------------------------------------------------------------------------------------

type Layer = { w: Float32Array; b: Float32Array; out: number; in: number };
type Net = { inp: Layer; hidden: Layer[]; norms: { w: Float32Array; b: Float32Array }[]; out: Layer; layernorm: boolean; residual: boolean };
export type Head = { state: Net; action: Net; scale: number };

const erf = (x: number) => {
  // Abramowitz and Stegun 7.1.26, |error| < 1.5e-7.
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
};
const gelu = (x: number) => 0.5 * x * (1 + erf(x / Math.SQRT2));
const linear = (l: Layer, x: Float32Array) => {
  const y = new Float32Array(l.out);
  for (let o = 0; o < l.out; o++) {
    let s = l.b[o]!;
    const row = o * l.in;
    for (let k = 0; k < l.in; k++) s += l.w[row + k]! * x[k]!;
    y[o] = s;
  }
  return y;
};
const layerNorm = (x: Float32Array, w: Float32Array, b: Float32Array, eps = 1e-5) => {
  let mean = 0;
  for (const v of x) mean += v;
  mean /= x.length;
  let v2 = 0;
  for (const v of x) v2 += (v - mean) ** 2;
  const inv = 1 / Math.sqrt(v2 / x.length + eps);
  return x.map((v, k) => (v - mean) * inv * w[k]! + b[k]!);
};
export const l2 = (x: Float32Array) => {
  let n = 0;
  for (const v of x) n += v * v;
  const inv = 1 / Math.max(Math.sqrt(n), 1e-12);
  return x.map((v) => v * inv);
};
/** One head on one embedding: the L2-normalised projection, as heads.py's forward. */
export function project(net: Net, x: Float32Array): Float32Array {
  let h = linear(net.inp, x).map(gelu);
  for (let k = 0; k < net.hidden.length; k++) {
    let z = linear(net.hidden[k]!, h);
    if (net.layernorm) z = layerNorm(z, net.norms[k]!.w, net.norms[k]!.b);
    const a = z.map(gelu);
    h = net.residual ? h.map((v, j) => v + a[j]!) : a;
  }
  return l2(linear(net.out, h));
}

export function headFrom(ck: Record<string, Py>): Head {
  const cfg = ck.cfg as { width: number; depth: number; layernorm?: boolean; residual?: boolean; activation?: string };
  if ((cfg.activation ?? "gelu") !== "gelu") throw new Error("clm: only GELU heads are supported");
  const net = (sd: Record<string, Tensor>): Net => {
    const layer = (name: string): Layer => ({ w: sd[`${name}.weight`]!.data, b: sd[`${name}.bias`]!.data, out: sd[`${name}.weight`]!.shape[0]!, in: sd[`${name}.weight`]!.shape[1]! });
    const hidden: Layer[] = [];
    const norms: { w: Float32Array; b: Float32Array }[] = [];
    for (let k = 0; k < cfg.depth - 2; k++) {
      hidden.push(layer(`hidden.${k}`));
      if (cfg.layernorm) norms.push({ w: sd[`norms.${k}.weight`]!.data, b: sd[`norms.${k}.bias`]!.data });
    }
    return { inp: layer("inp"), hidden, norms, out: layer("out"), layernorm: !!cfg.layernorm, residual: !!cfg.residual };
  };
  const ls = (ck.logit_scale as Tensor).data[0]!;
  return { state: net(ck.state_head as Record<string, Tensor>), action: net(ck.action_head as Record<string, Tensor>), scale: Math.min(Math.exp(ls), 100) };
}

let headCache: Head | null = null;
export async function loadHead(): Promise<Head> {
  return (headCache ??= headFrom(readCheckpoint(await readFile(headFile()))));
}

// ---- questions, as CLM's schema.py --------------------------------------------------------------------------------

export type Question =
  | { type: "noul"; instructions: string; criteria?: { true?: string; false?: string } }
  | { type: "choice"; instructions?: string; criteria: Record<string, string> }
  | { type: "score"; instructions?: string; criteria: string[] };
export type Answer =
  | { type: "noul"; noul: number }
  | { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> }
  | { type: "score"; score: number; confidence: number; probabilities: Record<string, number> };

export function toText(x: unknown, indent = 0): string {
  if (x === null || x === undefined) return "";
  if (typeof x === "string") return x;
  if (typeof x === "boolean") return x ? "true" : "false";
  if (typeof x === "number") return String(x);
  const pad = " ".repeat(indent);
  if (Array.isArray(x)) return x.map((v) => (v && typeof v === "object" && Object.keys(v).length ? `${pad}-\n${toText(v, indent + 2)}` : `${pad}- ${toText(v)}`)).join("\n");
  const parts = Object.entries(x as Record<string, unknown>).map(([k, v]) => (v && typeof v === "object" && Object.keys(v).length ? `${pad}${k}:\n${toText(v, indent + 2)}` : `${pad}${k}: ${toText(v)}`));
  return parts.join(indent === 0 ? "\n\n" : "\n");
}
export const stateText = (state: unknown, instructions: unknown) => {
  const s = toText(state).trim();
  const i = toText(instructions).trim();
  return s && i ? `${s}\n\n${i}` : s || i;
};
export function candidates(q: Question): { keys: string[]; texts: string[] } {
  if (q.type === "choice") {
    const keys = Object.keys(q.criteria);
    return { keys, texts: keys.map((k) => (q.criteria[k] ? toText(q.criteria[k]) : k)) };
  }
  if (q.type === "score") return { keys: q.criteria.map((_, i) => String(i)), texts: q.criteria.map((c) => toText(c)) };
  const ins = toText(q.instructions).trim();
  const keys = ["false", "true"];
  return { keys, texts: keys.map((k) => `${k}: ${toText(q.criteria?.[k as "true" | "false"] || (ins ? (k === "true" ? `Yes. This is true: ${ins}` : `No. This is false: ${ins}`) : k))}`) };
}
const softmax = (v: number[]) => {
  const m = Math.max(...v);
  const e = v.map((x) => Math.exp(x - m));
  const z = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / z);
};
const confidence = (p: number[]) => {
  if (p.length < 2) return 1;
  const j = p.indexOf(Math.max(...p));
  const rest = p.filter((_, k) => k !== j);
  return Math.max(0, Math.min(1, p[j]! - rest.reduce((a, b) => a + b, 0) / rest.length));
};
export function answerFrom(q: Question, keys: string[], logits: number[]): Answer {
  const p = softmax(logits);
  const dist = Object.fromEntries(keys.map((k, i) => [k, p[i]!]));
  if (q.type === "noul") return { type: "noul", noul: dist.true! };
  if (q.type === "choice") return { type: "choice", choice: keys[p.indexOf(Math.max(...p))]!, confidence: confidence(p), probabilities: dist };
  return { type: "score", score: p.reduce((s, v, i) => s + i * v, 0), confidence: confidence(p), probabilities: dist };
}

// ---- the encoder: llama.cpp's server with last-token pooling ------------------------------------------------------

let server: { proc: ChildProcess; url: string } | null = null;
let starting: Promise<string> | null = null;
let idleTimer: NodeJS.Timeout | null = null;

const freePort = () =>
  new Promise<number>((ok, ko) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => ok(p));
    });
    s.on("error", ko);
  });

async function encoderUrl(): Promise<string> {
  if (server) return server.url;
  return (starting ??= (async () => {
    const engine = await ensureEngine(() => undefined);
    const exe = await findExe(engine, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    if (!exe) throw new Error("clm: llama-server missing");
    const port = await freePort();
    const proc = spawn(exe, ["-m", encoderFile(), "--embeddings", "--pooling", "last", "--host", "127.0.0.1", "--port", String(port), "-c", "8192", "-b", "8192", "-ub", "8192", "-ngl", "99"], { stdio: "ignore", windowsHide: true });
    const url = `http://127.0.0.1:${port}`;
    for (let k = 0; k < 600; k++) {
      if (proc.exitCode !== null) throw new Error("clm: the encoder stopped while starting");
      if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) {
        server = { proc, url };
        proc.on("exit", () => (server = null));
        return url;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    proc.kill();
    throw new Error("clm: the encoder did not start");
  })().finally(() => (starting = null)));
}
/** The encoder stays loaded for a while after its last use (8.7 GB of memory), then stops. */
const keepAlive = () => {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    server?.proc.kill();
    server = null;
  }, 10 * 60_000);
  idleTimer.unref?.();
};

async function embed(texts: string[]): Promise<{ vectors: Float32Array[]; tokens: number }> {
  const url = await encoderUrl();
  const res = await fetch(`${url}/v1/embeddings`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ input: texts, encoding_format: "float" }), signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`clm: encoder error ${res.status}`);
  const d = (await res.json()) as { data: { index: number; embedding: number[] }[]; usage?: { prompt_tokens?: number } };
  keepAlive();
  const vectors = new Array<Float32Array>(texts.length);
  for (const e of d.data) vectors[e.index] = l2(Float32Array.from(e.embedding));
  return { vectors, tokens: d.usage?.prompt_tokens ?? 0 };
}

/** Answers typed questions about a state on this computer: { answers, tokens }. */
export async function answerHere(state: unknown, questions: Record<string, Question>): Promise<{ answers: Record<string, Answer>; tokens: number }> {
  if (!clmInstalled()) throw new Error("clm_not_installed");
  const head = await loadHead();
  const ids = Object.keys(questions);
  if (!ids.length) throw new Error("clm: no questions");
  const pairs = ids.map((id) => ({ id, state: stateText(state, questions[id]!.instructions).slice(-STATE_CHARS), ...candidates(questions[id]!) }));
  // Every distinct text once: a state shared by many questions is read a single time.
  const texts = [...new Set(pairs.flatMap((p) => [p.state, ...p.texts]))];
  const { vectors, tokens } = await embed(texts);
  const vec = new Map(texts.map((t, k) => [t, vectors[k]!]));
  const projected = new Map<string, Float32Array>();
  const proj = (net: Net, kind: string, t: string) => {
    const key = `${kind}\u0000${t}`;
    if (!projected.has(key)) projected.set(key, project(net, vec.get(t)!));
    return projected.get(key)!;
  };
  const answers: Record<string, Answer> = {};
  for (const p of pairs) {
    const zs = proj(head.state, "s", p.state);
    const logits = p.texts.map((t) => {
      const za = proj(head.action, "a", t);
      let c = 0;
      for (let k = 0; k < zs.length; k++) c += zs[k]! * za[k]!;
      return head.scale * c;
    });
    answers[p.id] = answerFrom(questions[p.id]!, p.keys, logits);
  }
  return { answers, tokens };
}

// ---- where a decision is made: here, on the person's other computers, or on the community's ----------------------

/**
 * Typed questions answered by CLM: on this computer when it has CLM, otherwise by a computer of the person's or of the
 * community that lends it and has room (the network sends it to the person's own first; a community one costs a few
 * credits, as reading). Throws "clm_unavailable" when nobody offers it now: the caller then does what it did before
 * CLM (for long conversations, the usual summary).
 */
export async function decide(ctx: AgentContext, state: unknown, questions: Record<string, Question>): Promise<Record<string, Answer>> {
  if (clmInstalled()) return (await answerHere(state, questions)).answers;
  if (ctx.config.clmFromNetwork === false) throw new Error("clm_unavailable");
  const { openModelsFor, useOpenModel } = await import("./tools.js");
  const offered = await openModelsFor(ctx, "decide").catch(() => []);
  if (!offered.some((m) => m.model === CLM_MODEL)) throw new Error("clm_unavailable");
  const r = (await useOpenModel(ctx, { task: "decide", model: CLM_MODEL, state, questions: questions as Record<string, unknown> }, 60_000)) as { answers?: Record<string, Answer> };
  if (!r.answers) throw new Error("clm_unavailable");
  return r.answers;
}
