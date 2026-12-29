import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";
import type { GpuInfo } from "./hardware.js";
import { ensureUv, hfToken, LAB_PYTHON, type LabTask, runLogged, say, uvEnv } from "./modellab.js";

/**
 * Training with Unsloth (2026-12-29, owner: "why only NVIDIA?"): its core library (Apache-2.0, from PyPI, unchanged) on
 * NVIDIA, AMD and Intel graphics cards, on Windows and Linux. Before, AMD and Intel cards trained on the processor.
 * Macs keep Soup's MLX, already on their graphics. It has an environment of its own; when it cannot be installed or a
 * model is not supported, BitPull goes on with the way it used before (trainHere).
 */
export const UNSLOTH_VERSION = "2026.12.17";
export type Card = { maker: "nvidia" | "amd" | "intel"; name: string; vramMb?: number; /** Which PyTorch, as Unsloth's guides say for this card. */ torch: string[] };

const PLAIN = ["torch<2.15", "torchvision"];
/**
 * AMD's own PyTorch with the card's part (checked on 2026-12-29: every one exists for Linux and Windows). ROCm 7.14,
 * which the 4-bit library knows; on Windows 7.14.0, because Unsloth's installer reports a fault in 7.14.1 there. uv 0.14
 * and newer refuse these files: BitPull's is 0.13.
 */
function amdTorch(name: string, os: NodeJS.Platform): string[] | null {
  const n = name.toLowerCase();
  const chips = /rx\s*90[67]0|r9700/.test(n) ? [1200, 1201]
    : /ryzen ai max|80[56]0s/.test(n) ? [1151] : /8[89]0m/.test(n) ? [1150] : /8[46]0m/.test(n) ? [1152]
    : /rx\s*7[6789]\d0|w7[5-9]\d0/.test(n) ? [1100, 1101, 1102] : /rx\s*6[6-9]\d0|w6[6-9]\d0/.test(n) ? [1030, 1031, 1032] : null;
  if (!chips) return null;
  const rocm = os === "win32" ? "rocm7.14.0" : "rocm7.14.1";
  return [`torch[${chips.map((c) => `device-gfx${c}`).join(",")}]==2.11.0+${rocm}`, `torchvision==0.26.0+${rocm}`, "--index-url", "https://repo.amd.com/rocm/whl-multi-arch/"];
}

/** The card that trains here with Unsloth, or null: Macs, no card, or one it does not support. */
export function trainingCard(gpus: GpuInfo[], os = process.platform, arch = process.arch): Card | null {
  if (os === "darwin" || arch !== "x64") return null;
  const cards = gpus.flatMap((g): Card[] => {
    // Windows says at most 4 GB for these cards, whatever they have: then the training program looks by itself.
    const vramMb = os === "win32" && !/nvidia|geforce/i.test(g.name) && (g.memoryMb ?? 0) <= 4096 ? undefined : g.memoryMb;
    if (/nvidia|geforce|rtx|gtx|quadro|tesla/i.test(g.name)) return [{ maker: "nvidia", name: g.name, vramMb, torch: [...PLAIN, "--torch-backend", "auto"]}];
    const amd = /amd|radeon|ryzen/i.test(g.name) ? amdTorch(g.name, os) : null;
    if (amd) return [{ maker: "amd", name: g.name, vramMb, torch: amd}];
    if (/intel.*(arc|data center gpu)/i.test(g.name)) return [{ maker: "intel", name: g.name, vramMb, torch: ["torch>=2.12,<2.13", "torchvision", "--index-url", "https://download.pytorch.org/whl/xpu"]}];
    return [];
  });
  const rank = { nvidia: 0, amd: 1, intel: 2 };
  return cards.sort((a, b) => rank[a.maker] - rank[b.maker] || (b.vramMb ?? 0) - (a.vramMb ?? 0))[0] ?? null;
}

