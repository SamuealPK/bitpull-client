import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

/** The composer's quick commands (ui/quick.js), loaded as a page would, without a browser. */
function load(platform = "Linux x86_64") {
  const window: Record<string, any> = {};
  const document = { createElement: () => ({}), head: { appendChild() {} } };
  runInNewContext(readFileSync(join(__dirname, "..", "ui", "quick.js"), "utf8"), { window, document, navigator: { platform, userAgent: "" } });
  return window.BitPullQuick;
}

const Q = load();
function registry() {
  const r = Q.createRegistry();
  const all = Object.fromEntries(Q.CATALOG.map(([name]: [string]) => [name, () => name]));
  Q.builtins(r, all);
  r.add({ name: "deploy", kind: "skill", handler: () => "deploy" });
  r.add({ name: "frontend:test", kind: "plugin", handler: () => "t" });
  return r;
}
const names = (m: { items: { name: string }[] }) => m.items.map((c) => c.name);

describe("the / menu", () => {
  it("matches a name or an alias from the start or from a word inside, ignoring : _ and -", () => {
    const r = registry();
    expect(names(r.match("comp"))[0]).toBe("compact");
    expect(names(r.match("rev"))).toEqual(expect.arrayContaining(["review", "security-review"]));
    expect(names(r.match("rev"))[0]).toBe("review");
    // From a word inside the name.
    expect(names(r.match("review"))).toContain("security-review");
    expect(names(r.match("test"))).toContain("frontend:test");
    expect(names(r.match("securityrev"))).toEqual(["security-review"]);
    // An alias finds its command.
    expect(names(r.match("quit"))).toEqual(["exit"]);
    expect(r.match("comp").chosen).toBe(0);
  });

  it("hidden commands show only when typed in full", () => {
    const r = registry();
    expect(names(r.match(""))).not.toContain("version");
    expect(names(r.match("vers"))).not.toContain("version");
    expect(names(r.match("version"))).toEqual(["version"]);
  });

  it("a typing mistake shows near commands but chooses none, so Enter never runs a guess", () => {
    const r = registry();
    const m = r.match("compcat");
    expect(m.chosen).toBe(-1);
    expect(names(m)).toContain("compact");
    expect(r.match("zzzz").items).toEqual([]);
  });

  it("finds a command by name, alias or a plugin's short name, and only those a page can do", () => {
    const r = registry();
    expect(r.find("RESET").name).toBe("clear");
    expect(r.find("test").name).toBe("frontend:test");
    expect(r.find("nothing")).toBeFalsy();
    const small = Q.createRegistry();
    Q.builtins(small, { help: () => 1 });
    expect(small.all().map((c: any) => c.name)).toEqual(["help"]);
  });

  it("commands that only show something run at once, the others wait for the model", () => {
    const r = registry();
    for (const n of ["status", "usage", "model", "help", "permissions", "btw", "stop"]) expect(r.find(n).runsImmediately).toBe(true);
    for (const n of ["compact", "review", "init", "plan", "clear"]) expect(r.find(n).runsImmediately).toBe(false);
  });
});

describe("the keymap", () => {
  it("writes keys one way, whatever the file says", () => {
    expect(Q.normKey("ctrl+x ctrl+s")).toBe("Ctrl+X Ctrl+S");
    expect(Q.normKey("shift+ctrl+enter")).toBe("Ctrl+Shift+Enter");
    expect(Q.normKey("esc esc")).toBe("Escape Escape");
    expect(Q.normKey("cmd+k")).toBe("Meta+K");
    expect(Q.normKey("shift+?")).toBe("?");
  });

  it("takes either form: an action and its keys, or keys and their action; null takes a key away", () => {
    const base = Q.DEFAULT_KEYS;
    expect(base["chat:sendNow"]).toEqual(["Ctrl+Enter", "Ctrl+X Ctrl+S"]);
    const a = Q.applyKeymap(base, { "chat:stash": ["alt+s"], "ctrl+g": "chat:sendNow", "ctrl+r": null, "ctrl+q": "not:anAction" });
    expect(a["chat:stash"]).toEqual(["Alt+S"]);
    expect(a["chat:sendNow"]).toContain("Ctrl+G");
    expect(a["history:search"]).toEqual([]);
    expect(JSON.stringify(a)).not.toContain("Ctrl+Q");
    // As in Claude Code: blocks of bindings.
    const b = Q.applyKeymap(base, { bindings: [{ context: "Chat", bindings: { "ctrl+x ctrl+e": "chat:modelPicker" } }] });
    expect(b["chat:modelPicker"]).toContain("Ctrl+X Ctrl+E");
    // The defaults are never changed.
    expect(Q.DEFAULT_KEYS["history:search"]).toEqual(["Ctrl+R"]);
  });

  it("Ctrl+A and Ctrl+E move in the line only on a Mac, where they do not mean select all", () => {
    expect(load("MacIntel").DEFAULT_KEYS["edit:lineStart"]).toEqual(["Ctrl+A"]);
    expect(Q.DEFAULT_KEYS["edit:lineStart"]).toBeUndefined();
  });

  it("reads a key press as the keymap writes it", () => {
    const k = (o: object) => Q.keyName({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code: "", ...o });
    expect(k({ key: "s", ctrlKey: true })).toBe("Ctrl+S");
    expect(k({ key: "Enter", shiftKey: true })).toBe("Shift+Enter");
    expect(k({ key: "?", shiftKey: true })).toBe("?");
    // On a Mac Alt+P types "π": the key's place says it was P.
    expect(k({ key: "π", altKey: true, code: "KeyP" })).toBe("Alt+P");
    expect(k({ key: "Tab", shiftKey: true })).toBe("Shift+Tab");
  });

  it("every action and command has its words in English", () => {
    const en = JSON.parse(readFileSync(join(__dirname, "..", "ui", "i18n", "en.json"), "utf8"));
    for (const a of Object.keys(load("MacIntel").DEFAULT_KEYS)) expect(en).toHaveProperty([`qc.key.${a}`]);
    for (const [name] of Q.CATALOG) if (!["mcp", "publish"].includes(name)) expect(en).toHaveProperty([`qc.${name}`]);
  });
});
