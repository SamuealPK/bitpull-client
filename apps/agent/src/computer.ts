import { spawn } from "node:child_process";
import { homedir, platform } from "node:os";
import { maskSecrets } from "@bitpull/core";
import { authorisedFolder, type Config } from "./config.js";
import { ToolError } from "./tools.js";

/** Most a command may run, and most of its output kept for the person and the model. */
const RUN_MS = 120_000;
const OUTPUT_CHARS = 20_000;

/**
 * A command the person confirmed in the chat (owner's request, 2026-11-28: "if I give it permission, the AI
 * should be able to do it", as Claude's app does). It runs in an authorised folder, or in the home folder;
 * secrets in its output are masked before anyone sees it; it stops after two minutes.
 */
export async function runCommand(cfg: Config, o: { command: string; folder?: string }): Promise<{ exitCode: number | null; output: string; timedOut: boolean; folder: string }> {
  const command = o.command.trim();
  if (!command) throw new ToolError("command_missing");
  const folder = o.folder ? await authorisedFolder(cfg, o.folder) : homedir();
  if (!folder) throw new ToolError("folder_not_authorised");
  const win = platform() === "win32";
  const shell = win ? process.env.ComSpec ?? "cmd.exe" : process.env.SHELL || "/bin/sh";
  const args = win ? ["/d", "/s", "/c", command] : ["-lc", command];
  return new Promise((resolve) => {
    let out = "";
    let timedOut = false;
    const child = spawn(shell, args, { cwd: folder, env: process.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const take = (d: Buffer) => {
      if (out.length < OUTPUT_CHARS * 2) out += d.toString("utf8");
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, RUN_MS);
    const done = (exitCode: number | null) => {
      clearTimeout(timer);
      const text = out.length > OUTPUT_CHARS ? `${out.slice(0, OUTPUT_CHARS / 2)}\n…\n${out.slice(-OUTPUT_CHARS / 2)}` : out;
      resolve({ exitCode, output: maskSecrets(text), timedOut, folder });
    };
    child.on("error", (err) => {
      out += String(err.message);
      done(null);
    });
    child.on("close", (code) => done(code));
  });
}
