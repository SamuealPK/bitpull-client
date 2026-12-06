import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dockerCreateArgs, imagesToForget, isSafeImage, MIN_FREE_DISK_BYTES, PROBE_IMAGE, sandboxArgs, tarArchive, usesVolumes } from "../src/sandbox.js";
import { containerJobFrom, diskWatchdog } from "../src/worker.js";
import type { LendingRules } from "../src/config.js";

const docker = { runtime: "docker" as const, isolation: "container" as const, cli: "docker" };
const spec = { image: "python:3.12-slim", command: ["python", "-c", "print(1)"], cpus: 1, memoryMb: 512, gpu: "none" };

describe("a modified requester cannot escape what the lender decided", () => {
  const apple = { runtime: "apple" as const, isolation: "vm" as const, cli: "container" };
  const rules = { maxCpus: 2, maxMemoryMb: 3072, gpu: "none" } as LendingRules;
  const claimed = { spec: { cpus: 1, memoryMb: 512, gpu: "none", timeoutSec: 60 }, timeoutSec: 60 };

  it("accepts normal public images", () => {
    for (const image of [PROBE_IMAGE, "python:3.12-slim", "library/node:22", "ghcr.io/owner/tool:1.2", "docker.io/owner/app@sha256:" + "a".repeat(64), "quay.io:443/a/b"]) {
      expect(isSafeImage(image), image).toBe(true);
    }
  });

  it("refuses names read as sandbox options, and registries on private addresses", () => {
    for (const image of ["--user", "--volume=/Users:/host", "-v", "", " alpine", "a b", "localhost:5000/x", "127.0.0.1:5000/x", "192.168.1.1/x", "10.0.0.1:80/x", "2130706433:5000/x", "0x7f.1/x", "nas.local/x", "host.docker.internal/x", "[::1]:5000/x", 7, null]) {
      expect(isSafeImage(image), String(image)).toBe(false);
    }
  });

  it("never builds a sandbox command with an option in the image's place", () => {
    const attack = { ...spec, image: "--user", command: ["0", "--volume", "/Users:/host", "alpine", "sh"] };
    expect(() => sandboxArgs(apple, "job", "/tmp/w", attack)).toThrow("bad_job");
    expect(() => sandboxArgs(docker, "job", "/tmp/w", attack)).toThrow("bad_job");
  });

  it("takes resources and time from the coordinator and the lender's limits, never from the encrypted part", () => {
    const job = containerJobFrom(claimed, { image: "alpine:3", command: ["id"], cpus: 64, memoryMb: 999_999, gpu: "datacenter", timeoutSec: 999_999 }, rules);
    expect(job).toMatchObject({ cpus: 1, memoryMb: 512, gpu: "none", timeoutSec: 60 });
    const big = containerJobFrom({ spec: { cpus: 64, memoryMb: 999_999, gpu: "datacenter", timeoutSec: 999 }, timeoutSec: 60 }, { image: "alpine:3", command: ["id"] }, rules);
    expect(big).toMatchObject({ cpus: 2, memoryMb: 3072, gpu: "none", timeoutSec: 60 });
  });

  it("refuses invalid commands and input files", () => {
    for (const bad of [{ image: "--user", command: ["id"] }, { image: "alpine:3", command: [] }, { image: "alpine:3", command: "id" }, { image: "alpine:3", command: ["a\0b"] }, { image: "alpine:3", command: ["id"], inputs: { a: 1 } }]) {
      expect(() => containerJobFrom(claimed, bad, rules)).toThrow("bad_job");
    }
  });
});

describe("lending never fills the owner's disk", () => {
  it("keeps every downloaded image while there is room, however many they are", () => {
    const many = Array.from({ length: 200 }, (_, i) => `image:${i}`);
    expect(imagesToForget(many, "new:1", false).removed).toEqual([]);
  });

  it("frees old downloads only when space runs low, never the one the job needs", () => {
    const { kept, removed } = imagesToForget(["a:1", PROBE_IMAGE, "b:1"], "b:1", true);
    expect(removed).toEqual(["a:1"]);
    expect(kept).toEqual([PROBE_IMAGE, "b:1"]);
  });

  const watch = async (free: number | null) => {
    let stopped = 0;
    const dog = diskWatchdog(() => stopped++, 5, async () => free);
    await new Promise((r) => setTimeout(r, 40));
    dog.end();
    return { stopped, exceeded: dog.state.exceeded };
  };

  it("stops a job only when the disk is about to fill up, once", async () => {
    expect(await watch(MIN_FREE_DISK_BYTES / 2 - 1)).toEqual({ stopped: 1, exceeded: true });
  });

  it("sets no size limit on a job while the disk has room, also when it cannot measure", async () => {
    expect(await watch(MIN_FREE_DISK_BYTES)).toEqual({ stopped: 0, exceeded: false });
    expect(await watch(null)).toEqual({ stopped: 0, exceeded: false });
  });
});

