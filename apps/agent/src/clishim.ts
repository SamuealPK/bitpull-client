import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";

/**
 * "bitpull" in the app's own terminal, with nothing to install: a small launcher in ~/.bitpull/bin that
 * starts this same program, put first in that terminal's PATH. Nothing else on the system changes.
 */
export function cliCommand(): string[] {
  // The app's agent (a single file) or a packaged binary: itself.
  if (/bitpull-agent(\.exe)?$/i.test(process.execPath) || !process.argv[1]) return [process.execPath];
  // Node with a script (npm package, or the repository while developing), with the same loader flags.
  return [process.execPath, ...process.execArgv.filter((a) => !/^--inspect/.test(a)), process.argv[1]];
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const cmdQuote = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Writes the launcher when it is missing or points somewhere else; returns its folder. */
export async function ensureCliShim(os = process.platform, home = bitpullHome(), command = cliCommand()): Promise<string> {
  const dir = join(home, "bin");
  await mkdir(dir, { recursive: true });
  const [file, text] =
    os === "win32"
      ? [join(dir, "bitpull.cmd"), `@echo off\r\n${command.map(cmdQuote).join(" ")} %*\r\n`]
      : [join(dir, "bitpull"), `#!/bin/sh\n# Made by the BitPull app for its own terminal.\nexec ${command.map(shQuote).join(" ")} "$@"\n`];
  if ((await readFile(file, "utf8").catch(() => "")) !== text) {
    await writeFile(file, text);
    if (os !== "win32") await chmod(file, 0o755);
  }
  return dir;
}
