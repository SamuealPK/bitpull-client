// BitPull's extension inside VSCodium: the link between the editor and the BitPull app on this computer.
// It speaks only to the app's own server (BITPULL_BRIDGE_URL, 127.0.0.1) with a token of its own that the
// app gives when it starts VSCodium. Nothing here reaches the internet.
"use strict";
const vscode = require("vscode");

const BASE = process.env.BITPULL_BRIDGE_URL || "";
const TOKEN = process.env.BITPULL_BRIDGE_TOKEN || "";
const FOLDER_KEY = "bitpull.folder";
let stopped = false;
let out = null;
/** BitPull's line in VS Code's Output panel: what the bridge could not do, for whoever looks. */
function log(what, err) {
  if (!out) out = vscode.window.createOutputChannel("BitPull");
  out.appendLine(`${new Date().toISOString()} ${what}${err ? `: ${err && err.message ? err.message : err}` : ""}`);
}

async function call(path, body) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-bitpull-bridge": TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`bitpull ${res.status}`);
  return res.json();
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The project's folder (BitPull opens one folder per window). */
function root() {
  const f = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  return f ? f.uri.fsPath : "";
}
function relOf(uri) {
  const r = root();
  if (!r || uri.scheme !== "file") return null;
  const p = uri.fsPath;
  return p.startsWith(r) ? p.slice(r.length).replace(/^[\\/]/, "").split("\\").join("/") : null;
}
const abs = (folder, rel) => vscode.Uri.joinPath(vscode.Uri.file(folder), ...rel.split("/"));

/** Settings that VS Code keeps only among the person's own (in the window): set once, the person may change them. */
async function ownDefaults(context) {
  // The welcome page stays off even when a language pack or an update changed the defaults.
  const c0 = vscode.workspace.getConfiguration();
  if (c0.get("workbench.startupEditor") !== "none") await c0.update("workbench.startupEditor", "none", vscode.ConfigurationTarget.Global).catch(() => {});
  if (context.globalState.get("bitpull.defaultsSet")) return;
  const cfg = vscode.workspace.getConfiguration();
  if (cfg.get("workbench.startupEditor") !== "none") await cfg.update("workbench.startupEditor", "none", vscode.ConfigurationTarget.Global);
  if (cfg.get("workbench.tips.enabled") !== false) await cfg.update("workbench.tips.enabled", false, vscode.ConfigurationTarget.Global);
  await context.globalState.update("bitpull.defaultsSet", true);
}

/** VS Code's own welcome and walkthrough pages: BitPull shows its own start, so they are closed. */
async function closeWelcome() {
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      // In any language: the welcome page is the one tab with no file, webview or editor input at startup.
      if (!tab.input) await vscode.window.tabGroups.close(tab).catch(() => {});
    }
  }
}

async function apply(cmd) {
  const cfg = vscode.workspace.getConfiguration();
  for (const [k, v] of Object.entries(cmd.settings || {})) {
    try { await cfg.update(k, v, vscode.ConfigurationTarget.Global); } catch { /* a setting this editor does not know */ }
  }
  const keys = await addKeybindings(cmd.keybindings || []).catch((e) => (log("shortcuts", e), 0));
  let ok = 0;
  for (const id of cmd.extensions || []) {
    try { await vscode.commands.executeCommand("workbench.extensions.installExtension", id); ok++; } catch { /* not on Open VSX */ }
  }
  await call("/bridge/applied", { settings: Object.keys(cmd.settings || {}).length, extensions: ok, of: (cmd.extensions || []).length, keybindings: keys }).catch(() => {});
}

/** JSON with comments and trailing commas, as VS Code writes keybindings.json. */
function parseJsonc(text) {
  const noComments = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || "");
  return JSON.parse(noComments.replace(/,(\s*[\]}])/g, "$1") || "[]");
}

/** The person's shortcuts go into VS Code's own keybindings.json (no API for it: the file is edited and saved). */
async function addKeybindings(list) {
  if (!list.length) return 0;
  await vscode.commands.executeCommand("workbench.action.openGlobalKeybindingsFile");
  await sleep(500);
  const ed = vscode.window.activeTextEditor;
  if (!ed || !/keybindings\.json$/.test(ed.document.uri.path)) return 0;
  let now = [];
  try { now = parseJsonc(ed.document.getText()); } catch { return 0; }
  if (!Array.isArray(now)) return 0;
  const seen = new Set(now.map((k) => `${k.key}|${k.command}|${k.when || ""}`));
  const add = list.filter((k) => !seen.has(`${k.key}|${k.command}|${k.when || ""}`));
  if (!add.length) return 0;
  const doc = ed.document;
  const all = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
  await ed.edit((b) => b.replace(all, `${JSON.stringify([...now, ...add], null, 2)}\n`));
  await doc.save();
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  return add.length;
}