describe("Docker jobs without folders of the lender's computer", () => {
  it("creates the container on a Docker volume, never a host folder (no file-sharing prompt)", () => {
    const args = dockerCreateArgs(docker, "bitpull-x", "bitpull-x-work", spec);
    expect(args[0]).toBe("create");
    expect(args).not.toContain("--rm");
    expect(args[args.indexOf("-v") + 1]).toBe("bitpull-x-work:/work:rw");
    expect(args.filter((a) => a === "-v")).toHaveLength(1);
    expect(args.join(" ")).not.toMatch(/HOST|[A-Za-z]:\\\\|\/tmp\//);
    // The same protections as before.
    for (const flag of ["--network", "none", "--read-only", "--cap-drop", "ALL", "no-new-privileges", "65534:65534"]) expect(args).toContain(flag);
    expect(usesVolumes(docker)).toBe(true);
    expect(usesVolumes({ runtime: "apple", isolation: "vm", cli: "container" })).toBe(false);
  });

  it("packs the job's files in a tar archive owned by the unprivileged user", () => {
    const long = `${"d".repeat(60)}/${"e".repeat(60)}/file.txt`;
    const tar = tarArchive([{ path: "." }, { path: "out" }, { path: "sub" }, { path: "sub/a.txt", data: Buffer.from("ciao\n") }, { path: long, data: Buffer.from("lungo") }]);
    expect(tar.length % 512).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), "bitpull-tar-"));
    writeFileSync(join(dir, "a.tar"), tar);
    const listing = execFileSync("tar", ["-tvf", join(dir, "a.tar")], { encoding: "utf8" });
    expect(listing).toMatch(/65534|nobody/);
    execFileSync("tar", ["-xf", join(dir, "a.tar"), "-C", dir]);
    expect(readFileSync(join(dir, "sub/a.txt"), "utf8")).toBe("ciao\n");
    expect(readFileSync(join(dir, long), "utf8")).toBe("lungo");
    expect(statSync(join(dir, "out")).isDirectory()).toBe(true);
  });
});

describe("other people's jobs use only public images BitPull downloaded anonymously", () => {
  const fakeDocker = async () => {
    const { mkdtemp, writeFile, chmod } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "bp-fake-docker-"));
    // Present on this computer: the owner's own build. Public: what an anonymous download can get.
    const script = `#!/bin/sh
S="${dir}"
echo "$*" >> "$S/calls"
last=""; for a in "$@"; do last="$a"; done
key=$(echo "$last" | tr '/:' '__')
case "$*" in
  *"image inspect"*) [ -f "$S/present_$key" ] && cat "$S/present_$key" && exit 0; exit 1;;
  *"--config"*pull*) if [ "$last" = "alpine:3" ] || [ "$last" = "${PROBE_IMAGE}" ]; then echo "sha256:$(printf '%064d' 7)" > "$S/present_$key"; exit 0; fi; echo "pull access denied, repository does not exist or may require authorization" >&2; exit 1;;
  *pull*) echo "sha256:$(printf '%064d' 9)" > "$S/present_$key"; exit 0;;
  *) exit 0;;
esac
`;
    await writeFile(join(dir, "docker"), script);
    await chmod(join(dir, "docker"), 0o755);
    await writeFile(join(dir, "present_myapp_latest"), `sha256:${"1".repeat(64)}\n`);
    await writeFile(join(dir, "present_ghcr.io_corp_private"), `sha256:${"2".repeat(64)}\n`);
    return dir;
  };

  it.skipIf(process.platform === "win32")("refuses local and private images for strangers, keeps them for the owner, runs public ones by id", async () => {
    const { ensureImage } = await import("../src/sandbox.js");
    const { readFile, stat } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { bitpullHome } = await import("../src/config.js");
    const dir = await fakeDocker();
    const path = process.env.PATH;
    const free = process.env.BITPULL_TEST_FREE_DISK;
    process.env.BITPULL_TEST_FREE_DISK = String(100 * 1024 ** 3);
    process.env.PATH = `${dir}:${path}`;
    try {
      const sb = { runtime: "docker" as const, isolation: "container" as const, cli: "docker" };
      for (const image of ["myapp:latest", "ghcr.io/corp/private"]) {
        const r = await ensureImage(sb, image);
        expect(r.ok, image).toBe(false);
      }
      expect(await ensureImage(sb, "myapp:latest", undefined, { own: true })).toEqual({ ok: true, ref: "myapp:latest" });
      const pub = await ensureImage(sb, "alpine:3");
      expect(pub).toEqual({ ok: true, ref: `sha256:${"0".repeat(63)}7` });
      const calls = await readFile(join(dir, "calls"), "utf8");
      // Every download for a stranger's job was anonymous.
      for (const line of calls.split("\n").filter((l) => l.includes("pull") && !l.includes("myapp:latest"))) expect(line).toContain("--config");
      const file = join(bitpullHome(), "pulled-images.json");
      expect(JSON.parse(await readFile(file, "utf8"))).toContainEqual({ image: "alpine:3", id: `sha256:${"0".repeat(63)}7` });
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      // Reused without downloading again while the image is unchanged.
      const before = (await readFile(join(dir, "calls"), "utf8")).split("\n").length;
      expect(await ensureImage(sb, "alpine:3")).toEqual(pub);
      const after = (await readFile(join(dir, "calls"), "utf8")).split("\n").filter((l) => l.includes("pull"));
      expect(after.length).toBe(calls.split("\n").filter((l) => l.includes("pull")).length);
      expect(before).toBeGreaterThan(0);
    } finally {
      process.env.PATH = path;
      if (free === undefined) delete process.env.BITPULL_TEST_FREE_DISK;
      else process.env.BITPULL_TEST_FREE_DISK = free;
    }
  });
});
