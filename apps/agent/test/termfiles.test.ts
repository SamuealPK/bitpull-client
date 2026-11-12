import { mkdtemp, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_TERMINAL_FILE_BYTES, TERMINAL_FILE_KEEP_MS, TERMINAL_FILE_PIECE, TerminalFiles, safeFileName } from "../src/termfiles.js";

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

describe("files picked for the terminal", () => {
  it("arrive in pieces and come back as one file with its path", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "bp-tf-")), "files");
    const f = new TerminalFiles(dir);
    const first = (await f.piece({ name: "foto prova.png", data: b64("hello ") })) as { upload: string };
    expect(first.upload).toBeTruthy();
    const end = (await f.piece({ upload: first.upload, data: b64("world"), done: true })) as { path: string; size: number };
    expect(dirname(end.path)).toBe(dir);
    expect(end.path.endsWith("-foto prova.png")).toBe(true);
    expect(end.size).toBe(11);
    expect(await readFile(end.path, "utf8")).toBe("hello world");
    // The upload is over: no more pieces for it.
    await expect(f.piece({ upload: first.upload, data: b64("x") })).rejects.toThrow("file_upload_not_found");
  });

  it("keeps names harmless and refuses pieces or files that are too large", async () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("..\\x\\a:b?.txt")).toBe("a_b_.txt");
    expect(safeFileName("...")).toBe("file");
    const f = new TerminalFiles(await mkdtemp(join(tmpdir(), "bp-tf-")));
    await expect(f.piece({ name: "a", data: b64(Buffer.alloc(TERMINAL_FILE_PIECE + 4096)) })).rejects.toThrow("file_piece_too_large");
    const { upload } = (await f.piece({ name: "big", data: b64(Buffer.alloc(TERMINAL_FILE_PIECE)) })) as { upload: string };
    let err: unknown;
    for (let sent = TERMINAL_FILE_PIECE; sent <= MAX_TERMINAL_FILE_BYTES && !err; sent += TERMINAL_FILE_PIECE) {
      await f.piece({ upload, data: b64(Buffer.alloc(TERMINAL_FILE_PIECE)) }).catch((e) => (err = e));
    }
    expect(String(err)).toMatch("file_too_large");
  });

  it("removes picked files after a few days", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-tf-"));
    const old = join(dir, "old.txt");
    await writeFile(old, "x");
    const past = (Date.now() - TERMINAL_FILE_KEEP_MS - 60_000) / 1000;
    await utimes(old, past, past);
    const f = new TerminalFiles(dir);
    const end = (await f.piece({ name: "new.txt", data: b64("y"), done: true })) as { path: string };
    expect(await readdir(dir)).toEqual([end.path.slice(dir.length + 1)]);
    expect((await stat(end.path)).size).toBe(1);
  });
});