/**
 * Files dropped from the desktop (a screenshot, say) on VS Code: their paths go to the terminal in use, as
 * a terminal app types them, for the program running there (an AI in the terminal reads the picture);
 * with no terminal open, the files open in the editor.
 */
async function dropped(paths) {
  const win = process.platform === "win32";
  const quote = (p) => (win ? (/[\s&()^%!;,'`]/.test(p) ? `"${p}"` : p) : String(p).replace(/[^A-Za-z0-9_\-.,:/@+=%]/g, (c) => `\\${c}`));
  const term = vscode.window.activeTerminal;
  if (term) {
    term.show(false);
    term.sendText(paths.map(quote).join(" ") + " ", false);
    return;
  }
  for (const p of paths.slice(0, 10)) await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(p)).catch(() => {});
}

async function run(cmd) {
  if (cmd.type === "open") {
    const doc = await vscode.workspace.openTextDocument(abs(cmd.folder || root(), cmd.path));
    const line = Math.max(0, (cmd.line || 1) - 1);
    await vscode.window.showTextDocument(doc, { preview: false, selection: new vscode.Range(line, 0, line, 0) });
  } else if (cmd.type === "diff") {
    const left = vscode.Uri.from({ scheme: "bitpull-before", path: `/${cmd.path}`, query: `id=${encodeURIComponent(cmd.id)}` });
    await vscode.commands.executeCommand("vscode.diff", left, vscode.Uri.file(cmd.work), cmd.title, { preview: false });
  } else if (cmd.type === "reload") {
    // A file the agent wrote: an open, unchanged copy shows the new text.
    for (const d of vscode.workspace.textDocuments) {
      if (relOf(d.uri) === cmd.path && !d.isDirty) await vscode.commands.executeCommand("workbench.action.files.revert", d.uri).catch(() => {});
    }
  } else if (cmd.type === "apply") {
    await apply(cmd);
  } else if (cmd.type === "theme") {
    await applyTheme(cmd.dark);
  } else if (cmd.type === "drop") {
    await dropped(cmd.paths || []);
  }
}

async function commands() {
  let failures = 0;
  while (!stopped) {
    try {
      // Each project has its own window: only the commands for this one.
      const r = await call(`/bridge/poll?folder=${encodeURIComponent(root())}`);
      failures = 0;
      if (r && r.cmd) await run(r.cmd).catch((e) => console.error("bitpull:", e && e.message));
    } catch (e) {
      // The app is restarting: try again a little later.
      if (!failures) log("waiting for the app", e);
      failures++;
      await sleep(Math.min(30_000, 1000 * failures));
    }
  }
}

function tellActive() {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return;
  const rel = relOf(ed.document.uri);
  if (!rel) return;
  const sel = ed.document.getText(ed.selection);
  call("/bridge/event", { type: "active", path: rel, line: ed.selection.active.line + 1, selection: sel, folder: root() }).catch((e) => log("event", e));
}

function completion() {
  let last = 0;
  return {
    async provideInlineCompletionItems(doc, pos, ctx, token) {
      const rel = relOf(doc.uri);
      if (!rel || !vscode.workspace.getConfiguration("bitpull").get("tabCompletion", true)) return { items: [] };
      const mine = ++last;
      await sleep(ctx.triggerKind === vscode.InlineCompletionTriggerKind.Invoke ? 0 : 280);
      if (mine !== last || token.isCancellationRequested) return { items: [] };
      const at = doc.offsetAt(pos);
      const text = doc.getText();
      try {
        const r = await call("/bridge/complete", { prefix: text.slice(Math.max(0, at - 6000), at), suffix: text.slice(at, at + 2000), path: rel, language: doc.languageId });
        if (!r.text || token.isCancellationRequested) return { items: [] };
        return { items: [new vscode.InlineCompletionItem(r.text, new vscode.Range(pos, pos))] };
      } catch {
        return { items: [] };
      }
    },
  };
}

// ---- words in the person's language, and the AI buttons (with the model chosen in BitPull) ----------------
let words = {};
let chosen = null;
async function loadWords() {
  const r = await call("/bridge/strings").catch(() => null);
  if (r) { words = r.strings || {}; chosen = r.model; if (r.theme) await applyTheme(r.theme.dark).catch(() => {}); }
}

// ---- BitPull's look: the same greys and accent as the rest of the app, in dark and light ----------------
const DARK = "Default Dark Modern";
const LIGHT = "Default Light Modern";
const BITPULL_COLORS = {
  [`[${DARK}]`]: {
    "editor.background": "#181818", "editorGutter.background": "#181818", "sideBar.background": "#181818", "activityBar.background": "#181818",
    "panel.background": "#181818", "terminal.background": "#181818", "editorGroupHeader.tabsBackground": "#141414", "tab.inactiveBackground": "#141414",
    "tab.activeBackground": "#181818", "titleBar.activeBackground": "#141414", "statusBar.background": "#141414", "breadcrumb.background": "#181818",
    "focusBorder": "#4c9dff", "button.background": "#4c9dff", "button.foreground": "#ffffff", "activityBarBadge.background": "#4c9dff",
    "activityBarBadge.foreground": "#ffffff", "progressBar.background": "#4c9dff", "tab.activeBorderTop": "#4c9dff", "textLink.foreground": "#4c9dff",
    // The rest of BitPull 0.1.49's dark (Cursor's): near-black grounds, grey lines, the same text colours.
    "editor.foreground": "#d6d6dd", "foreground": "#d6d6dd", "descriptionForeground": "#a8a8ae", "editorLineNumber.foreground": "#5a5a5f",
    "editorLineNumber.activeForeground": "#d6d6dd", "editor.lineHighlightBackground": "#202020", "editor.lineHighlightBorder": "#202020",
    "editor.selectionBackground": "#2e4a6b", "editorCursor.foreground": "#ffffff", "editorIndentGuide.background1": "#2c2c2c", "editorIndentGuide.activeBackground1": "#4a4a4a",
    "editorWidget.background": "#1c1c1c", "editorSuggestWidget.background": "#1c1c1c", "editorHoverWidget.background": "#1c1c1c", "minimap.background": "#181818",
    "sideBarSectionHeader.background": "#181818", "sideBar.border": "#262626", "activityBar.border": "#262626", "panel.border": "#262626", "editorGroup.border": "#262626",
    "tab.border": "#141414", "titleBar.border": "#262626", "statusBar.border": "#262626", "statusBar.foreground": "#a8a8ae", "titleBar.activeForeground": "#d6d6dd",
    "list.hoverBackground": "#262626", "list.activeSelectionBackground": "#2e2e2e", "list.inactiveSelectionBackground": "#2e2e2e", "list.focusOutline": "#4c9dff",
    "input.background": "#222222", "input.border": "#333333", "dropdown.background": "#222222", "dropdown.border": "#333333", "menu.background": "#1c1c1c",
    "quickInput.background": "#1c1c1c", "notifications.background": "#1c1c1c", "scrollbarSlider.background": "#ffffff1a", "widget.border": "#333333",
    "terminal.foreground": "#d6d6dd", "activityBar.foreground": "#d6d6dd", "activityBar.inactiveForeground": "#7d7d84", "tab.inactiveForeground": "#a8a8ae", "tab.activeForeground": "#ffffff",
  },
  [`[${LIGHT}]`]: {
    "focusBorder": "#005fb8", "button.background": "#005fb8", "button.foreground": "#ffffff", "activityBarBadge.background": "#005fb8",
    "progressBar.background": "#005fb8", "tab.activeBorderTop": "#005fb8", "textLink.foreground": "#005fb8",
  },
};
/** The code's colours of BitPull's dark (the classic editor's, Cursor's). */
const BITPULL_TOKENS = {
  [`[${DARK}]`]: {
    comments: "#6d6d6d",
    textMateRules: [
      { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#6d6d6d", fontStyle: "italic" } },
      { scope: ["keyword", "keyword.control", "storage", "storage.type", "storage.modifier"], settings: { foreground: "#83d6c5" } },
      { scope: ["string", "string.quoted", "string.template", "string.regexp"], settings: { foreground: "#e394dc" } },
      { scope: ["constant.numeric"], settings: { foreground: "#ebc88d" } },
      { scope: ["constant", "constant.language", "variable.other.constant"], settings: { foreground: "#82d2ce" } },
      { scope: ["entity.name.type", "support.type", "support.class", "entity.name.class", "entity.name.tag", "support.type.property-name.json"], settings: { foreground: "#87c3ff" } },
      { scope: ["entity.name.function", "support.function", "meta.function-call"], settings: { foreground: "#efb080" } },
      { scope: ["entity.other.attribute-name"], settings: { foreground: "#aaa0fa" } },
      { scope: ["variable", "meta.definition.variable", "punctuation", "keyword.operator"], settings: { foreground: "#d6d6dd" } },
    ],
  },
};
/** Dark or light like BitPull; a theme the person chose in VS Code is left as it is. */
async function applyTheme(dark) {
  const cfg = vscode.workspace.getConfiguration();
  const now = cfg.get("workbench.colorTheme");
  const ours = [DARK, LIGHT, "Dark Modern", "Light Modern", "Default Dark+", "Default Light+", undefined, null, ""];
  const custom = cfg.get("workbench.colorCustomizations") || {};
  // A colour the person changed in VS Code wins; one BitPull wrote earlier is updated to today's.
  const written = (extContext && extContext.globalState.get("bitpull.colorsWritten")) || {};
  const merged = { ...custom };
  for (const [k, v] of Object.entries(BITPULL_COLORS)) {
    const theirs = { ...(custom[k] || {}) };
    for (const [c, val] of Object.entries(theirs)) if (written[k] && written[k][c] === val) delete theirs[c];
    merged[k] = { ...v, ...theirs };
  }
  if (extContext) await extContext.globalState.update("bitpull.colorsWritten", BITPULL_COLORS);
  if (JSON.stringify(merged) !== JSON.stringify(custom)) await cfg.update("workbench.colorCustomizations", merged, vscode.ConfigurationTarget.Global);
  const tokens = cfg.get("editor.tokenColorCustomizations") || {};
  const tmerged = { ...tokens };
  for (const [k, v] of Object.entries(BITPULL_TOKENS)) if (!tokens[k]) tmerged[k] = v;
  if (JSON.stringify(tmerged) !== JSON.stringify(tokens)) await cfg.update("editor.tokenColorCustomizations", tmerged, vscode.ConfigurationTarget.Global);
  if (!ours.includes(now)) return;
  const want = dark ? DARK : LIGHT;
  if (now !== want) await cfg.update("workbench.colorTheme", want, vscode.ConfigurationTarget.Global);
}
function w(key, vars) {
  let s = words[key] || key;
  for (const [k, v] of Object.entries(vars || {})) s = s.split(`{${k}}`).join(String(v));
  return s;
}
const explainErr = (code) => words[`pj.err.${code}`] || code;

/** Code leaves this computer only after the person says yes here, once per model in this window. */
const remoteYes = new Set();
async function okToSend() {
  await loadWords();
  if (!chosen) { vscode.window.showWarningMessage(w("vsx.nomodel")); return null; }
  if (!chosen.leaves || remoteYes.has(chosen.label)) return { remoteConfirmed: chosen.leaves };
  const yes = await vscode.window.showWarningMessage(w("vsx.remote", { model: chosen.label }), { modal: true }, w("vsx.continue"));
  if (yes !== w("vsx.continue")) return null;
  remoteYes.add(chosen.label);
  return { remoteConfirmed: true };
}

async function commitMessage(arg) {
  const ok = await okToSend();
  if (!ok) return;
  const gitExt = vscode.extensions.getExtension("vscode.git");
  const api = gitExt && (gitExt.isActive ? gitExt.exports : await gitExt.activate()).getAPI(1);
  const repo = (api && arg && arg.rootUri && api.getRepository(arg.rootUri)) || (api && api.repositories[0]);
  const folder = repo ? repo.rootUri.fsPath : root();
  await vscode.window.withProgress({ location: vscode.ProgressLocation.SourceControl, title: w("vsx.working", { model: chosen.label }) }, async () => {
    const res = await fetch(`${BASE}/bridge/commit-message`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-bridge": TOKEN }, body: JSON.stringify({ folder, ...ok }) });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) return void vscode.window.showWarningMessage(explainErr(r.error || res.status));
    if (repo) repo.inputBox.value = r.message;
    else await vscode.env.clipboard.writeText(r.message);
  });
}

async function resolveConflict(arg) {
  const uri = (arg && arg.resourceUri) || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
  if (!uri) return;
  const rel = relOf(uri);
  if (!rel) return;
  const ok = await okToSend();
  if (!ok) return;
  const doc = await vscode.workspace.openTextDocument(uri);
  if (doc.isDirty) await doc.save();
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: w("vsx.working", { model: chosen.label }) }, async () => {
    const res = await fetch(`${BASE}/bridge/resolve-conflict`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-bridge": TOKEN }, body: JSON.stringify({ folder: root(), path: rel, ...ok }) });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) return void vscode.window.showWarningMessage(explainErr(r.error || res.status));
    resolved.set(uri.toString(), r.after);
    const right = vscode.Uri.from({ scheme: "bitpull-resolved", path: uri.path, query: uri.toString() });
    await vscode.commands.executeCommand("vscode.diff", uri, right, w("vsx.resolve.diff", { path: rel }), { preview: true });
    const pick = await vscode.window.showInformationMessage(w("vsx.apply", { path: rel }), w("vsx.apply.yes"), w("vsx.apply.no"));
    if (pick !== w("vsx.apply.yes")) return;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), r.after);
    await vscode.workspace.applyEdit(edit);
    await doc.save();
  });
}
const resolved = new Map();

/** Cmd+K: the selection (or the line) rewritten by the chosen model; shown in place, kept or undone. */
async function inlineEdit() {
  const ed = vscode.window.activeTextEditor;
  if (!ed) return;
  const rel = relOf(ed.document.uri);
  if (!rel) return;
  await loadWords();
  const instruction = await vscode.window.showInputBox({ prompt: w("vsx.k.prompt"), placeHolder: w("vsx.k.ph"), ignoreFocusOut: true });
  if (!instruction || !instruction.trim()) return;
  const ok = await okToSend();
  if (!ok) return;
  const doc = ed.document;
  const range = ed.selection.isEmpty ? doc.lineAt(ed.selection.active.line).range : new vscode.Range(ed.selection.start, ed.selection.end);
  const before = doc.getText(range);
  const from = Math.max(0, range.start.line - 60);
  const to = Math.min(doc.lineCount - 1, range.end.line + 60);
  const context = doc.getText(new vscode.Range(from, 0, to, doc.lineAt(to).text.length));
  const version = doc.version;
  const r = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: w("vsx.working", { model: chosen.label }) }, async () => {
    const res = await fetch(`${BASE}/bridge/inline-edit`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-bridge": TOKEN }, body: JSON.stringify({ folder: root(), path: rel, selection: before, instruction, context, ...ok }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { vscode.window.showWarningMessage(explainErr(j.error || res.status)); return null; }
    return j;
  });
  if (!r || doc.version !== version) return;
  const start = range.start;
  await ed.edit((b) => b.replace(range, r.replacement));
  const lines = r.replacement.split("\n");
  const end = new vscode.Position(start.line + lines.length - 1, (lines.length === 1 ? start.character : 0) + lines[lines.length - 1].length);
  const newRange = new vscode.Range(start, end);
  ed.setDecorations(nesDecoNew(), [newRange]);
  const pick = await vscode.window.showInformationMessage(w("vsx.k.keep"), w("vsx.k.yes"), w("vsx.k.undo"));
  ed.setDecorations(nesDecoNew(), []);
  if (pick === w("vsx.k.undo") && ed.document.getText(newRange) === r.replacement) await ed.edit((b) => b.replace(newRange, before));
}
let kDeco = null;
const nesDecoNew = () => (kDeco ??= vscode.window.createTextEditorDecorationType({ backgroundColor: "rgba(46,160,67,0.16)", isWholeLine: false }));
function watchConflicts() {
  const check = () => {
    const ed = vscode.window.activeTextEditor;
    const has = !!ed && /^<{7}( |$)/m.test(ed.document.getText()) && /^>{7}( |$)/m.test(ed.document.getText());
    vscode.commands.executeCommand("setContext", "bitpull.hasConflict", has);
  };
  check();
  return [vscode.window.onDidChangeActiveTextEditor(check), vscode.workspace.onDidSaveTextDocument(check)];
}

