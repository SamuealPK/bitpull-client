// Builds the agent as one executable (Node single executable application) for the desktop app.
// Usage: BITPULL_COORDINATOR=https://... node apps/agent/build.mjs [target-triple]
import { execFileSync } from "node:child_process";
import { optionalNatives } from "./bundle-plugins.mjs";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
mkdirSync(dist, { recursive: true });

const coordinator = process.env.BITPULL_COORDINATOR ?? "http://localhost:8790";

/**
 * The files the dashboard serves besides its main page: the projects page and the Monaco editor. Monaco's
 * own folder of AMD language services is a duplicate of what its "assets" folder already has, and only
 * the editor's translations for our languages are kept.
 */
const MONACO_LANGS = new Set(["de", "es", "fr", "it", "ru", "zh-cn", "pt-br"]);
function uiFiles() {
  const out = ["ide.html", "ide.js", "ide.css"].map((f) => [f, join(here, "ui", f)]);
  const vs = join(dirname(dirname(createRequire(import.meta.url).resolve("monaco-editor"))), "vs");
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (r !== "language") walk(join(dir, e.name), r);
      } else if (!r.endsWith(".d.ts") && !r.endsWith(".map") && !(r.startsWith("nls/lang/") && !MONACO_LANGS.has(e.name.replace(/\.js$/, "")))) {
        out.push([`monaco/vs/${r}`, join(dir, e.name)]);
      }
    }
  };
  walk(vs, "");
  // The terminal and its component, served the same way.
  out.push(["terminal.js", join(here, "ui", "terminal.js")]);
  out.push(["ide-terminal.js", join(here, "ui", "ide-terminal.js")]);
  // Dropping on the window and the quick commands of the composers, shared by the dashboard and Projects.
  out.push(["drop.js", join(here, "ui", "drop.js")]);
  out.push(["quick.js", join(here, "ui", "quick.js")]);
  // The chat's microphone and spoken conversation.
  out.push(["voice.js", join(here, "ui", "voice.js")]);
  // The script the preview's proxy adds to the pages of a site under development.
  out.push(["preview-inject.js", join(here, "ui", "preview-inject.js")]);
  // File icon themes (Seti, VS Code's, MIT) and VS Code's codicons for the arrows, with their licences.
  out.push(["icon-theme.js", join(here, "ui", "icon-theme.js")]);
  const themes = join(here, "ui", "icon-themes");
  const walkThemes = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkThemes(join(dir, e.name), r);
      else out.push([`icon-themes/${r}`, join(dir, e.name)]);
    }
  };
  walkThemes(themes, "");
  for (const [rel, mod] of [["vendor/xterm.mjs", "@xterm/xterm/lib/xterm.mjs"], ["vendor/xterm.css", "@xterm/xterm/css/xterm.css"], ["vendor/addon-fit.mjs", "@xterm/addon-fit/lib/addon-fit.mjs"], ["vendor/addon-webgl.mjs", "@xterm/addon-webgl/lib/addon-webgl.mjs"], ["vendor/vscode-textmate.js", "vscode-textmate/release/main.js"], ["vendor/vscode-oniguruma.js", "vscode-oniguruma/release/main.js"], ["vendor/onig.wasm", "vscode-oniguruma/release/onig.wasm"], ["vendor/html-to-image.js", "html-to-image/dist/html-to-image.js"]]) {
    out.push([rel, createRequire(import.meta.url).resolve(mod)]);
  }
  return out;
}
const files = uiFiles();
console.log(`Dashboard files: ${files.length}, ${(files.reduce((n, [, p]) => n + statSync(p).size, 0) / 1e6).toFixed(1)} MB`);
const require = createRequire(import.meta.url);
// The app version (set from the release tag in CI) is shown in the dashboard.
const version = process.env.BITPULL_NPM_VERSION ?? JSON.parse(readFileSync(join(here, "../desktop/src-tauri/tauri.conf.json"), "utf8")).version;
await build({
  entryPoints: [join(here, "src/cli.ts")],
  outfile: join(dist, "bitpull-agent.cjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  plugins: [optionalNatives],
  // Native: loaded at run time from the app's own folder (desktop) or from npm (npx bitpull).
  external: ["node-pty"],
  define: {
    __BITPULL_COORDINATOR__: JSON.stringify(coordinator),
    __BITPULL_VERSION__: JSON.stringify(version),
    __BITPULL_UI__: JSON.stringify(readFileSync(join(here, "ui/index.html"), "utf8")),
    __BITPULL_UI_I18N__: JSON.stringify(
      Object.fromEntries(
        readdirSync(join(here, "ui/i18n"))
          .filter((f) => f.endsWith(".json"))
          .map((f) => [f.slice(0, -5), JSON.parse(readFileSync(join(here, "ui/i18n", f), "utf8"))]),
      ),
    ),
    "import.meta.url": "__bitpull_import_meta_url",
  },
  banner: { js: "const __bitpull_import_meta_url = require('url').pathToFileURL(__filename).href;" },
  logLevel: "warning",
});
console.log(`Bundled agent (coordinator ${coordinator})`);

// "--npm": the same bundle as the npm package "bitpull" (npx -y bitpull mcp), for AI tools and the
// official MCP registry. Needs only Node.js 20+.
if (process.argv.includes("--npm")) {
  const out = join(here, "npm-dist");
  mkdirSync(out, { recursive: true });
  const npmVersion = version;
  const bundle = readFileSync(join(dist, "bitpull-agent.cjs"), "utf8").replace(/^#![^\n]*\n/, "");
  writeFileSync(join(out, "bitpull.cjs"), "#!/usr/bin/env node\n" + bundle);
  chmodSync(join(out, "bitpull.cjs"), 0o755);
  writeFileSync(
    join(out, "package.json"),
    JSON.stringify(
      {
        name: "bitpull",
        version: npmVersion,
        description: "BitPull (bitpull.cloud): share signed, AI-readable code, computing power and open AI models with AI tools through MCP. CLI and MCP server.",
        mcpName: "io.github.SamuealPK/bitpull",
        bin: { bitpull: "bitpull.cjs" },
        files: ["bitpull.cjs", "README.md", "ui"],
        engines: { node: ">=20" },
        homepage: "https://bitpull.cloud",
        repository: { type: "git", url: "git+https://github.com/SamuealPK/bitpull-releases.git" },
        keywords: ["bitpull", "bitpull.cloud", "mcp", "mcp-server", "ai", "claude", "codex", "cursor", "compute", "distributed-computing", "gpu-sharing", "ollama", "open-models", "code-search"],
        license: "UNLICENSED",
      },
      null,
      2,
    ) + "\n",
  );
  writeFileSync(join(out, "README.md"), readFileSync(join(here, "npm-README.md"), "utf8"));
  for (const [rel, src] of files) {
    mkdirSync(dirname(join(out, "ui", rel)), { recursive: true });
    copyFileSync(src, join(out, "ui", rel));
  }
  console.log(`npm package ready in ${out} (version ${npmVersion}). Publish with: cd ${out} && npm publish`);
  process.exit(0);
}

const triple =
  process.argv[2] ??
  execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/host: (\S+)/)?.[1] ??
  `${process.arch}-${process.platform}`;
const exe = join(dist, `bitpull-agent-${triple}${process.platform === "win32" ? ".exe" : ""}`);

// The dashboard's files travel inside the executable (Node 20.12 or newer reads them with node:sea).
const assets = Object.fromEntries(files.map(([rel, src]) => [`ui/${rel}`, src]));
writeFileSync(join(dist, "sea-config.json"), JSON.stringify({ main: join(dist, "bitpull-agent.cjs"), output: join(dist, "sea-prep.blob"), disableExperimentalSEAWarning: true, assets }));
execFileSync(process.execPath, ["--experimental-sea-config", join(dist, "sea-config.json")], { stdio: "inherit" });
copyFileSync(process.execPath, exe);
chmodSync(exe, 0o755);
if (process.platform === "darwin") execFileSync("codesign", ["--remove-signature", exe]);
const postject = ["postject", exe, "NODE_SEA_BLOB", join(dist, "sea-prep.blob"), "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"];
if (process.platform === "darwin") postject.push("--macho-segment-name", "NODE_SEA");
execFileSync("npx", postject, { stdio: "inherit", shell: process.platform === "win32" });
if (process.platform === "darwin") execFileSync("codesign", ["--sign", "-", exe]);

// The terminal's native component, next to the program in the desktop app (bundle.resources -> pty/).
// Only what this system needs: the scripts, and the native files built or shipped for it.
const ptySrc = dirname(require.resolve("node-pty/package.json"));
const ptyOut = join(dist, "pty", "node-pty");
rmSync(join(dist, "pty"), { recursive: true, force: true });
mkdirSync(ptyOut, { recursive: true });
copyFileSync(join(ptySrc, "package.json"), join(ptyOut, "package.json"));
copyFileSync(join(ptySrc, "LICENSE"), join(ptyOut, "LICENSE"));
cpSync(join(ptySrc, "lib"), join(ptyOut, "lib"), { recursive: true, filter: (f) => statSync(f).isDirectory() || (f.endsWith(".js") && !f.endsWith(".test.js")) });
let natives = 0;
for (const dir of ["build/Release", `prebuilds/${process.platform}-${process.arch}`]) {
  const from = join(ptySrc, dir);
  if (!existsSync(from)) continue;
  // Only what runs: no debug symbols or build leftovers.
  cpSync(from, join(ptyOut, dir), { recursive: true, filter: (f) => statSync(f).isDirectory() ? !/[\\/]obj(\.target)?$|[\\/]\.deps$/.test(f) : !/\.(pdb|o|a|lib|exp|ilk|d|mk|stamp)$/.test(f) });
  const helper = join(ptyOut, dir, "spawn-helper");
  if (existsSync(helper)) chmodSync(helper, 0o755);
  natives++;
}
if (!natives) throw new Error("node-pty has no native files for this system: the terminal would not work");
console.log(`Terminal component copied to ${ptyOut}`);

// The desktop app picks the sidecar up from here.
const sidecarDir = join(here, "..", "desktop", "src-tauri", "binaries");
mkdirSync(sidecarDir, { recursive: true });
copyFileSync(exe, join(sidecarDir, exe.split(/[\\/]/).pop()));
console.log(`Built ${exe}`);
