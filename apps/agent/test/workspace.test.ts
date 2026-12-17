import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlServer } from "../src/control.js";
import { parseEslint, parseTsc, previewUrl } from "../src/workspace.js";

/** The real local server and the editor's real routes, on a throwaway folder. */
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-ws-")));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-ws-out-")));
  writeFileSync(join(outside, "private.txt"), "not yours");
  const config = { folders: [root], controlToken: "secret-token", controlPort: 0, lending: {} };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { model: async () => ({ content: '{"action":"done"}' }) } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: object, token = "secret-token") => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": token }, body: JSON.stringify({ folder: root, ...body }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { root, outside, api };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

describe("BitPull's own hosting in the Publish window", () => {
  it("counts as connected as soon as the app is logged in, with no other step", async () => {
    const config = { folders: [], controlToken: "secret-token", controlPort: 0, lending: {} };
    const client = { loggedIn: false };
    const server = await startControlServer({ config, client } as never, {} as never, 0, { projects: { model: async () => ({ content: '{"action":"done"}' }) } });
    servers.push(server);
    const get = async () => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/accounts`, { headers: { "x-bitpull-token": "secret-token" } });
      return ((await res.json()) as { accounts: { provider: string; connected: boolean }[] }).accounts.find((a) => a.provider === "bitpull")!.connected;
    };
    expect(await get()).toBe(false);
    client.loggedIn = true;
    expect(await get()).toBe(true);
  });
});

describe("a text changed on the preview", () => {
  it("is replaced in the source when it appears once, spaces and entities included, and kept in the history", async () => {
    const w = await start();
    mkdirSync(join(w.root, "src"));
    writeFileSync(join(w.root, "index.html"), "<h1>Panetteria\n    Rossi &amp; figli</h1>\n<p>Aperti tutti i giorni</p>\n");
    writeFileSync(join(w.root, "src", "App.jsx"), "export default () => <button>Prenota ora</button>;\n<p>Ciao</p><p>Ciao</p>\n");
    const r = await w.api("/api/ws/replace-text", { old: "Panetteria Rossi & figli", new: "Forno Rossi & figli" });
    expect(r.body).toEqual({ applied: true, path: "index.html" });
    expect(readFileSync(join(w.root, "index.html"), "utf8")).toBe("<h1>Forno Rossi &amp; figli</h1>\n<p>Aperti tutti i giorni</p>\n");
    expect((await w.api("/api/ws/history", { path: "index.html" })).body.versions[0].why).toBe("preview");
    expect((await w.api("/api/ws/replace-text", { old: "Prenota ora", new: "Prenota subito" })).body).toEqual({ applied: true, path: "src/App.jsx" });
    // Twice in the project, or nowhere: the AI does it.
    expect((await w.api("/api/ws/replace-text", { old: "Ciao", new: "Salve" })).body).toEqual({ applied: false, matches: 2 });
    expect((await w.api("/api/ws/replace-text", { old: "Testo calcolato", new: "x" })).body).toEqual({ applied: false, matches: 0 });
    expect(readFileSync(join(w.root, "src", "App.jsx"), "utf8")).toContain("<p>Ciao</p><p>Ciao</p>");
  });
});

describe("a picture changed on the preview", () => {
  const put = async (w: Awaited<ReturnType<typeof start>>, src: string, name: string) => {
    const { dir } = (await w.api("/api/ws/image-place", { src })).body;
    const path = (await w.api("/api/ws/upload", { path: dir === "." ? name : `${dir}/${name}`, data: Buffer.from("new").toString("base64") })).body.path;
    return (await w.api("/api/ws/replace-image", { src, path })).body;
  };
  it("goes beside the old one, and its name into the source when the old one is used once", async () => {
    const w = await start();
    for (const d of ["img", "src", "src/assets", "public", "public/photos"]) mkdirSync(join(w.root, d));
    for (const f of ["img/shop.png", "img/logo.png", "src/assets/hero.jpg", "public/photos/team.webp"]) writeFileSync(join(w.root, f), "old");
    writeFileSync(join(w.root, "index.html"), '<img src="logo.png.txt"><img src="img/shop.png?v=2" alt="x"><img src="img/logo.png"><a href="img/logo.png">l</a><img src="https://cdn.example.com/a.jpg?w=1&amp;h=2">');
    writeFileSync(join(w.root, "src", "App.tsx"), 'import hero from "./assets/hero.jpg";\nexport default () => <Image src="/photos/team.webp" />;\n');
    expect(await put(w, "/img/shop.png?v=2", "my shop.png")).toEqual({ applied: true, path: "img/my shop.png", file: "index.html" });
    expect(readFileSync(join(w.root, "index.html"), "utf8")).toContain('src="img/my%20shop.png?v=2"');
    expect((await w.api("/api/ws/history", { path: "index.html" })).body.versions[0].why).toBe("preview");
    // Vite's address of an imported file, and Next's picture service.
    expect(await put(w, "/src/assets/hero.jpg?t=1", "sea.jpg")).toMatchObject({ applied: true, path: "src/assets/sea.jpg" });
    expect(await put(w, "/_next/image?url=%2Fphotos%2Fteam.webp&w=640&q=75", "us.webp")).toMatchObject({ applied: true, path: "public/photos/us.webp" });
    expect(readFileSync(join(w.root, "src", "App.tsx"), "utf8")).toBe('import hero from "./assets/sea.jpg";\nexport default () => <Image src="/photos/us.webp" />;\n');
    // A picture of another site: the new one goes to the public folder.
    expect(await put(w, "https://cdn.example.com/a.jpg?w=1&h=2", "b.jpg")).toMatchObject({ applied: true, path: "public/images/b.jpg" });
    expect(readFileSync(join(w.root, "index.html"), "utf8")).toContain('<img src="/images/b.jpg">');
    // Used twice, or not in the source at all: the file is there, the code is left to the AI.
    expect(await put(w, "/img/logo.png", "new-logo.png")).toEqual({ applied: false, matches: 2, path: "img/new-logo.png" });
    expect(await put(w, "/static/media/hero.abc123.png", "z.png")).toMatchObject({ applied: false, matches: 0 });
    expect(await put(w, "data:image/png;base64,AAAA", "d.png")).toMatchObject({ applied: false, matches: 0 });
    // Only pictures, only inside the project.
    expect((await w.api("/api/ws/replace-image", { src: "/img/logo.png", path: "index.html" })).status).not.toBe(200);
    expect((await w.api("/api/ws/replace-image", { src: "/img/logo.png", path: "../x.png" })).status).not.toBe(200);
  });
});

describe("the editor's files", () => {
  it("lists, opens, saves, creates, renames and deletes inside the folder, hiding .git", async () => {
    const w = await start();
    mkdirSync(join(w.root, ".git"));
    mkdirSync(join(w.root, "src"));
    writeFileSync(join(w.root, "src", "a.ts"), "one\n");
    writeFileSync(join(w.root, ".env"), "TOKEN=x\n");
    const tree = (await w.api("/api/ws/tree", { path: "." })).body;
    expect(tree.entries.map((e: any) => e.name)).toEqual(["src", ".env"]);
    expect(tree.entries.find((e: any) => e.name === ".env").secret).toBe(true);

    const opened = (await w.api("/api/ws/read", { path: "src/a.ts" })).body;
    expect(opened).toMatchObject({ text: "one\n", binary: false, secret: false });
    // The person may open a secret file; the page is told, so it can say the agent never sees it.
    expect((await w.api("/api/ws/read", { path: ".env" })).body).toMatchObject({ text: "TOKEN=x\n", secret: true });

    const saved = (await w.api("/api/ws/write", { path: "src/a.ts", content: "two\n", mtime: opened.mtime })).body;
    expect(readFileSync(join(w.root, "src", "a.ts"), "utf8")).toBe("two\n");
    expect(saved.mtime).toBeGreaterThan(0);

    expect((await w.api("/api/ws/create", { path: "src/b.ts" })).body).toEqual({ path: "src/b.ts" });
    expect((await w.api("/api/ws/create", { path: "src/b.ts" })).body.error).toBe("already_exists");
    expect((await w.api("/api/ws/create", { path: "lib/deep", dir: true })).status).toBe(200);
    expect((await w.api("/api/ws/rename", { from: "src/b.ts", to: "lib/b.ts" })).body).toEqual({ from: "src/b.ts", to: "lib/b.ts" });
    expect(existsSync(join(w.root, "lib", "b.ts"))).toBe(true);
    expect((await w.api("/api/ws/delete", { path: "src/a.ts" })).status).toBe(200);
    expect(existsSync(join(w.root, "src", "a.ts"))).toBe(false);
  });

  it("never leaves the folder: .., absolute paths, links and .git are refused", async () => {
    const w = await start();
    symlinkSync(w.outside, join(w.root, "link"));
    symlinkSync(join(w.outside, "private.txt"), join(w.root, "file-link"));
    mkdirSync(join(w.root, ".git"));
    for (const path of ["../x", join(w.outside, "private.txt"), "link/private.txt", "file-link", ".git/config"]) {
      const r = await w.api("/api/ws/read", { path });
      expect(r.status, path).toBe(400);
      expect(JSON.stringify(r.body)).not.toContain("not yours");
    }
    expect((await w.api("/api/ws/write", { path: "link/new.txt", content: "x" })).status).toBe(400);
    expect(existsSync(join(w.outside, "new.txt"))).toBe(false);
    expect((await w.api("/api/ws/rename", { from: "file-link", to: "../stolen" })).status).toBe(400);
    expect((await w.api("/api/ws/delete", { path: "link" })).status).toBe(400);
    expect(existsSync(join(w.outside, "private.txt"))).toBe(true);
    // A folder the person never authorised, and a request without the app's key.
    expect((await w.api("/api/ws/tree", { folder: w.outside, path: "." })).body.error).toBe("project_folder_not_authorised");
    expect((await w.api("/api/ws/tree", { path: "." }, "wrong")).status).toBe(401);
  });

  it("does not overwrite a file that changed on disk, unless the person says so", async () => {
    const w = await start();
    writeFileSync(join(w.root, "a.txt"), "mine");
    const opened = (await w.api("/api/ws/read", { path: "a.txt" })).body;
    writeFileSync(join(w.root, "a.txt"), "theirs");
    utimesSync(join(w.root, "a.txt"), new Date(), new Date(Date.now() + 5000));
    expect((await w.api("/api/ws/write", { path: "a.txt", content: "new", mtime: opened.mtime })).body.error).toBe("file_changed_on_disk");
    expect(readFileSync(join(w.root, "a.txt"), "utf8")).toBe("theirs");
    expect((await w.api("/api/ws/write", { path: "a.txt", content: "new", mtime: opened.mtime, force: true })).status).toBe(200);
    expect(readFileSync(join(w.root, "a.txt"), "utf8")).toBe("new");
  });

  it("keeps earlier versions on saves and deletes, outside the project, and gives them back", async () => {
    const w = await start();
    writeFileSync(join(w.root, "a.txt"), "v1");
    await w.api("/api/ws/write", { path: "a.txt", content: "v2" });
    await w.api("/api/ws/delete", { path: "a.txt" });
    const h = (await w.api("/api/ws/history", { path: "a.txt" })).body;
    expect(h.versions.map((v: any) => v.why)).toEqual(["delete", "save"]);
    expect((await w.api("/api/ws/version", { path: "a.txt", id: h.versions[1].id })).body.text).toBe("v1");
    expect((await w.api("/api/ws/version", { path: "a.txt", id: "../../x" })).status).toBe(400);
    expect(readdirSync(w.root)).toEqual([]);
  });

  it("searches names and contents, skipping secret files' contents", async () => {
    const w = await start();
    mkdirSync(join(w.root, "src"));
    writeFileSync(join(w.root, "src", "app.ts"), "const Needle = 1;\nconst other = 2;\n");
    writeFileSync(join(w.root, ".env"), "NEEDLE=secret\n");
    const found = (await w.api("/api/ws/search", { query: "needle" })).body.results;
    expect(found).toEqual([{ path: "src/app.ts", line: 1, text: "const Needle = 1;" }]);
    expect((await w.api("/api/ws/search", { query: "needle", caseSensitive: true })).body.results).toEqual([]);
    expect((await w.api("/api/ws/search", { query: "N.edle", regex: true, caseSensitive: true })).body.results).toHaveLength(1);
    expect((await w.api("/api/ws/search", { query: "(", regex: true })).body.error).toBe("search_bad_pattern");
    expect((await w.api("/api/ws/search", { query: "app", names: true })).body.results).toEqual([{ path: "src/app.ts" }]);
  });
});

describe("git from the editor", () => {
  it("shows status and diffs, stages, commits, and pushes only with the person's explicit click", async () => {
    const w = await start();
    const remote = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-ws-remote-")));
    git(remote, "init", "-q", "--bare");
    git(w.root, "init", "-q");
    git(w.root, "config", "user.email", "test@example.com");
    git(w.root, "config", "user.name", "Test");
    git(w.root, "remote", "add", "origin", remote);
    writeFileSync(join(w.root, "a.txt"), "one\n");
    git(w.root, "add", ".");
    git(w.root, "commit", "-q", "-m", "first");
    git(w.root, "push", "-q", "-u", "origin", "HEAD");
    writeFileSync(join(w.root, "a.txt"), "two\n");

    const status = (await w.api("/api/ws/git/status", {})).body;
    expect(status.files).toEqual([{ path: "a.txt", staged: null, unstaged: "M" }]);
    const diff = (await w.api("/api/ws/git/diff", { path: "a.txt" })).body;
    expect(diff.base).toBe("one\n");
    expect(diff.diff).toContain("+two");

    expect((await w.api("/api/ws/git/stage", { paths: ["a.txt"] })).body.files[0].staged).toBe("M");
    expect((await w.api("/api/ws/git/stage", { paths: ["../x"] })).status).toBe(400);
    const committed = (await w.api("/api/ws/git/commit", { message: "second" })).body;
    expect(committed.files).toEqual([]);
    expect(git(w.root, "log", "-1", "--format=%s").trim()).toBe("second");

    const before = git(remote, "rev-parse", "HEAD").trim();
    expect((await w.api("/api/ws/git/push", {})).status).toBe(400);
    expect((await w.api("/api/ws/git/push", { confirmed: "yes" })).status).toBe(400);
    expect(git(remote, "rev-parse", "HEAD").trim()).toBe(before);
    expect((await w.api("/api/ws/git/push", { confirmed: true })).status).toBe(200);
    expect(git(remote, "rev-parse", "HEAD").trim()).toBe(git(w.root, "rev-parse", "HEAD").trim());
  });

  it("says plainly when the folder is not a repository", async () => {
    const w = await start();
    expect((await w.api("/api/ws/git/status", {})).body.error).toBe("not_a_git_repository");
  });
});

describe("problems and preview", () => {
  it("reads TypeScript's and ESLint's output", () => {
    expect(parseTsc("src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\nnoise")).toEqual([
      { file: "src/a.ts", line: 3, column: 7, severity: "error", message: "TS2322: Type 'string' is not assignable to type 'number'.", source: "tsc" },
    ]);
    const eslint = JSON.stringify([{ filePath: "/p/src/b.js", messages: [{ line: 2, column: 1, severity: 1, message: "Unexpected console", ruleId: "no-console" }] }]);
    expect(parseEslint(`warning text\n${eslint}`, "/p")).toEqual([{ file: "src/b.js", line: 2, column: 1, severity: "warning", message: "Unexpected console (no-console)", source: "eslint" }]);
    expect(parseEslint("not json", "/p")).toEqual([]);
  });

  it("runs nothing in a project without checks", async () => {
    const w = await start();
    expect((await w.api("/api/ws/problems", {})).body).toEqual({ problems: [], ran: [] });
  });

  it("opens only web pages", async () => {
    expect(previewUrl("http://localhost:5173/")).toBe("http://localhost:5173/");
    expect(previewUrl(" https://example.com ")).toBe("https://example.com/");
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "smb://host/share", "not a url", ""]) expect(() => previewUrl(bad), bad).toThrow("preview_bad_url");
    const w = await start();
    expect((await w.api("/api/ws/preview", { url: "file:///etc/passwd" })).body.error).toBe("preview_bad_url");
  });
});

describe("a folder inside a git repository", () => {
  it("sees git's changes and ignored files from itself, not from the repository's top", async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-ws-repo-")));
    git(repo, "init", "-q");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    mkdirSync(join(repo, "app", "target"), { recursive: true });
    writeFileSync(join(repo, "app", "main.rs"), "fn main() {}\n");
    writeFileSync(join(repo, "app", "target", "out"), "x");
    writeFileSync(join(repo, "other.txt"), "x");
    writeFileSync(join(repo, ".gitignore"), "app/target/\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "first");
    writeFileSync(join(repo, "app", "main.rs"), "fn main() { }\n");
    writeFileSync(join(repo, "other.txt"), "y");
    const folder = join(repo, "app");
    const config = { folders: [folder], controlToken: "secret-token", controlPort: 0, lending: {} };
    const server = await startControlServer({ config, client: {} } as never, {} as never, 0);
    servers.push(server);
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ws/git/status`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "secret-token" }, body: JSON.stringify({ folder }) });
    const body = (await res.json()) as { files: { path: string }[]; ignored: string[] };
    expect(body.files.map((f) => f.path)).toEqual(["main.rs"]);
    expect(body.ignored).toEqual(["target/"]);
  });
});

