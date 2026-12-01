import type { RentedStartup, RentedStep } from "./client.js";

/** Names of the six steps of a rented GPU's start, as the terminal shows them. */
export const STEP_NAMES: Record<RentedStep, string> = {
  waiting: "Wait for a community computer",
  machine: "RunPod assigns a GPU",
  image: "Download the machine's software",
  model: "Download the model",
  loading: "Load the model into the GPU",
  joining: "Join the BitPull network",
};

const WIDTH = 20;
const bar = (percent: number) => {
  const full = Math.round((Math.max(0, Math.min(100, percent)) / 100) * WIDTH);
  return "█".repeat(full) + "░".repeat(WIDTH - full);
};
const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;
export const duration = (s: number) => (s >= 90 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`);

/** The lines of the bars: one for the whole start, one per step. Estimated steps say so. */
export function startupLines(st: RentedStartup): string[] {
  const lines = [`Starting a rented GPU  ${bar(st.percent)} ${String(st.percent).padStart(3)}%  · about ${duration(st.secondsLeft)} left${st.withVolume ? " · model kept on BitPull's volume" : ""}`];
  for (const p of st.phases) {
    const mark = p.state === "done" ? "✓" : p.state === "active" ? "▸" : " ";
    const extra =
      p.state === "active"
        ? p.bytes && p.bytes.total > 0
          ? `  ${gb(p.bytes.completed)} / ${gb(p.bytes.total)}${p.secondsLeft !== null ? ` · ${duration(p.secondsLeft)} left` : ""}`
          : `${p.estimated ? "  estimate" : ""}${p.secondsLeft ? ` · ~${duration(p.secondsLeft)}` : ""}`
        : "";
    lines.push(`  ${mark} ${STEP_NAMES[p.phase].padEnd(32)} ${bar(p.percent)} ${String(p.percent).padStart(3)}%${extra}`);
  }
  return lines;
}

/**
 * Draws the bars on a terminal, redrawing them in place; elsewhere (a log, an AI reading the output) it writes
 * a line only when a step changes, so the output stays short.
 */
export function startupPrinter(out: NodeJS.WriteStream = process.stderr) {
  let drawn = 0;
  let lastStep = "";
  return {
    update(st: RentedStartup) {
      if (out.isTTY) {
        const lines = startupLines(st);
        if (drawn) out.write(`\x1b[${drawn}A`);
        for (const l of lines) out.write(`\x1b[2K${l}\n`);
        drawn = lines.length;
        return;
      }
      const active = st.phases.find((p) => p.state === "active");
      const key = active?.phase ?? "done";
      if (key !== lastStep) {
        lastStep = key;
        out.write(`${active ? STEP_NAMES[active.phase] : "Ready"} (${st.percent}%, about ${duration(st.secondsLeft)} left)\n`);
      }
    },
  };
}
