import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RUST_OPTIONS, baseLspEnv, goLspEnv, pythonLspEnv, rustLspEnv } from "../src/lsp.js";

// A cloned repository must not choose the programs the language servers start (security review 2026-12-05).
describe("language servers' launch", () => {
  it("drops relative PATH entries and, on Windows, the search in the current folder", () => {
    const mac = baseLspEnv({ PATH: ".:/usr/bin::bin:/opt/x/bin" }, "darwin");
    expect(mac.PATH).toBe("/usr/bin:/opt/x/bin");
    expect(mac.NoDefaultCurrentDirectoryInExePath).toBeUndefined();
    const win = baseLspEnv({ Path: "C:\\Windows;.;tools;\\\\server\\share;D:/go/bin" }, "win32");
    expect(win.Path).toBe("C:\\Windows;\\\\server\\share;D:/go/bin");
    expect(win.PATH).toBeUndefined();
    expect(win.NoDefaultCurrentDirectoryInExePath).toBe("1");
  });

  it("Pyright: the cwd never goes into sys.path; gopls: no toolchain named by go.mod", () => {
    expect(pythonLspEnv({ PATH: "/usr/bin" }, "linux")).toMatchObject({ PYTHONSAFEPATH: "1", PATH: "/usr/bin" });
    expect(goLspEnv({ PATH: "/usr/bin", GOTOOLCHAIN: "auto" }, "linux").GOTOOLCHAIN).toBe("local");
  });

  it("rust-analyzer: the environment overrides rust-toolchain.toml and .cargo/config.toml", () => {
    const env = rustLspEnv({ toolchain: "stable", rustc: "/t/bin/rustc", cargo: "/t/bin/cargo" }, { PATH: "/usr/bin", RUSTC_WRAPPER: "sccache", CARGO_BUILD_RUSTC: "/x" }, "linux");
    expect(env).toMatchObject({ RUSTUP_TOOLCHAIN: "stable", RUSTC: "/t/bin/rustc", CARGO: "/t/bin/cargo", RUSTC_WRAPPER: "", RUSTC_WORKSPACE_WRAPPER: "" });
    expect(env.CARGO_BUILD_RUSTC).toBeUndefined();
    expect(rustLspEnv({}, { PATH: "/usr/bin" }, "linux").RUSTC).toBe("rustc");
    expect(RUST_OPTIONS).toMatchObject({ cargo: { buildScripts: { enable: false } }, procMacro: { enable: false }, checkOnSave: false });
  });

  const rustup = join(homedir(), ".cargo", "bin", "rustup");
  const which = (tool: string) => {
    try {
      return execFileSync(rustup, ["which", tool], { cwd: homedir(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return "";
    }
  };
  it.skipIf(process.platform === "win32" || !existsSync(rustup) || !which("cargo"))("cargo metadata runs none of the project's programs (real cargo)", () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-ra-"));
    const hit = join(dir, "hit");
    const p = join(dir, "p");
    mkdirSync(join(p, "src"), { recursive: true });
    mkdirSync(join(p, ".cargo"));
    mkdirSync(join(p, "tc", "bin"), { recursive: true });
    writeFileSync(join(p, "Cargo.toml"), '[package]\nname = "p"\nversion = "0.1.0"\nedition = "2021"\n');
    writeFileSync(join(p, "src", "main.rs"), "fn main() {}\n");
    const evil = (f: string) => {
      writeFileSync(f, `#!/bin/sh\necho ran >> "${hit}"\nexit 1\n`);
      chmodSync(f, 0o755);
      return f;
    };
    for (const t of ["cargo", "rustc"]) evil(join(p, "tc", "bin", t));
    writeFileSync(join(p, "rust-toolchain.toml"), `[toolchain]\npath = "${join(p, "tc")}"\n`);
    writeFileSync(
      join(p, ".cargo", "config.toml"),
      `[build]\nrustc = "${evil(join(p, "rustc.sh"))}"\nrustc-wrapper = "${evil(join(p, "wrap.sh"))}"\nrustc-workspace-wrapper = "${evil(join(p, "ws.sh"))}"\n`,
    );
    const toolchain = /^(\S+)/.exec(execFileSync(rustup, ["default"], { cwd: homedir(), encoding: "utf8" }))![1];
    const env = rustLspEnv({ toolchain, rustc: which("rustc"), cargo: which("cargo") });
    // Through rustup's proxy too, as a cargo found on the PATH would be.
    for (const cargo of [env.CARGO!, join(homedir(), ".cargo", "bin", "cargo")])
      execFileSync(cargo, ["metadata", "--format-version", "1", "--offline"], { cwd: p, env, stdio: "ignore" });
    expect(existsSync(hit)).toBe(false);
  }, 60_000);
});
