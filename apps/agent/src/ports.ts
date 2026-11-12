import { execFile } from "node:child_process";

/**
 * Ports that programs started from BitPull are listening on: a server the agent or the terminal started
 * (npm run dev, a Python server…). Read-only, from the system's own tools, and only for processes that
 * descend from this app, so another program of the computer is never shown or touched.
 */

export interface OpenPort {
  port: number;
  address: string;
  pid: number;
  command: string;
  url: string;
}

const exec = (cmd: string, args: string[]) =>
  new Promise<string>((resolve) => {
    execFile(cmd, args, { timeout: 5000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (_err, stdout) => resolve(String(stdout ?? "")));
  });

/** Parent of each process: pid → ppid, with the process's name. */
async function processes(): Promise<Map<number, { ppid: number; command: string }>> {
  const out = new Map<number, { ppid: number; command: string }>();
  if (process.platform === "win32") {
    const text = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }"]);
    for (const line of text.split(/\r?\n/)) {
      const m = /^(\d+)\s+(\d+)\s+(.*)$/.exec(line.trim());
      if (m) out.set(Number(m[1]), { ppid: Number(m[2]), command: m[3]!.trim() });
    }
    return out;
  }
  const text = await exec("ps", ["-A", "-o", "pid=,ppid=,comm="]);
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { ppid: Number(m[2]), command: m[3]!.trim().split("/").pop() ?? "" });
  }
  return out;
}

/** Listening TCP sockets: pid, address and port. */
async function listening(): Promise<{ pid: number; address: string; port: number }[]> {
  const out: { pid: number; address: string; port: number }[] = [];
  if (process.platform === "win32") {
    const text = await exec("netstat", ["-ano", "-p", "TCP"]);
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line);
      if (m) out.push({ address: m[1]!, port: Number(m[2]), pid: Number(m[3]) });
    }
    return out;
  }
  const text = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]);
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) {
      const m = /^n(.*):(\d+)$/.exec(line);
      if (m) out.push({ pid, address: m[1]!, port: Number(m[2]) });
    }
  }
  return out;
}

/** True when `pid` was started, directly or not, by `root`. */
export function descendsFrom(pid: number, root: number, tree: Map<number, { ppid: number }>): boolean {
  const seen = new Set<number>();
  for (let p = pid; p && !seen.has(p); p = tree.get(p)?.ppid ?? 0) {
    if (p === root) return true;
    seen.add(p);
  }
  return false;
}

export async function openPorts(root = process.pid): Promise<OpenPort[]> {
  const [tree, socks] = await Promise.all([processes(), listening()]);
  const seen = new Set<number>();
  const out: OpenPort[] = [];
  for (const s of socks) {
    if (s.pid === root || seen.has(s.port) || !descendsFrom(s.pid, root, tree)) continue;
    seen.add(s.port);
    const local = s.address === "*" || s.address === "0.0.0.0" || s.address === "[::]" || s.address === "::" || /^127\.|^\[::1\]$|^::1$|localhost/.test(s.address);
    out.push({ port: s.port, address: s.address, pid: s.pid, command: tree.get(s.pid)?.command ?? "", url: `http://${local ? "localhost" : s.address}:${s.port}` });
  }
  return out.sort((a, b) => a.port - b.port);
}