// ---- Tab "next edit": the change that follows from the person's last edits, a few lines away -------------
const nes = { shadow: new Map(), edits: new Map(), timer: null, current: null, asked: 0, oldDeco: null, newDeco: null };
function nesClear() {
  if (nes.current) {
    const ed = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === nes.current.uri);
    if (ed) { ed.setDecorations(nes.oldDeco, []); ed.setDecorations(nes.newDeco, []); }
  }
  nes.current = null;
  vscode.commands.executeCommand("setContext", "bitpull.nextEdit", false);
}
function nesShow(ed, edit) {
  nesClear();
  nes.current = { uri: ed.document.uri.toString(), version: ed.document.version, edit };
  const lines = edit.text === "" ? [] : edit.text.split("\n");
  const old = edit.end > edit.start ? [new vscode.Range(edit.start - 1, 0, edit.end - 2, 0)] : [];
  ed.setDecorations(nes.oldDeco, old);
  const at = Math.max(0, (edit.end > edit.start ? edit.end - 2 : edit.start - 1));
  const hover = new vscode.MarkdownString();
  hover.appendCodeblock(lines.join("\n") || "(delete)", ed.document.languageId);
  hover.appendMarkdown(`\n${w("vsx.nes.hint")}`);
  const first = (lines[0] || "").trim().slice(0, 80);
  ed.setDecorations(nes.newDeco, [{ range: new vscode.Range(at, 0, at, 0), hoverMessage: hover, renderOptions: { after: { contentText: `  ⇥ ${first}${lines.length > 1 ? ` (+${lines.length - 1})` : ""}` } } }]);
  vscode.commands.executeCommand("setContext", "bitpull.nextEdit", true);
}
async function nesAccept() {
  const c = nes.current;
  const ed = vscode.window.activeTextEditor;
  if (!c || !ed || ed.document.uri.toString() !== c.uri || ed.document.version !== c.version) return nesClear();
  const { start, end, text } = c.edit;
  const line = ed.selection.active.line + 1;
  if (line < start - 1 || line > Math.max(start, end)) {
    const p = new vscode.Position(start - 1, ed.document.lineAt(Math.min(start - 1, ed.document.lineCount - 1)).firstNonWhitespaceCharacterIndex);
    ed.selection = new vscode.Selection(p, p);
    ed.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    return;
  }
  const n = ed.document.lineCount;
  let range, insert;
  if (end > start) {
    const last = end - 1;
    range = last < n ? new vscode.Range(start - 1, 0, last, 0) : new vscode.Range(start - 1, 0, last - 1, ed.document.lineAt(last - 1).text.length);
    insert = text === "" ? "" : last < n ? `${text}\n` : text;
  } else {
    range = new vscode.Range(start - 1, 0, start - 1, 0);
    insert = `${text}\n`;
  }
  nesClear();
  await ed.edit((b) => b.replace(range, insert));
}
function nesWatch() {
  nes.oldDeco = vscode.window.createTextEditorDecorationType({ isWholeLine: true, backgroundColor: "rgba(248,81,73,0.14)" });
  nes.newDeco = vscode.window.createTextEditorDecorationType({ after: { color: new vscode.ThemeColor("editorGhostText.foreground"), backgroundColor: "rgba(46,160,67,0.14)" } });
  const remember = (doc) => { if (!nes.shadow.has(doc.uri.toString())) nes.shadow.set(doc.uri.toString(), doc.getText().split("\n")); };
  for (const d of vscode.workspace.textDocuments) remember(d);
  return [
    nes.oldDeco,
    nes.newDeco,
    vscode.workspace.onDidOpenTextDocument(remember),
    vscode.workspace.onDidCloseTextDocument((d) => { nes.shadow.delete(d.uri.toString()); nes.edits.delete(d.uri.toString()); }),
    vscode.window.onDidChangeActiveTextEditor(() => nesClear()),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const key = e.document.uri.toString();
      const old = nes.shadow.get(key);
      const now = e.document.getText().split("\n");
      nes.shadow.set(key, now);
      const ed = vscode.window.activeTextEditor;
      if (!old || !ed || ed.document !== e.document || !e.contentChanges.length || !relOf(e.document.uri)) return;
      if (e.reason === vscode.TextDocumentChangeReason.Undo || e.reason === vscode.TextDocumentChangeReason.Redo) return nesClear();
      if (!vscode.workspace.getConfiguration("bitpull").get("tabCompletion", true)) return;
      const list = nes.edits.get(key) || [];
      for (const c of e.contentChanges) {
        const from = c.range.start.line + 1;
        const before = old.slice(from - 1, c.range.end.line + 1).join("\n");
        const after = now.slice(from - 1, from - 1 + c.text.split("\n").length).join("\n");
        const prev = list[list.length - 1];
        if (prev && prev.line === from) prev.after = after.slice(0, 2000);
        else list.push({ line: from, before: before.slice(0, 2000), after: after.slice(0, 2000) });
      }
      nes.edits.set(key, list.slice(-8));
      if (nes.current) nesClear();
      clearTimeout(nes.timer);
      nes.timer = setTimeout(() => nesAsk(ed), 650);
    }),
  ];
}
async function nesAsk(ed) {
  if (vscode.window.activeTextEditor !== ed) return;
  const doc = ed.document;
  const key = doc.uri.toString();
  const line = ed.selection.active.line + 1;
  const first = Math.max(1, line - 25);
  const last = Math.min(doc.lineCount, line + 25);
  const lines = [];
  for (let i = first; i <= last; i++) lines.push(doc.lineAt(i - 1).text);
  const version = doc.version;
  const mine = ++nes.asked;
  try {
    const r = await call("/bridge/next-edit", { path: relOf(doc.uri) || undefined, language: doc.languageId, window: lines.join("\n"), firstLine: first, cursorLine: line, edits: (nes.edits.get(key) || []).filter((x) => x.before !== x.after) });
    if (mine !== nes.asked || doc.version !== version || vscode.window.activeTextEditor !== ed || !r.edit) return;
    nesShow(ed, r.edit);
  } catch { /* the model is busy: no proposal */ }
}

