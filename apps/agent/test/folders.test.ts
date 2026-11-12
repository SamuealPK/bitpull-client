import { mkdtemp, mkdir, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { authorisedFolder, defaultConfig, isInside } from "../src/config.js";

const platform = process.platform;
afterEach(() => Object.defineProperty(process, "platform", { value: platform }));

describe("authorised folders", () => {
  it("on Windows, capitals and small letters name the same folder", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    expect(isInside("C:/Users/Sam/progetto", "c:/users/sam/progetto/src")).toBe(true);
    expect(isInside("C:/Users/Sam/progetto", "C:/Users/Sam/progetto-altro")).toBe(false);
  });

  it("elsewhere they stay different, and a sibling with a longer name is never inside", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    expect(isInside("/home/sam/Progetto", "/home/sam/progetto")).toBe(false);
    expect(isInside("/home/sam/p", "/home/sam/p2")).toBe(false);
  });

  it("a folder saved under another name for the same place (a link) still counts", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "bp-folders-")));
    const real = join(root, "real");
    await mkdir(join(real, "src"), { recursive: true });
    const link = join(root, "link");
    await symlink(real, link);
    const cfg = { ...defaultConfig(), folders: [link] };
    expect(await authorisedFolder(cfg, join(real, "src"))).toBe(join(real, "src"));
    expect(await authorisedFolder(cfg, root)).toBeNull();
  });
});