describe("files added to a project by hand (Add files, the agent's attach; also from a phone)", () => {
  it("copies the computer's files in by path, with a free name, and only names one already inside", async () => {
    const w = await start();
    writeFileSync(join(w.root, "logo.png"), "old");
    mkdirSync(join(w.root, "img"));
    writeFileSync(join(w.outside, "logo.png"), "new picture");
    const r = await w.api("/api/ws/add-files", { paths: [join(w.outside, "logo.png"), join(w.outside, "logo.png"), join(w.root, "logo.png")] });
    expect(r.body).toEqual({ paths: ["logo-2.png", "logo-3.png", "logo.png"] });
    expect(readFileSync(join(w.root, "logo-2.png"), "utf8")).toBe("new picture");
    expect(readFileSync(join(w.root, "logo.png"), "utf8")).toBe("old");
    expect(readFileSync(join(w.outside, "logo.png"), "utf8")).toBe("new picture");
    expect((await w.api("/api/ws/add-files", { dir: "img", paths: [join(w.outside, "private.txt")] })).body).toEqual({ paths: ["img/private.txt"] });
  });

  it("refuses a relative path, a folder, a missing file, and a place outside the project", async () => {
    const w = await start();
    expect((await w.api("/api/ws/add-files", { paths: ["private.txt"] })).body.error).toBe("pcfiles_not_found");
    expect((await w.api("/api/ws/add-files", { paths: [w.outside] })).body.error).toBe("pcfiles_not_a_file");
    expect((await w.api("/api/ws/add-files", { paths: [join(w.outside, "nope")] })).body.error).toBe("pcfiles_not_found");
    expect((await w.api("/api/ws/add-files", { dir: "../x", paths: [join(w.outside, "private.txt")] })).body.error).toBe("outside_project");
    expect((await w.api("/api/ws/add-files", { dir: ".git", paths: [join(w.outside, "private.txt")] })).body.error).toBe("git_folder");
  });

  it("takes a file sent by the page in pieces, at a free name, and refuses a piece out of order", async () => {
    const w = await start();
    writeFileSync(join(w.root, "photo.jpg"), "taken");
    const first = await w.api("/api/ws/upload", { path: "photo.jpg", data: Buffer.from("abc").toString("base64"), offset: 0 });
    expect(first.body).toEqual({ path: "photo-2.jpg", size: 3 });
    expect((await w.api("/api/ws/upload", { path: "photo-2.jpg", data: Buffer.from("def").toString("base64"), offset: 3 })).body).toEqual({ path: "photo-2.jpg", size: 6 });
    expect(readFileSync(join(w.root, "photo-2.jpg"), "utf8")).toBe("abcdef");
    expect((await w.api("/api/ws/upload", { path: "photo-2.jpg", data: "AA==", offset: 2 })).body.error).toBe("upload_out_of_order");
    expect((await w.api("/api/ws/upload", { path: "../escape.jpg", data: "AA==", offset: 0 })).body.error).toBe("outside_project");
    expect((await w.api("/api/ws/upload", { path: "sub/empty.txt", data: "", offset: 0 })).body).toEqual({ path: "sub/empty.txt", size: 0 });
  });
});
