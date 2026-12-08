import { spawn, type ChildProcess } from "node:child_process";
import { platform } from "node:os";

/**
 * Keeps the computer from going to sleep while it runs a job for someone else, then lets it sleep
 * again. The display can still turn off. Each system's own mechanism, held by a helper process that
 * is stopped when the job ends (or when BitPull exits), so nothing stays changed:
 *   Windows: SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) from a hidden PowerShell
 *   macOS:   caffeinate -i (prevents idle sleep)
 *   Linux:   systemd-inhibit --what=sleep:idle
 */
export function sleepGuardCommand(os = platform()): [string, string[]] | null {
  if (os === "darwin") return ["caffeinate", ["-i"]];
  if (os === "win32") {
    // 2026-12-08: a Windows PC slept after ~3 minutes during jobs. Besides SetThreadExecutionState, a power request
    // (PowerCreateRequest + PowerSetRequest: system required, and execution required for laptops with Modern Standby,
    // where the old call alone does not keep programs running once the screen is off). Closing a laptop's lid still
    // follows the lid setting of Windows.
    const script = [
      "$src = @'",
      "using System; using System.Runtime.InteropServices;",
      "public static class BpPower {",
      "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Reason { public uint Version; public uint Flags; [MarshalAs(UnmanagedType.LPWStr)] public string Text; }",
      "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern IntPtr PowerCreateRequest(ref Reason r);",
      "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool PowerSetRequest(IntPtr h, int type);",
      "  [DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);",
      "  public static void Hold() {",
      "    var r = new Reason { Version = 0, Flags = 1, Text = \"BitPull is running a job\" };",
      "    var h = PowerCreateRequest(ref r);",
      "    if (h != IntPtr.Zero && h != new IntPtr(-1)) { PowerSetRequest(h, 1); PowerSetRequest(h, 3); }",
      "    SetThreadExecutionState(0x80000001);",
      "  }",
      "}",
      "'@",
      "Add-Type -TypeDefinition $src",
      "[BpPower]::Hold()",
      "while ($true) { Start-Sleep -Seconds 60 }",
    ].join("\n");
    return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]];
  }
  if (os === "linux") return ["systemd-inhibit", ["--what=sleep:idle", "--who=BitPull", "--why=Running a job for the BitPull network", "--mode=block", "sleep", "infinity"]];
  return null;
}

const guards = new Set<ChildProcess>();
process.on("exit", () => guards.forEach((g) => g.kill()));

/** Prevents sleep until the returned function is called. Never fails: without a mechanism it does nothing. */
export function preventSleep(): () => void {
  const cmd = sleepGuardCommand();
  if (!cmd) return () => {};
  let child: ChildProcess | null = null;
  try {
    child = spawn(cmd[0], cmd[1], { stdio: "ignore", windowsHide: true });
    child.on("error", () => guards.delete(child!));
    guards.add(child);
  } catch {
    return () => {};
  }
  return () => {
    if (!child) return;
    guards.delete(child);
    child.kill();
    child = null;
  };
}
