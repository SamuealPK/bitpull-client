import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

/** "bitpull kaggle …": the person's own Kaggle account, through the BitPull app (it follows the work and saves it). */
export const KAGGLE_USAGE = `Usage:
  bitpull kaggle                                free hours left this week and your work there
  bitpull kaggle connect                        paste your token (kaggle.com/settings/api)
  bitpull kaggle use <user>                     which account to use, when you connected more than one
  bitpull kaggle disconnect                     forget the account in use
  bitpull kaggle run <script.py> [files…] [--packages "a b"] [--tpu|--cpu] [--hours n] [--for-ai]
                                                (--for-ai: a script with Blender, for data science or AI; Kaggle's rules leave out other rendering)
  bitpull kaggle ask <questions.txt> [--model owner/name]
  bitpull kaggle transcribe <audio or video files…>
  bitpull kaggle images <descriptions.txt>
  bitpull kaggle stop <id>`;

const RULES = `Kaggle's rules (https://www.kaggle.com/terms): one account per person, only your own personal, non-commercial work.
Work starts and ends (12 hours at most); Kaggle can read what you send. BitPull removes it from Kaggle at the end.`;

type Api = (path: string, body?: unknown) => Promise<any>;

/** A question answered in the terminal; the token is never shown while it is typed. */
function question(text: string, hidden = false): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: !!process.stdin.isTTY });
  return new Promise((ok) => {
    rl.question(text, (a) => {
      rl.close();
      if (hidden) process.stderr.write("\n");
      ok(a.trim());
    });
    if (hidden) (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
  });
}

export async function kaggleCommand(args: string[], api: Api, ask = question, print: (s: string) => void = console.log): Promise<void> {
  const [what, ...more] = args;
  const option = (name: string) => {
    const i = more.indexOf(name);
    return i >= 0 ? more.splice(i, 2)[1] : undefined;
  };
  const flag = (name: string) => {
    const i = more.indexOf(name);
    if (i >= 0) more.splice(i, 1);
    return i >= 0;
  };
  if (!what || what === "status") {
    const k = await api("/api/kaggle");
    if (!k.connected) return print(`No Kaggle account connected: bitpull kaggle connect\n${RULES}`);
    print(`Connected as ${k.user}.${k.quota?.gpu ? ` Free hours left this week: graphics cards ${k.quota.gpu.left} of ${k.quota.gpu.total}${k.quota.tpu ? `, TPU ${k.quota.tpu.left} of ${k.quota.tpu.total}` : ""}.` : ""}`);
    if (k.users?.length > 1) print(`Accounts: ${k.users.map((u: string) => (u === k.user ? `${u} (in use)` : u)).join(", ")} — change with: bitpull kaggle use <user>`);
    for (const r of k.runs.slice(0, 15)) print(`${r.id}  ${r.state.padEnd(9)} ${r.kind.padEnd(10)} ${r.title.slice(0, 50)}${r.state === "done" ? `  → ${r.folder}` : ""}${r.state === "failed" ? `\n    ${(await (await import("./kaggle.js")).kaggleHelp(r.error ?? "")) ?? ""}\n    (${r.error})` : ""}`);
    return;
  }
  if (what === "connect") {
    print(RULES);
    if (!/^y(es)?$/i.test(await ask("I will use it only for my own, non-commercial work (yes/no): "))) return print("Not connected.");
    const here = (await api("/api/kaggle")).found && /^y(es)?$/i.test(await ask("There is a Kaggle token on this computer already. Use it? (yes/no): "));
    if (!here) print("1. Open https://www.kaggle.com/settings and verify your phone\n2. Under API press \"Generate New Token\" and copy it (it starts with KGAT_)\n3. Paste it here and press Enter. Nothing appears while you paste: that is on purpose.");
    const r = await api("/api/kaggle/connect", here ? { found: true, accept: true } : { token: await ask("", true), accept: true });
    await api("/api/kaggle/test", {});
    return print(`Connected as ${r.user}. The token stays on this computer.\nA one-minute test is running on Kaggle (no GPU hours): see how it went with "bitpull kaggle".`);
  }
  if (what === "use" && more[0]) {
    const r = await api("/api/kaggle/use", { user: more[0] });
    return print(`New work goes to ${r.user}.`);
  }
  if (what === "disconnect") {
    await api("/api/kaggle/disconnect", {});
    return print("Disconnected. You can also delete the token on kaggle.com/settings/api.");
  }
  if (what === "stop" && more[0]) {
    await api("/api/kaggle/stop", { id: more[0] });
    return print("Stopped and removed from Kaggle.");
  }
  let body: Record<string, unknown> | null = null;
  if (what === "run") {
    const packages = option("--packages")?.split(/[\s,]+/).filter(Boolean);
    const hours = option("--hours");
    const aiPurpose = flag("--for-ai") || undefined;
    const accelerator = flag("--tpu") ? "tpu" : flag("--cpu") ? "cpu" : undefined;
    const [script, ...files] = more;
    if (script) body = { kind: "script", script: resolve(script), files: files.map((f) => resolve(f)), packages, accelerator, aiPurpose, maxHours: hours ? Number(hours) : undefined };
  } else if (what === "transcribe" && more.length) body = { kind: "transcribe", files: more.map((f) => resolve(f)) };
  else if (what === "ask" || what === "images") {
    const model = option("--model");
    if (more[0]) body = { kind: what, text: await readFile(resolve(more[0]), "utf8"), ...(model ? { model } : {}) };
  }
  if (!body) throw new Error(KAGGLE_USAGE);
  const run = await api("/api/kaggle/run", body);
  print(`Sent to your Kaggle account: ${run.id}. Results will be in ${run.folder}\nFollow it with: bitpull kaggle`);
}
