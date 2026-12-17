import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editorKeybindings, editorOptions, editorPaths, findEditors, importPreview, parseJsonc } from "../src/importide.js";

describe("import from Cursor / VS Code", () => {
  it("reads settings files with comments and trailing commas", () => {
    expect(parseJsonc('{\n // a comment\n "a": "http://x//y", /* more */ "b": [1, 2,],\n}')).toEqual({ a: "http://x//y", b: [1, 2] });
  });

  it("takes only known editor settings, checked, and nests them as the editor wants", () => {
    const out = editorOptions({
      "editor.fontSize": 15,
      "editor.fontFamily": "Fira Code",
      "editor.minimap.enabled": false,
      "editor.wordWrap": "on",
      "editor.tabSize": 999,
      "editor.cursorStyle": "nonsense",
      "github.copilot.token": "secret",
      "workbench.colorTheme": "One Dark Pro",
    });
    expect(out).toEqual({ fontSize: 15, fontFamily: "Fira Code", minimap: { enabled: false }, wordWrap: "on" });
    expect(JSON.stringify(out)).not.toContain("secret");
  });

  it("keeps the editor's own shortcuts, added or removed, and leaves the others", () => {
    expect(
      editorKeybindings([
        { key: "Cmd+D", command: "editor.action.copyLinesDownAction" },
        { key: "cmd+k cmd+c", command: "-editor.action.addCommentLine", when: "editorTextFocus" },
        { key: "cmd+shift+p", command: "workbench.action.showCommands" },
        { key: "cmd+l", command: "aichat.newchataction" },
        "junk",
      ]),
    ).toEqual([
      { key: "cmd+d", command: "editor.action.copyLinesDownAction" },
      { key: "cmd+k cmd+c", command: "-editor.action.addCommentLine", when: "editorTextFocus" },
    ]);
  });

  it("finds the editor's folders on each system", () => {
    expect(editorPaths("cursor", "darwin", "/Users/a").user).toBe(join("/Users/a", "Library", "Application Support", "Cursor", "User"));
    expect(editorPaths("vscode", "linux", "/home/a", {}).user).toBe(join("/home/a", ".config", "Code", "User"));
    expect(editorPaths("vscode", "win32", "C:/u", { APPDATA: "C:/u/AppData/Roaming" }).user).toBe(join("C:/u/AppData/Roaming", "Code", "User"));
    expect(editorPaths("cursor", "linux", "/home/a", {}).extensions).toBe(join("/home/a", ".cursor", "extensions"));
  });

  it("previews what Cursor brings: settings, themes, shortcuts and declarative extensions only", async () => {
    const home = mkdtempSync(join(tmpdir(), "bp-import-"));
    const p = editorPaths("cursor", platform(), home);
    mkdirSync(p.user, { recursive: true });
    writeFileSync(join(p.user, "settings.json"), '{ "editor.fontSize": 14, "workbench.colorTheme": "Dracula", "workbench.iconTheme": "material-icon-theme", }');
    writeFileSync(join(p.user, "keybindings.json"), '// mine\n[{ "key": "ctrl+d", "command": "editor.action.deleteLines" }]');
    mkdirSync(join(p.user, "snippets"));
    writeFileSync(join(p.user, "snippets", "python.json"), '{ // mine\n "Main": { "prefix": ["main", "ifmain"], "body": ["if __name__ == \\"__main__\\":", "    $0"], "description": "Entry point" }, "Empty": { "prefix": "x" } }');
    writeFileSync(join(p.user, "snippets", "web.code-snippets"), '{ "Log": { "scope": "javascript, typescript", "prefix": "cl", "body": "console.log($1)" }, "Todo": { "prefix": "td", "body": "TODO: $0" } }');
    writeFileSync(join(p.user, "snippets", "broken.json"), "{ nope");
    const ext = (dir: string, pkg: object) => {
      mkdirSync(join(p.extensions, dir), { recursive: true });
      writeFileSync(join(p.extensions, dir, "package.json"), JSON.stringify(pkg));
    };
    ext("dracula-theme.theme-dracula-2.25.1", { displayName: "Dracula", contributes: { themes: [{ label: "Dracula", path: "./theme.json" }] } });
    ext("pkief.material-icon-theme-5.0.0", { displayName: "Material Icon Theme", contributes: { iconThemes: [{ id: "material-icon-theme", path: "./icons.json" }] } });
    ext("some.linter-1.0.0", { main: "./out/extension.js" });
    ext("anysphere.cursorpyright-1.0.13", { contributes: { languages: [{ id: "python" }] } });

    expect(await findEditors(home)).toContainEqual({ id: "cursor", name: "Cursor" });
    const pv = await importPreview("cursor", home);
    expect(pv).toMatchObject({ editor: "cursor", options: { fontSize: 14 }, colorTheme: "Dracula", iconTheme: "material-icon-theme", skipped: 1 });
    expect(pv.keybindings).toEqual([{ key: "ctrl+d", command: "editor.action.deleteLines" }]);
    expect(pv.snippets.map((x) => [x.prefix, x.languages])).toEqual([["main", ["python"]], ["ifmain", ["python"]], ["cl", ["javascript", "typescript"]], ["td", []]]);
    expect(pv.snippets[0]!.body).toBe('if __name__ == "__main__":\n    $0');
    expect(pv.extensions.map((e) => e.id).sort()).toEqual(["dracula-theme.theme-dracula", "pkief.material-icon-theme"]);
  });

  it("finds nothing on a computer without these editors", async () => {
    expect(await findEditors(mkdtempSync(join(tmpdir(), "bp-import-empty-")), {})).toEqual([]);
  });
});