let extContext = null;
async function activate(context) {
  if (!BASE || !TOKEN) return;
  extContext = context;
  stopped = false;
  await ownDefaults(context).catch((e) => log("defaults", e));
  await closeWelcome().catch(() => {});
  context.subscriptions.push(
    { dispose: () => (stopped = true) },
    vscode.workspace.registerTextDocumentContentProvider("bitpull-before", {
      async provideTextDocumentContent(uri) {
        const id = new URLSearchParams(uri.query).get("id") || "";
        const r = await call(`/bridge/before?id=${encodeURIComponent(id)}&path=${encodeURIComponent(uri.path.replace(/^\//, ""))}`);
        return r.before || "";
      },
    }),
    vscode.languages.registerInlineCompletionItemProvider({ pattern: "**" }, completion()),
    vscode.window.onDidChangeActiveTextEditor(tellActive),
    vscode.window.onDidChangeTextEditorSelection((() => { let t = null; return () => { clearTimeout(t); t = setTimeout(tellActive, 400); }; })()),
    vscode.commands.registerCommand("bitpull.askAgent", () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) return;
      call("/bridge/event", { type: "ask", path: relOf(ed.document.uri) || "", line: ed.selection.start.line + 1, selection: ed.document.getText(ed.selection), folder: root() }).catch(() => {});
    }),
    vscode.commands.registerCommand("bitpull.commitMessage", (arg) => commitMessage(arg).catch((e) => log("commit message", e))),
    vscode.commands.registerCommand("bitpull.resolveConflict", (arg) => resolveConflict(arg).catch((e) => log("conflict", e))),
    vscode.workspace.registerTextDocumentContentProvider("bitpull-resolved", { provideTextDocumentContent: (u) => resolved.get(u.query) || "" }),
    ...watchConflicts(),
    ...nesWatch(),
    vscode.commands.registerCommand("bitpull.acceptNextEdit", () => nesAccept().catch((e) => log("next edit", e))),
    vscode.commands.registerCommand("bitpull.dismissNextEdit", () => nesClear()),
    vscode.commands.registerCommand("bitpull.inlineEdit", () => inlineEdit().catch((e) => log("inline edit", e))),
    vscode.commands.registerCommand("bitpull.toggleCompletion", async () => {
      const c = vscode.workspace.getConfiguration("bitpull");
      await c.update("tabCompletion", !c.get("tabCompletion", true), vscode.ConfigurationTarget.Global);
    }),
  );
  await context.globalState.update(FOLDER_KEY, root());
  log(`connected to ${BASE}`);
  loadWords().catch(() => {});
  call("/bridge/event", { type: "ready", folder: root() }).catch((e) => log("ready", e));
  const setup = await call("/bridge/setup").catch((e) => (log("setup", e), null));
  if (setup && setup.cmd) await apply(setup.cmd).catch(() => {});
  tellActive();
  commands();
}

function deactivate() {
  stopped = true;
}

module.exports = { activate, deactivate };
