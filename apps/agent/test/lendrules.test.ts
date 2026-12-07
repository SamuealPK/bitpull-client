import { describe, expect, it } from "vitest";
import { idleSeconds, onAcPower } from "../src/worker.js";

/** Stands in for the system's programs: what each command prints, or a failure when it is not there. */
const fake = (answers: Record<string, string>) =>
  (async (cmd: string, args: string[] = []) => {
    const key = Object.keys(answers).find((k) => `${cmd} ${args.join(" ")}`.includes(k));
    if (key === undefined) throw new Error(`${cmd}: not found`);
    return { stdout: answers[key]!, stderr: "" };
  }) as never;

describe("lending rules on every system (2026-12-07)", () => {
  it("reads how long keyboard and mouse have been unused on Windows and Linux", async () => {
    expect(await idleSeconds("win32", fake({ powershell: "125000\r\n" }))).toBe(125);
    expect(await idleSeconds("win32", fake({}))).toBeNull();
    // GNOME (also Wayland), then other desktops, then X11's xprintidle.
    expect(await idleSeconds("linux", fake({ "org.gnome.Mutter.IdleMonitor": "(uint64 61000,)\n" }))).toBe(61);
    expect(await idleSeconds("linux", fake({ "org.freedesktop.ScreenSaver": "(uint32 4000,)\n" }))).toBe(4);
    expect(await idleSeconds("linux", fake({ xprintidle: "300000\n" }))).toBe(300);
    expect(await idleSeconds("linux", fake({}))).toBeNull();
  });

  it("knows whether a Windows computer is plugged in", async () => {
    expect(await onAcPower("win32", fake({ powershell: "Online\r\n" }))).toBe(true);
    expect(await onAcPower("win32", fake({ powershell: "Offline\r\n" }))).toBe(false);
    expect(await onAcPower("win32", fake({ powershell: "Unknown\r\n" }))).toBeNull();
    expect(await onAcPower("darwin", fake({ pmset: "Now drawing from 'AC Power'\n" }))).toBe(true);
  });
});