/** How the base goes on the card: whole, in 4 bits, or not at all. bytes: its files, in 16 bits. */
export function loadFor(bytes: number, vramMb: number | undefined): "16bit" | "4bit" | null {
  if (!vramMb) return "4bit";
  const room = vramMb * 1024 * 1024;
  if (bytes * 1.15 + 3e9 <= room) return "16bit";
  return bytes * 0.32 + 2.5e9 <= room ? "4bit" : null;
}

const env = () => join(bitpullHome(), "runtimes", "unsloth");
const python = () => join(env(), "venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
const mark = () => join(env(), `unsloth-${UNSLOTH_VERSION}.json`);
/** What happened the last time: a card it could not install for is not tried again on the same day. */
export async function unslothState(card: Card): Promise<"ready" | "failed" | "new"> {
  const s = await readFile(mark(), "utf8").then((x) => JSON.parse(x) as { card: string; ok: boolean; at?: number }, () => null);
  if (!s || s.card !== card.name) return "new";
  return s.ok && existsSync(python()) ? "ready" : s.ok || Date.now() - (s.at ?? 0) > 86_400_000 ? "new" : "failed";
}

async function ensureUnsloth(card: Card, t: LabTask) {
  if ((await unslothState(card)) === "ready") return;
  await mkdir(env(), { recursive: true });
  const uv = await ensureUv(t);
  const pip = (args: string[]) => runLogged(uv, ["pip", "install", "--python", python(), ...args], env(), (l) => say(t, l), uvEnv(), () => !!t.stop);
  try {
    say(t, `Installing Unsloth ${UNSLOTH_VERSION} for ${card.name}: once, a few GB…`);
    await runLogged(uv, ["venv", "--clear", "--python", LAB_PYTHON, join(env(), "venv")], env(), () => undefined, uvEnv());
    await pip(card.torch);
    // The card's own PyTorch is already there and stays: nothing here asks for a newer one.
    // The 4-bit library: Unsloth asks for it by itself only outside Windows.
    await pip([`unsloth==${UNSLOTH_VERSION}`, "bitsandbytes>=0.51.0", ...(card.maker === "nvidia" ? ["--torch-backend", "auto"] : [])]);
    await runLogged(python(), ["-c", "import torch; x = torch.cuda.is_available() or (hasattr(torch, 'xpu') and torch.xpu.is_available()); print('card seen:', x); raise SystemExit(0 if x else 'the card is not seen by PyTorch')"], env(), (l) => say(t, l));
    await writeFile(mark(), JSON.stringify({ card: card.name, ok: true }));
  } catch (err) {
    if (!t.stop) {
      await rm(join(env(), "venv"), { recursive: true, force: true }).catch(() => undefined);
      await writeFile(mark(), JSON.stringify({ card: card.name, ok: false, at: Date.now() }));
    }
    throw err;
  }
}

/** Data as rows of text in the model's own way of talking, LoRA, and the full weights with what was learned. */
export const UNSLOTH_SCRIPT = `import json, sys

ROLES = {"human": "user", "gpt": "assistant", "user": "user", "assistant": "assistant", "system": "system"}

def messages_of(row):
    """Chat rows of any usual shape, or None for a plain text."""
    if isinstance(row.get("messages"), list):
        return [{"role": m["role"], "content": str(m["content"])} for m in row["messages"]]
    if isinstance(row.get("conversations"), list):
        return [{"role": ROLES.get(m.get("from") or m.get("role"), "user"), "content": str(m.get("value") or m.get("content") or "")} for m in row["conversations"]]
    if "instruction" in row and "output" in row:
        ask = str(row["instruction"]) + ("\\n" + str(row["input"]) if row.get("input") else "")
        return [{"role": "user", "content": ask}, {"role": "assistant", "content": str(row["output"])}]
    answer = row.get("completion", row.get("response"))
    if "prompt" in row and answer is not None:
        return [{"role": "user", "content": str(row["prompt"])}, {"role": "assistant", "content": str(answer)}]
    if "text" in row:
        return None
    raise SystemExit("these rows are not examples: " + ", ".join(list(row)[:6]))

def text_of(row, tokenizer):
    end = getattr(tokenizer, "eos_token", None) or ""
    messages = messages_of(row)
    if messages is None:
        return str(row["text"]) + end
    if getattr(tokenizer, "chat_template", None):
        return tokenizer.apply_chat_template(messages, tokenize=False)
    return "\\n".join(m["role"] + ": " + m["content"] for m in messages) + end

def load_for(size, room):
    """The base whole when the card's real memory holds it, otherwise in 4 bits."""
    if size * 1.15 + 3e9 <= room:
        return "16bit"
    if size * 0.32 + 2.5e9 <= room:
        return "4bit"
    raise SystemExit("this model does not fit in the card's memory (%.1f GB)" % (room / 1e9))

def main(o):
    import torch
    from unsloth import FastLanguageModel
    from datasets import Dataset
    from trl import SFTConfig, SFTTrainer
    if not o["load"]:
        card = torch.cuda if torch.cuda.is_available() else torch.xpu
        o["load"] = load_for(o["bytes"], card.get_device_properties(0).total_memory)
    print("BITPULL loading in " + o["load"], flush=True)
    model, tokenizer = FastLanguageModel.from_pretrained(model_name=o["base"], max_seq_length=2048, load_in_4bit=o["load"] == "4bit", dtype=None)
    model = FastLanguageModel.get_peft_model(model, r=16, lora_alpha=32, lora_dropout=0, bias="none", use_gradient_checkpointing="unsloth", random_state=3407)
    with open(o["data"], encoding="utf-8") as f:
        rows = [json.loads(line) for line in f if line.strip()]
    data = Dataset.from_list([{"text": text_of(r, getattr(tokenizer, "tokenizer", tokenizer))} for r in rows])
    SFTTrainer(model=model, processing_class=tokenizer, train_dataset=data, args=SFTConfig(
        output_dir=o["work"], dataset_text_field="text", per_device_train_batch_size=2, gradient_accumulation_steps=4,
        num_train_epochs=o["epochs"], learning_rate=2e-4, warmup_steps=5, logging_steps=1, save_strategy="no",
        report_to="none", seed=3407, dataset_num_proc=1)).train()
    print("BITPULL merging", flush=True)
    model.save_pretrained_merged(o["out"], tokenizer, save_method="merged_16bit")
    print("BITPULL done", flush=True)

if __name__ == "__main__":
    with open(sys.argv[1], encoding="utf-8") as f:
        main(json.load(f))
`;

/** Trains and leaves the full weights in \`out\`. Throws when it cannot: the caller goes on in the other way. */
export async function trainWithUnsloth(o: { card: Card; base: string; data: string; epochs: number; load: "16bit" | "4bit" | null; bytes: number; dir: string; out: string }, t: LabTask) {
  await ensureUnsloth(o.card, t);
  t.progress = 10;
  const script = join(o.dir, "unsloth_train.py"), cfg = join(o.dir, "unsloth.json");
  await writeFile(script, UNSLOTH_SCRIPT);
  await writeFile(cfg, JSON.stringify({ base: o.base, data: o.data, epochs: Math.max(1, Math.min(20, Math.round(o.epochs))), load: o.load, bytes: o.bytes, work: join(o.dir, "unsloth-work"), out: o.out }));
  say(t, `Training with Unsloth on ${o.card.name}…`);
  const token = await hfToken();
  try {
    await runLogged(python(), [script, cfg], o.dir, (l) => {
      if (/loss|epoch|step|error|warn|BITPULL/i.test(l)) say(t, l);
      const pct = /(\d{1,3})%\|/.exec(l);
      if (pct) t.progress = Math.max(t.progress, 10 + Math.round(Number(pct[1]) * 0.65));
    }, { PYTHONUNBUFFERED: "1", PYTHONUTF8: "1", UNSLOTH_DISABLE_STATISTICS: "1", ...(token ? { HF_TOKEN: token } : {}) }, () => !!t.stop);
  } finally {
    await rm(join(o.dir, "unsloth-work"), { recursive: true, force: true }).catch(() => undefined);
  }
}
