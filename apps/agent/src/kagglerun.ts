import { readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { z } from "zod";
import { authorisedFolder, type Config } from "./config.js";
import { kaggleAllowed, startKaggle, startReadyMade, type KaggleInput } from "./kaggle.js";
import { ToolError, type AgentContext } from "./tools.js";

/** What the page, the assistants and "bitpull kaggle" may ask to run on the person's Kaggle account. */
export const KaggleAsk = z
  .object({
    kind: z.enum(["script", "ask", "transcribe", "images"]).describe("script: your own Python; ask: many questions to an open model; transcribe: audio or video files to text and subtitles; images: pictures from descriptions"),
    title: z.string().max(120).optional().describe("A short name for the list of runs"),
    code: z.string().max(400_000).optional().describe("script: the Python code. It reads the files in os.environ['BITPULL_INPUT'] and writes the results in the current folder"),
    script: z.string().max(4000).optional().describe("script: instead of code, a .py file of this computer, in an authorised folder"),
    text: z.string().max(2_000_000).optional().describe("ask: the questions, one per line; images: the descriptions, one per line"),
    system: z.string().max(4000).optional().describe("ask: instructions on how to answer every question"),
    model: z.string().max(200).optional().describe("ask: a Hugging Face model (owner/name, no approval needed, up to about 30 billion parameters)"),
    files: z.array(z.string().max(4000)).max(200).optional().describe("Input files of this computer, in authorised folders (absolute paths)"),
    packages: z.array(z.string().max(120)).max(30).optional().describe("script: pip packages to install first (PyTorch, transformers, pandas and others are already there)"),
    accelerator: z.enum(["gpu", "tpu", "cpu"]).optional().describe("script: gpu (2 NVIDIA T4, default), tpu, or cpu, which uses no free GPU hours"),
    internet: z.boolean().optional().describe("script: internet inside the run. By default only when the code or its packages need it; say false to be sure nothing leaves Kaggle, true if the script downloads something BitPull did not notice"),
    aiPurpose: z.boolean().optional().describe("script that uses Blender (bpy): true only when the person said it is for data science or AI, such as pictures to train a model, and knows that Kaggle may end other rendering and close the account"),
    maxHours: z.number().min(0.1).max(12).optional().describe("Stop it after this many hours (12 at most)"),
  })
  .strict();

const Uploads = z.array(z.object({ name: z.string().min(1).max(300), data: z.string() })).max(200).optional();

export async function kaggleRun(ctx: Pick<AgentContext, "config" | "client">, body: Record<string, unknown>) {
  await kaggleAllowed(ctx);
  const cfg = ctx.config;
  // `uploads`: files the person picked in the page, with their content.
  const { uploads, ...rest } = body;
  const o = KaggleAsk.parse(rest);
  const inputs: KaggleInput[] = (Uploads.parse(uploads) ?? []).map((f) => ({ name: f.name, data: Buffer.from(f.data, "base64") }));
  for (const p of o.files ?? []) inputs.push({ name: basename(p), path: await ownFile(cfg, p) });
  if (o.kind !== "script") return startReadyMade({ kind: o.kind, text: o.text, system: o.system, model: o.model, inputs, title: o.title });
  const code = o.code ?? (o.script ? await readFile(await ownFile(cfg, o.script), "utf8") : "");
  const { usesBlender } = await import("./farrender.js");
  if (usesBlender(code, o.packages) && !o.aiPurpose) throw new ToolError("kaggle_render_purpose");
  return startKaggle({ kind: "script", title: o.title ?? (o.script ? basename(o.script) : "script"), code, inputs, packages: o.packages, internet: o.internet, accelerator: o.accelerator, maxHours: o.maxHours });
}

/** A file in a folder the person authorised, like for every file BitPull sends anywhere; links are followed first. */
async function ownFile(cfg: Config, path: string): Promise<string> {
  if (!isAbsolute(path)) throw new ToolError("kaggle_file_not_found");
  const { realpath } = await import("node:fs/promises");
  const real = await realpath(path).catch(() => null);
  if (!real || !(await stat(real)).isFile()) throw new ToolError("kaggle_file_not_found");
  if (!(await authorisedFolder(cfg, dirname(real)))) throw new ToolError("kaggle_folder");
  const name = basename(real);
  if (/^\.env(\.|$)|\.(pem|key|p12|pfx)$|^id_(rsa|ed25519)/i.test(name)) throw new ToolError("kaggle_secret_file");
  return real;
}
