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
  // The language servers' side of the editor.
  out.push(["ide-lsp.js", join(here, "ui", "ide-lsp.js")]);
  // BitPull's extension inside the real VS Code (VSCodium) of Projects.
  for (const f of ["package.json", "extension.js"]) out.push([`vscode-bridge/${f}`, join(here, "ui", "vscode-bridge", f)]);
  // Dropping on the window and the quick commands of the composers, shared by the dashboard and Projects.
  out.push(["drop.js", join(here, "ui", "drop.js")]);
  out.push(["quick.js", join(here, "ui", "quick.js")]);
  // The model picker of the chats and of Projects.
  out.push(["modelpicker.js", join(here, "ui", "modelpicker.js")]);
  // The cover shown when the account is not confirmed (nothing closes under it).
  out.push(["account-guard.js", join(here, "ui", "account-guard.js")]);
  out.push(["rating.js", join(here, "ui", "rating.js")]);
  // The official logos of the connectors (simple-icons and gilbarbara/logos, CC0; scripts/gen-brand-icons.mjs).
  out.push(["brand-icons.js", join(here, "ui", "brand-icons.js")]);
  out.push(["brand-icons.css", join(here, "ui", "brand-icons.css")]);
  // Volo's circle on Windows and Linux.
  out.push(["circle.html", join(here, "ui", "circle.html")]);
  // The chat's microphone and spoken conversation.
  // The chat's connected apps.
  out.push(["chatapps.js", join(here, "ui", "chatapps.js")]);
  out.push(["voice.js", join(here, "ui", "voice.js")]);
  // The skills that come with the app (copied to ~/.bitpull/skills the first time, then the person's).
  for (const e of readdirSync(join(here, "ui", "bundled-skills"), { withFileTypes: true })) {
    if (e.isDirectory()) out.push([`bundled-skills/${e.name}/SKILL.md`, join(here, "ui", "bundled-skills", e.name, "SKILL.md")]);
  }
  out.push(["bundled-skills/index.json", join(here, "ui", "bundled-skills", "index.json")]);
  // BitPull's tested Blender helpers, copied into every video folder as src/bitpull_film (2026-12-09).
  for (const f of readdirSync(join(here, "ui", "film-lib", "bitpull_film"))) {
    if (/\.(py|md)$/.test(f)) out.push([`film-lib/bitpull_film/${f}`, join(here, "ui", "film-lib", "bitpull_film", f)]);
  }
  out.push(["film-lib/bitpull_film/tests/test_bitpull_film.py", join(here, "ui", "film-lib", "bitpull_film", "tests", "test_bitpull_film.py")]);
  // The Skills page.
  out.push(["skills.js", join(here, "ui", "skills.js")]);
  out.push(["assets.js", join(here, "ui", "assets.js")]);
  out.push(["videostudio.js", join(here, "ui", "videostudio.js")]);
  out.push(["videolive.js", join(here, "ui", "videolive.js")]);
  // The Models tab.
  out.push(["modellab.js", join(here, "ui", "modellab.js")]);
  out.push(["kagglepanel.js", join(here, "ui", "kagglepanel.js")]);
  // The computer's files and the copy/paste sheet for a phone.
  out.push(["pcfiles.js", join(here, "ui", "pcfiles.js")]);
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
// BitPull's browser extension, loaded by hand into Chrome / Edge / Brave until it is in their stores.
const extDir = join(here, "browser-extension");
const extFiles = [];
(function walk(d, rel) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, rel ? `${rel}/${n}` : n);
    else extFiles.push([rel ? `${rel}/${n}` : n, p]);
  }
})(extDir, "");
/** The extension's manifest with this release's version (Chrome takes only numbers: "0.1.61"). */
function extManifest(v) {
  const m = JSON.parse(readFileSync(join(extDir, "manifest.json"), "utf8"));
  const clean = String(v).replace(/[^0-9.].*$/, "");
  if (/^\d+(\.\d+){0,3}$/.test(clean)) m.version = clean;
  return JSON.stringify(m, null, 2) + "\n";
}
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
        description: "BitPull (bitpull.cloud) CLI and MCP server: AI code editor agent, site builder with live preview, open AI models on your computers, shared code.",
        mcpName: "io.github.SamuealPK/bitpull",
        bin: { bitpull: "bitpull.cjs" },
        files: ["bitpull.cjs", "README.md", "ui", "browser-extension"],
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
  rmSync(join(out, "browser-extension"), { recursive: true, force: true });
  cpSync(extDir, join(out, "browser-extension"), { recursive: true });
  writeFileSync(join(out, "browser-extension", "manifest.json"), extManifest(npmVersion));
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
for (const [rel, src] of extFiles) assets[`browser-extension/${rel}`] = src;
// The extension carries the app's version, so the person (and the app) can tell an old copy.
writeFileSync(join(dist, "browser-extension-manifest.json"), extManifest(version));
assets["browser-extension/manifest.json"] = join(dist, "browser-extension-manifest.json");
writeFileSync(join(dist, "browser-extension-files.json"), JSON.stringify({ version, files: extFiles.map(([rel]) => rel) }));
assets["browser-extension/.files"] = join(dist, "browser-extension-files.json");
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
