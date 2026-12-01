import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { platform } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bitpullHome } from "./config.js";
import { safeAssetPath, seaModule } from "./uiassets.js";

/**
 * Where BitPull's browser extension is on this computer, to load it by hand until it is in the stores. In
 * the repository and the npm package it is a folder next to the program; inside the desktop app it travels
 * in the executable and is written out to ~/.bitpull/browser-extension (again when the app changes).
 */
export function extensionFolder(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, "browser-extension"), join(here, "..", "browser-extension")]) if (existsSync(join(p, "manifest.json"))) return p;
  const sea = seaModule();
  if (!sea) return null;
  try {
    const list = JSON.parse(Buffer.from(sea.getAsset("browser-extension/.files")).toString("utf8")) as { version: string; files: string[] };
    const out = join(bitpullHome(), "browser-extension");
    const mark = join(out, ".version");
    if (existsSync(mark) && readFileSync(mark, "utf8") === list.version) return out;
    for (const rel of list.files) {
      if (!safeAssetPath(rel)) continue;
      mkdirSync(dirname(join(out, rel)), { recursive: true });
      writeFileSync(join(out, rel), Buffer.from(sea.getAsset(`browser-extension/${rel}`)));
    }
    writeFileSync(mark, list.version);
    return out;
  } catch {
    return null;
  }
}

/** Shows the extension's folder in Finder / Explorer / the file manager, to load it in the browser by hand. */
export function showExtensionFolder(): { folder: string | null } {
  const folder = extensionFolder();
  if (!folder) return { folder: null };
  const os = platform();
  const [cmd, args] = os === "darwin" ? ["open", [folder]] : os === "win32" ? ["explorer.exe", [folder]] : ["xdg-open", [folder]];
  spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => undefined).unref();
  return { folder };
}
