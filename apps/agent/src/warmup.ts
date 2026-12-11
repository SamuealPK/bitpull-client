import { createSocket } from "node:dgram";
import { execFile } from "node:child_process";
import { networkInterfaces, platform } from "node:os";
import { promisify } from "node:util";

/**
 * Morning warm-up of a group's model for offices (gap analysis, 2026-12-11). The person who made the group sets
 * "ready by" a time on some weekdays. Before that time:
 * - every computer of the group that is on wakes the group's other computers of the same network (Wake-on-LAN:
 *   a "magic packet" to their network card; it works where the computer and its network allow it);
 * - on Windows the app also asks the system to wake the computer itself (a scheduled task with "wake to run",
 *   no administrator needed) and start BitPull, so the model is loaded when people arrive.
 * macOS and Linux need administrator rights to schedule a wake: the panel shows the one command to run.
 * While it is lent, the group's model still answers its own members first.
 */
export interface GroupReady {
  at: string;
  days: number[];
  tz: string;
}

/** Minutes before "ready by" when computers are woken: time to start and load the model. */
export const WARMUP_MINUTES = 30;

/** This computer's main network card (the first non-internal one with an IPv4 address), for Wake-on-LAN. */
export function wakeMac(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) {
      if (!i.internal && i.family === "IPv4" && i.mac && i.mac !== "00:00:00:00:00:00") return i.mac.toLowerCase();
    }
  }
  return undefined;
}

/** Weekday and minutes since midnight now, in a time zone. */
function localNow(tz: string, now: Date): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Whether now is in the warm-up window: from WARMUP_MINUTES before "ready by" until that time, on a chosen day. */
export function inWarmup(ready: GroupReady, now = new Date()): boolean {
  const [h, m] = ready.at.split(":").map(Number);
  const target = h! * 60 + m!;
  const { day, minutes } = localNow(ready.tz, now);
  const start = target - WARMUP_MINUTES;
  if (start >= 0) return ready.days.includes(day) && minutes >= start && minutes <= target;
  // Ready just after midnight: the window starts the evening before.
  return (ready.days.includes(day) && minutes <= target) || (ready.days.includes((day + 1) % 7) && minutes >= start + 1440);
}

/** The Wake-on-LAN magic packet: 6 × 0xFF, then the card's address 16 times. */
export function magicPacket(mac: string): Buffer {
  const hex = mac.replace(/[^0-9a-f]/gi, "");
  if (hex.length !== 12) throw new Error("bad mac");
  const addr = Buffer.from(hex, "hex");
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => addr)]);
}

/** Sends the magic packet to each card, by broadcast on ports 9 and 7. */
export async function wake(macs: string[]): Promise<void> {
  if (!macs.length) return;
  const sock = createSocket("udp4");
  await new Promise<void>((r) => sock.bind(() => r()));
  sock.setBroadcast(true);
  try {
    for (const mac of macs) {
      const p = magicPacket(mac);
      for (const port of [9, 7]) await new Promise<void>((r) => sock.send(p, port, "255.255.255.255", () => r()));
    }
  } finally {
    sock.close();
  }
}

const TASK = "BitPull warm-up";
const FULL_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The start time of the wake, HH:MM, WARMUP_MINUTES before "ready by" (in the computer's own clock). */
export function wakeTime(ready: GroupReady): string {
  const [h, m] = ready.at.split(":").map(Number);
  const t = (h! * 60 + m! - WARMUP_MINUTES + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/**
 * Windows: a scheduled task of the person (no administrator) that wakes the computer and opens BitPull before
 * "ready by"; removed when there is no "ready by". Other systems: nothing here (they need administrator rights).
 * Returns the command the person runs once on macOS or Linux, or null.
 */
export async function scheduleWake(ready: GroupReady | null, appPath: string | null, run = promisify(execFile)): Promise<string | null> {
  const os = platform();
  if (os === "win32") {
    if (!ready || !appPath) {
      await run("schtasks", ["/Delete", "/TN", TASK, "/F"], { windowsHide: true }).catch(() => undefined);
      return null;
    }
    const days = ready.days.map((d) => FULL_DAYS[d]!);
    const ps = [
      `$a = New-ScheduledTaskAction -Execute '${appPath.replace(/'/g, "''")}'`,
      `$t = New-ScheduledTaskTrigger -Weekly -DaysOfWeek ${days.join(",")} -At '${wakeTime(ready)}'`,
      `$s = New-ScheduledTaskSettingsSet -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable`,
      `Register-ScheduledTask -TaskName '${TASK}' -Action $a -Trigger $t -Settings $s -Force | Out-Null`,
    ].join("; ");
    await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true }).catch(() => undefined);
    return null;
  }
  if (!ready) return null;
  const days = ready.days.map((d) => "UMTWRFS"[d]).join("");
  if (os === "darwin") return `sudo pmset repeat wakeorpoweron ${days} ${wakeTime(ready)}:00`;
  // Linux: each evening at 22:00 a root job sets the next morning's wake on the computer's clock.
  const cronDays = ready.days.map((d) => (d + 6) % 7).join(",");
  return `echo "0 22 * * ${cronDays} root rtcwake -m no -t \\$(date -d 'tomorrow ${wakeTime(ready)}' +\\%s)" | sudo tee /etc/cron.d/bitpull-wake`;
}
