import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { macPressure } from "../src/memguard.js";
import { computersText } from "../src/tools.js";

// A failed try of Eevee was kept for ever: a Mac where Eevee works was refused for good (2026-12-26).
const ways = async () => (await import("../src/blenderlocal.js")).eeveeWays;
const names = (l: { name: string }[]) => l.map((w) => w.name);

describe("the ways of reaching the graphics card", () => {
  it("has one on a Mac, and the other backends on Windows", async () => {
    const w = await ways();
    expect(names(w({ platform: "darwin" }))).toEqual(["default"]);
    expect(names(w({ platform: "win32" }))).toEqual(["default", "default+vulkan", "default+opengl"]);
  });
  it("looks for a screen on Linux only when BitPull was started without one", async () => {
    const w = await ways();
    const o = { platform: "linux", screens: [{ DISPLAY: ":0" }], xvfb: "/usr/bin/xvfb-run" };
    expect(names(w({ ...o, env: {} })).slice(0, 3)).toEqual(["default", "screen :0", "virtual screen"]);
    expect(names(w({ ...o, env: { DISPLAY: ":1" } })).slice(0, 2)).toEqual(["default", "virtual screen"]);
    expect(w({ ...o, env: {} }).find((x) => x.name === "virtual screen+opengl")).toMatchObject({ wrapper: ["/usr/bin/xvfb-run", "-a"], args: ["--gpu-backend", "opengl"] });
  });
});

describe.skipIf(process.platform === "win32")("trying Eevee", () => {
  let dir = "";
  let home: string | undefined;
  const file = () => join(dir, "home", "blender-eevee.json");
  const saved = async () => JSON.parse(await readFile(file(), "utf8"))["5.3.1"];
  /** A pretend Blender: `body` runs when it is asked for the picture. */
  const blender = async (body: string) => {
    await writeFile(join(dir, "blender"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Blender 5.3.1"; exit 0; fi\necho x >> "${dir}/runs"\n${body}\n`);
    await chmod(join(dir, "blender"), 0o755);
  };
  const runs = async () => (await readFile(join(dir, "runs"), "utf8").catch(() => "")).split("\n").filter(Boolean).length;
  const works = `head -c 200 /dev/zero > "$BITPULL_EEVEE_OUT"`;
  /** As after BitPull is opened again. */
  const opened = async () => (vi.resetModules(), await import("../src/blenderlocal.js"));

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "bp-eevee-test-"));
    await mkdir(join(dir, "home"));
    home = process.env.BITPULL_HOME;
    vi.stubEnv("BITPULL_HOME", join(dir, "home"));
    vi.stubEnv("BITPULL_BLENDER", join(dir, "blender"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    expect(process.env.BITPULL_HOME).toBe(home);
    await rm(dir, { recursive: true, force: true });
  });

  it("tries again where up to 1.80.0 a false was kept for ever", async () => {
    await blender(works);
    await writeFile(file(), JSON.stringify({ "5.3.1": false }));
    const b = await opened();
    expect(await b.eeveeWorks()).toBe(null);
    await b.tryEevee();
    expect(await b.eeveeWorks()).toBe(true);
    expect((await b.eeveeWay())?.name).toBe("default");
  });
  it("believes an old true without trying", async () => {
    await blender(works);
    await writeFile(file(), JSON.stringify({ "5.3.1": true }));
    const b = await opened();
    await b.tryEevee();
    expect(await b.eeveeWorks()).toBe(true);
    expect(await runs()).toBe(0);
  });
  it("keeps why it failed, waits, and tries again when it is due or BitPull is opened again", async () => {
    await blender("echo 'Error: Unable to open a display' >&2; exit 1");
    let b = await opened();
    await b.tryEevee();
    expect(await b.eeveeWorks()).toBe(false);
    expect(await saved()).toMatchObject({ ok: false, tries: 1, why: expect.stringContaining("Unable to open a display") });
    const first = await runs();
    await b.tryEevee();
    await b.tryEevee({ now: true });
    expect(await runs()).toBe(first);
    await writeFile(file(), JSON.stringify({ "5.3.1": { ...(await saved()), at: Date.now() - b.eeveeRetryMs(1) - 1 } }));
    await b.tryEevee();
    expect(await saved()).toMatchObject({ ok: false, tries: 2 });
    await blender(works);
    b = await opened();
    await b.tryEevee();
    expect(await b.eeveeWorks()).toBe(true);
  });
  it("goes on to the next way, and stops one that is too slow", async () => {
    await blender(`if [ "$1" = "--gpu-backend" ]; then ${works}; else exec sleep 20; fi`);
    const b = await opened();
    const list = b.eeveeWays({ platform: "win32" });
    expect(await b.checkEevee(join(dir, "blender"), list, 1500, 5000)).toEqual({ ok: true, way: "default+vulkan" });
    expect(await b.checkEevee(join(dir, "blender"), list.slice(0, 1), 300)).toEqual({ ok: false, why: "default: too slow" });
  });
});

it("tells a failed test from one never made", () => {
  const n = { id: "a", name: "Mac", online: true, inNetwork: true, capacity: { cpus: 4, memoryMb: 4096, nativeBlender: "5.3.1", eevee: false } };
  expect(computersText([n] as never)[0]).toContain("the test failed there");
});

it("stops a job for swap only when the system warns too, or when it is really a lot", () => {
  expect(macPressure(1, 1926)).toBe("ok"); // measured while Blender opened "Rufus" on a Mac with 8 GB
  expect(macPressure(2, 0)).toBe("warn");
  expect(macPressure(2, 1926)).toBe("critical");
  expect(macPressure(1, 6000)).toBe("critical");
  expect(macPressure(4, 0)).toBe("critical");
});
