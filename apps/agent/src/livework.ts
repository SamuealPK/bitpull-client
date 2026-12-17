import { uptime } from "node:os";

/**
 * Work written down in a file says which process does it. After a restart of the computer another program can have the
 * same number: the moment the computer started is written too (2026-12-16).
 */
const boot = () => Math.round(Date.now() / 1000 - uptime());
export const workStamp = () => ({ pid: process.pid, boot: boot() });

export function workAlive(r: { pid?: number; boot?: number }): boolean {
  if (!r.pid) return false;
  // A minute of margin: clocks are adjusted.
  if (r.boot !== undefined && Math.abs(r.boot - boot()) > 60) return false;
  try {
    process.kill(r.pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "EPERM";
  }
}
